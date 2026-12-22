"""Shared helpers for the server / legacy tests (no tests in this module).

Fixture: tests/fixtures/desktop/legacy-hub/ (fabricated; only the field structure of real records)
  sessions/<acct>/<org>/local_*.json   Claude Desktop session records
  projects/<dir>/<cli id>.jsonl        CLI transcripts (turn_open reads the tail)
  registry.json                        hub registry
  tree/                                progress dirs and repo working dirs
Placeholders, filled by build(): "__ROOT__" -> the copied tree, "__LIVEn__" -> a free live port, and a negative
lastActivityAt / createdAt -> now + that many milliseconds (so the fixture never ages out of the 7-day window).
"""
from __future__ import annotations

import atexit
import http.client
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

TESTS = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(TESTS)
FIX = os.path.join(TESTS, 'fixtures', 'desktop', 'legacy-hub')
BIN_HUB = os.path.join(REPO, 'bin', 'hub')
OLD_HUB = os.path.join(REPO, 'src', 'hub.py')

GH_STUB = r'''#!/usr/bin/env python3
import json, re, sys
url = sys.argv[3] if len(sys.argv) > 3 else ''
m = re.search(r'github\.com/([^/]+/[^/]+)/pull/(\d+)', url)
if not m:
    sys.exit(1)
n = int(m.group(2))
state = {3081: 'OPEN', 3123: 'OPEN', 709: 'MERGED'}.get(n, 'CLOSED')
print(json.dumps({"number": n, "title": f"PR {n} title", "state": state, "isDraft": False,
                  "reviewDecision": "REVIEW_REQUIRED", "mergeStateStatus": "BLOCKED",
                  "statusCheckRollup": [{"conclusion": "SUCCESS"}, {"status": "IN_PROGRESS"}, {"conclusion": "FAILURE"}],
                  "headRefName": "b%d" % n, "updatedAt": "2026-12-18T0%d:00:00Z" % (n % 10)}))
'''


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def free_ports(n):
    out = []
    while len(out) < n:
        p = free_port()
        if p not in out:
            out.append(p)
    return out


def listening(port):
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(('127.0.0.1', port)) == 0


# Live ports for the new hub in tests: never the real 18810-18889. Every test process takes its own block of 30
# ports (see _claim_live_range), so two test runs on one machine never hand the same live port to their proxies.
LIVE_BLOCK = 30
LIVE_BLOCKS = (20000, 300)         # first port, number of blocks: 20000-28999, below every ephemeral port range
_live_lock = None                  # the claimed block's lock file, held open for the life of the process


def _claim_live_range():
    """(first, last) of a 30-port block that no other test process on this machine holds.

    A fixed range was shared by every process: two runs at once both saw its first ports free, gave them to their
    registries and then fought over them when the live proxies started. A block is claimed with an exclusive,
    non-blocking flock on a file in the temp dir; the lock goes away with the process, however it ends. The search
    starts at a block derived from the pid, so processes that cannot share a temp dir still spread out."""
    global _live_lock
    import fcntl
    first, count = LIVE_BLOCKS
    start = os.getpid() % count
    for k in range(count):
        n = (start + k) % count
        lo = first + n * LIVE_BLOCK
        path = os.path.join(tempfile.gettempdir(), f'agent-hub-test-live-{n:03d}.lock')
        try:
            fh = open(path, 'w')
        except OSError:
            continue
        try:
            fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            fh.close()
            continue
        if any(listening(p) for p in range(lo, lo + LIVE_BLOCK)):      # something else lives there: leave it alone
            fh.close()
            continue
        _live_lock = fh
        atexit.register(fh.close)
        return lo, lo + LIVE_BLOCK - 1
    raise RuntimeError('no free block of live ports for the tests')


TEST_LIVE_RANGE = _claim_live_range()


def _fill(obj, root, live, now_ms):
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if k in ('lastActivityAt', 'createdAt') and isinstance(v, (int, float)) and v < 0:
                out[k] = int(now_ms + v)
            else:
                out[k] = _fill(v, root, live, now_ms)
        return out
    if isinstance(obj, list):
        return [_fill(x, root, live, now_ms) for x in obj]
    if isinstance(obj, str):
        if obj.startswith('__LIVE') and obj.endswith('__'):
            return live[int(obj[6:-2])]
        return obj.replace('__ROOT__', root)
    return obj


def _write(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


def free_live_ports(n=2):
    """The first n ports of this process's live block that nothing listens on."""
    lo, hi = TEST_LIVE_RANGE
    return [p for p in range(lo, hi + 1) if not listening(p)][:n]


def _gone(pid):
    """The process has exited (a zombie waiting for its parent counts: it holds no port any more)."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except PermissionError:
        return False
    stat = subprocess.run(['ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True).stdout.strip()
    return not stat or stat.startswith('Z')


class Env:
    """A temp world: copied tree, session records, a gh stub, and one fake HOME per hub under test.

    live: the two live ports the fixture's registry names. Two worlds that are compared with each other (old hub
    against new hub) are given the same pair, so the comparison never depends on which ports happen to be free at
    the moment each world is built."""

    def __init__(self, live=None):
        self.tmp = tempfile.mkdtemp(prefix='agent-hub-test-')
        self.root = os.path.join(self.tmp, 'tree')
        self.sessions = os.path.join(self.tmp, 'sessions')
        self.stub = os.path.join(self.tmp, 'stubbin')
        shutil.copytree(os.path.join(FIX, 'tree'), self.root)
        # copytree keeps the committed mtimes; a page older than 24 h counts as archived, so the fixture would
        # silently change meaning a day after it was committed (date rot). Make every file fresh.
        for dp, _, files in os.walk(self.root):
            for fn in files:
                os.utime(os.path.join(dp, fn), None)
        now_ms = time.time() * 1000
        self.live = list(live) if live else free_live_ports(2)
        for dp, _, files in os.walk(os.path.join(FIX, 'sessions')):
            for fn in files:
                src = os.path.join(dp, fn)
                with open(src, encoding='utf-8') as f:
                    obj = json.load(f)
                _write(os.path.join(self.sessions, os.path.relpath(src, os.path.join(FIX, 'sessions'))),
                       _fill(obj, self.root, self.live, now_ms))
        os.makedirs(self.stub)
        gh = os.path.join(self.stub, 'gh')
        with open(gh, 'w') as f:
            f.write(GH_STUB)
        os.chmod(gh, 0o755)
        self.procs = []
        self.homes = []

    def registry(self):
        with open(os.path.join(FIX, 'registry.json'), encoding='utf-8') as f:
            return _fill(json.load(f), self.root, self.live, 0)

    def home(self, name, with_registry=True, live_range=TEST_LIVE_RANGE):
        """A fake HOME holding ~/.claude/live-hub (data) and ~/.claude/projects (transcripts)."""
        h = os.path.join(self.tmp, name)
        data = os.path.join(h, '.claude', 'live-hub')
        os.makedirs(data, exist_ok=True)
        shutil.copytree(os.path.join(FIX, 'projects'), os.path.join(h, '.claude', 'projects'), dirs_exist_ok=True)
        # fresh mtimes so open turns count as running
        for dp, _, files in os.walk(os.path.join(h, '.claude', 'projects')):
            for fn in files:
                os.utime(os.path.join(dp, fn), None)
        if with_registry:
            _write(os.path.join(data, 'registry.json'), self.registry())
        cfg = os.path.join(data, 'config.json')
        with open(os.path.join(REPO, 'config', 'defaults.json'), encoding='utf-8') as f:
            c = json.load(f)
        c['ports']['live'] = list(live_range)
        _write(cfg, c)
        self.homes.append(h)
        return h

    def env(self, home, **extra):
        e = {k: v for k, v in os.environ.items() if not k.startswith(('AGENT_HUB_', 'LIVE_HUB_'))}
        e.update({'HOME': home, 'LIVE_HUB_SESSIONS_ROOT': self.sessions, 'LIVE_HUB_IDLE_EXIT_S': '3600',
                  'PATH': self.stub + os.pathsep + os.environ.get('PATH', ''), 'PYTHONDONTWRITEBYTECODE': '1'})
        e.update({k: str(v) for k, v in extra.items()})
        return e

    def data(self, home):
        return os.path.join(home, '.claude', 'live-hub')

    def run(self, argv, home, old=False, check=False, **extra):
        prog = OLD_HUB if old else BIN_HUB
        r = subprocess.run([sys.executable, prog] + list(argv), env=self.env(home, **extra), capture_output=True,
                           text=True, timeout=60, cwd=self.tmp)
        if check and r.returncode != 0:
            raise AssertionError(f'{argv} -> {r.returncode}\n{r.stdout}\n{r.stderr}')
        return r

    def serve(self, home, old=False, ports=(), **extra):
        prog = OLD_HUB if old else BIN_HUB
        p = subprocess.Popen([sys.executable, prog, 'serve'], env=self.env(home, **extra), cwd=self.tmp,
                             stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True)
        self.procs.append(p)
        end = time.time() + 10
        while time.time() < end and not all(listening(x) for x in ports):
            if p.poll() is not None:
                raise AssertionError('server exited: ' + p.stderr.read().decode())
            time.sleep(0.05)
        return p

    def stop_port(self, port):
        out = subprocess.run(['lsof', '-tiTCP:%d' % port, '-sTCP:LISTEN'], capture_output=True, text=True).stdout
        for pid in out.split():
            try:
                os.kill(int(pid), signal.SIGTERM)
            except Exception:
                pass

    def close(self):
        for p in self.procs:
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(5)
                except Exception:
                    p.kill()
            if p.stderr:
                p.stderr.close()
        pids = []
        for h in self.homes:          # live proxies started by register / live / check / ensure
            pidf = os.path.join(self.data(h), 'live-proxy.pid')
            try:
                with open(pidf) as f:
                    pid = int(f.read().strip())
                os.kill(pid, signal.SIGTERM)
                pids.append(pid)
            except Exception:
                pass
        # The proxy is not this process's child and exits on its own time: wait until it is really gone and its
        # ports are closed. Returning earlier left the ports taken for the next world, which then picked the next
        # free ones (old hub on …10, new hub on …12: the two sides of a parity test no longer matched).
        end = time.time() + 15
        while time.time() < end and (not all(_gone(p) for p in pids) or (pids and any(listening(p) for p in self.live))):
            time.sleep(0.05)
        for p in pids:
            if not _gone(p):
                try:
                    os.kill(p, signal.SIGKILL)
                except Exception:
                    pass
        shutil.rmtree(self.tmp, ignore_errors=True)


def get(port, path, host=None, timeout=10):
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    c.putrequest('GET', path, skip_host=True, skip_accept_encoding=True)
    c.putheader('Host', host if host is not None else f'127.0.0.1:{port}')
    c.endheaders()
    r = c.getresponse()
    body = r.read()
    headers = {k.lower(): v for k, v in r.getheaders()}
    c.close()
    return r.status, headers, body


def get_json(port, path):
    st, _, body = get(port, path)
    assert st == 200, (st, body[:200])
    return json.loads(body)
