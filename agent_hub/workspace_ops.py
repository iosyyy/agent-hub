"""Workspace operations (docs/api-v3.md § I): tracked processes (setup / cleanup / dev; the agent's own row is
written by agent_hub.dispatch), copy_files, the dev server with its live.json, open in editor / terminal / Finder,
workspace rename / pin / archive, duplicate, delete, the hub worktree list and orphan clean-up.

A workspace id `<wid>` is a board workspace id. Hub runs are `w_hub-run_<run id>`; any other workspace resolves
through the board to its worktree directory (open and the dev server work there too; delete and duplicate are for
hub runs only).

Processes run in their own process group with stdout + stderr in one log file; `reap` records exit codes.
Commands for open are argument lists (never a shell). Repo scripts are the user's own shell lines from the settings
page and run as `/bin/sh -c <script>` in the worktree.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import signal
import socket
import subprocess
import threading
import time
import uuid

from . import runs as R
from . import settings as S
from .i18n import tr

HUB_PREFIX = 'w_hub-run_'
EXCLUDE_LINE = '.live-progress/'
_popen = {}             # process id -> Popen (processes this server process started)
_plock = threading.RLock()
_dev_locks = {}         # wid -> Lock (one dev_start at a time per workspace)
_meta_lock = threading.Lock()
TIMEOUTS = {'setup': ('setup_timeout_s', 600), 'cleanup': ('cleanup_timeout_s', 300)}


class WorkspaceError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def _cfg():
    from .board import load_config
    return load_config()


def _store(cfg):
    from .dispatch import _store as st
    return st(cfg)


def _git(args, cwd, timeout=60):
    try:
        return subprocess.run(['git', '-C', cwd] + list(args), capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(args, 124, '', 'timeout')
    except Exception as e:
        return subprocess.CompletedProcess(args, 127, '', str(e))


def _last_line(r):
    return ((r.stderr or r.stdout or '').strip().splitlines()[-1:] or [''])[0][:200]


# ---------------------------------------------------------------- processes

def free_port():
    s = socket.socket()
    try:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]
    finally:
        s.close()


def listening(port, host='127.0.0.1', timeout=0.3):
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def answering_host(port):
    """'127.0.0.1' or '::1' — whichever loopback address answers on the port first; None when neither does."""
    for h in ('127.0.0.1', '::1'):
        if listening(port, h):
            return h
    return None


def _timeout(cfg, kind):
    key, default = TIMEOUTS.get(kind, (None, None))
    if not key:
        return None
    try:
        return float(S.ws_conf(cfg).get(key) or default)
    except (TypeError, ValueError):
        return float(default)


def spawn(store, kind, argv, cwd, log, env=None, run_id=None, wid=None, port=None, meta=None):
    """Starts a tracked process (own process group, stdout + stderr -> log). Returns the process row."""
    pid_ = 'p_' + uuid.uuid4().hex[:10]
    os.makedirs(os.path.dirname(log), exist_ok=True)
    with open(log, 'ab') as fh:
        fh.write(tr('[agent-hub] {v0} starting {kind}: {v2}\n', v0=time.strftime('%Y-%m-%d %H:%M:%S'), kind=kind, v2=' '.join(argv[-1:])[:300]).encode())
    try:
        with open(log, 'ab') as out:
            p = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                                 start_new_session=True, env=env, close_fds=True)
    except Exception as e:
        with open(log, 'ab') as fh:
            fh.write(tr('[agent-hub] failed to start: {v0}: {e}\n', v0=type(e).__name__, e=e).encode())
        return R.proc_insert(store, {'id': pid_, 'run_id': run_id, 'wid': wid, 'kind': kind, 'state': 'failed',
                                     'cmd': json.dumps(argv, ensure_ascii=False), 'cwd': cwd, 'log': log, 'port': port,
                                     'note': json.dumps(meta or {}, ensure_ascii=False), 'ended_at': time.time()})
    with _plock:
        _popen[pid_] = p
    return R.proc_insert(store, {'id': pid_, 'run_id': run_id, 'wid': wid, 'kind': kind, 'state': 'running',
                                 'pid': p.pid, 'pgid': p.pid, 'cmd': json.dumps(argv, ensure_ascii=False), 'cwd': cwd,
                                 'log': log, 'port': port, 'note': json.dumps(meta or {}, ensure_ascii=False)})


def script_argv(script):
    return ['/bin/sh', '-c', script]


def _pid_alive(pid):
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    r = subprocess.run(['ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True)
    return bool(r.stdout.strip()) and not r.stdout.strip().startswith('Z')


def _proc_start_time(pid):
    """Start time (epoch seconds) of a live process, from `ps -o lstart=`; None when it is gone."""
    try:
        r = subprocess.run(['ps', '-o', 'lstart=', '-p', str(int(pid))], capture_output=True, text=True, timeout=5,
                           env={'LC_ALL': 'C', 'PATH': '/bin:/usr/bin'})
        txt = r.stdout.strip()
        return time.mktime(time.strptime(txt, '%a %b %d %H:%M:%S %Y')) if txt else None
    except Exception:
        return None


def _same_process(p):
    """A recovered row (no Popen here): its pid still belongs to the process we started, judged by start time
    (a reused pid would have started later or earlier)."""
    if not _pid_alive(p.get('pid')):
        return False
    started = p.get('started_at')
    st = _proc_start_time(p['pid'])
    if not started or st is None:
        return st is not None
    return abs(st - float(started)) < 5


def _note(p):
    try:
        j = json.loads(p.get('note') or '{}')
        return j if isinstance(j, dict) else {}
    except Exception:
        return {}


def reap(store, cfg=None):
    """Records the exit of every finished setup / cleanup / dev process (the agent row is dispatch's) and stops setup /
    cleanup processes that ran longer than workspace.setup_timeout_s / cleanup_timeout_s (state `timeout`)."""
    rows = [p for p in R.processes(store, states=('running',)) if p['kind'] != 'agent']
    if any(p['kind'] in TIMEOUTS for p in rows) and cfg is None:
        cfg = _cfg()
    for p in rows:
        with _plock:
            po = _popen.get(p['id'])
        limit = _timeout(cfg, p['kind']) if p['kind'] in TIMEOUTS else None
        if limit and time.time() - float(p.get('started_at') or time.time()) > limit and \
                (po is not None and po.poll() is None or po is None and _same_process(p)):
            _log(p, tr('timed out ({limit:g} s), stopped', limit=limit))
            stop_process(store, p, grace=2.0, final_state='timeout',
                         note=json.dumps(dict(_note(p), error=tr('timed out ({limit:g} s)', limit=limit)), ensure_ascii=False))
            continue
        if po is not None:
            rc = po.poll()
            if rc is None:
                continue
            # Record the exit before forgetting the Popen. reap() runs on the scheduler thread and on request
            # threads; with the Popen dropped first, another pass looking at this row in between found no Popen
            # and no live pid and wrote `lost` over a process that had exited normally (a setup script that
            # succeeded then failed its run).
            if R.proc_update(store, p['id'], only_state='running', state='exited', exit=rc, ended_at=time.time()):
                _log(p, tr('exit code {rc}', rc=rc))
            with _plock:
                _popen.pop(p['id'], None)
        elif not _same_process(p):
            R.proc_update(store, p['id'], only_state='running', state='lost', ended_at=time.time())


def _log(p, text):
    try:
        with open(p['log'], 'ab') as fh:
            fh.write(f"[agent-hub] {time.strftime('%Y-%m-%d %H:%M:%S')} {text}\n".encode())
    except (OSError, TypeError, KeyError):
        pass


def stop_process(store, p, grace=3.0, final_state='stopped', note=None):
    """TERM the process group, KILL after `grace` seconds; the row becomes `final_state` (default `stopped`).
    The state is written before the signal so a concurrent reader never sees a stale reason."""
    pgid = p.get('pgid') or p.get('pid')
    with _plock:
        po = _popen.get(p['id'])
    if po is None and not _same_process(p):
        # recovered row whose pid is gone or now someone else's: never signal it
        R.proc_update(store, p['id'], only_state='running', state='lost', ended_at=time.time())
        return R.proc_get(store, p['id'])
    # mark it first so a concurrent reap (scheduler thread) does not record the kill as a lost process; the Popen
    # is forgotten only after that, for the same reason as in reap()
    extra = {'note': note} if note is not None else {}
    R.proc_update(store, p['id'], only_state='running', state=final_state, ended_at=time.time(), **extra)
    with _plock:
        _popen.pop(p['id'], None)
    if pgid:
        try:
            os.killpg(pgid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass
        end = time.time() + grace
        while time.time() < end:
            if po is not None and po.poll() is not None:
                break
            if po is None and not _pid_alive(p.get('pid')):
                break
            time.sleep(0.05)
        else:
            try:
                os.killpg(pgid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        if po is not None:
            try:
                po.wait(timeout=2)
            except Exception:
                pass
    rc = po.returncode if po is not None else None
    _log(p, tr('Stopped'))
    R.proc_update(store, p['id'], only_state='stopped', exit=rc)
    return R.proc_get(store, p['id'])


def proc_view(p, tail=40):
    """A process for the API. The agent's log is its stream summarised (never raw tool output)."""
    out = R.proc_json(p, tail=0)
    if not out:
        return None
    if p['kind'] == 'agent':
        from .dispatch import summarize_stream
        entries = summarize_stream(p.get('log') or '')
        out['log_tail'] = [e['text'] for e in entries][-tail:] if tail else []
    else:
        out['log_tail'] = R.log_tail(p.get('log'), tail)
    return out


def run_processes(run_id, cfg=None, tail=20):
    cfg = cfg or _cfg()
    store = _store(cfg)
    if not R.get(store, run_id):
        raise WorkspaceError(tr('Run not found'), 404)
    reap(store)
    return [proc_view(p, tail) for p in R.processes(store, run_id=run_id)]


def process_log(proc_id, tail=200, cfg=None):
    cfg = cfg or _cfg()
    store = _store(cfg)
    reap(store)
    p = R.proc_get(store, proc_id)
    if not p:
        raise WorkspaceError(tr('Process not found'), 404)
    try:
        tail = max(1, min(5000, int(tail or 200)))
    except (TypeError, ValueError):
        tail = 200
    out = proc_view(p, tail)
    return {'process': out, 'log': out['log_tail']}


# ---------------------------------------------------------------- dispatch helpers (setup / cleanup / copy)

def _inside(path, root):
    return path == root or path.startswith(root + os.sep)


def copy_files(src_root, dst_root, files, copied_files=None):
    """Copies the repo's copy_files (git-ignored local files such as .env.local) from the main checkout into the
    worktree. Links are never followed out of the repo: every file's real path must stay in the main checkout, a link
    pointing inside is copied as a link, one pointing outside is refused. Each entry fails on its own (OSError).
    Returns (copied, missing, failed=[(path, reason)]); copied_files (a list) collects every file path written."""
    copied, missing, failed = [], [], []
    src_root, dst_root = os.path.realpath(src_root), os.path.realpath(dst_root)
    written = copied_files if copied_files is not None else []

    def one(rel_file):
        src = os.path.join(src_root, rel_file)
        dst = os.path.join(dst_root, rel_file)
        if not _inside(os.path.realpath(os.path.dirname(dst)), dst_root):
            raise ValueError(tr('the target is outside the worktree'))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        if os.path.islink(src):
            if not _inside(os.path.realpath(src), src_root):
                raise ValueError(tr('the link points outside the repo'))
            if os.path.lexists(dst):
                os.remove(dst)
            os.symlink(os.readlink(src), dst)
        else:
            if not _inside(os.path.realpath(src), src_root):
                raise ValueError(tr('not in the repo'))
            if os.path.isdir(dst) and not os.path.islink(dst):
                raise IsADirectoryError(21, tr('the worktree has a directory with that name'), dst)
            shutil.copy2(src, dst, follow_symlinks=False)
        written.append(rel_file)

    for rel in files or ():
        norm = (rel or '').replace('\\', '/')
        if not norm or os.path.isabs(norm) or norm.startswith('~') or '..' in norm.split('/'):
            failed.append((rel, tr('only paths relative to the repo')))
            continue
        src = os.path.join(src_root, norm)
        if not os.path.lexists(src):
            missing.append(rel)
            continue
        if os.path.islink(src) and not _inside(os.path.realpath(src), src_root):
            failed.append((rel, tr('the link points outside the repo')))
            continue
        if not _inside(os.path.realpath(src), src_root):
            failed.append((rel, tr('not in the repo')))
            continue
        ok = False
        if os.path.isdir(src) and not os.path.islink(src):
            for root, dirs, names in os.walk(src, followlinks=False):
                for d in list(dirs):
                    if os.path.islink(os.path.join(root, d)):
                        names.append(d)          # a linked dir is handled like a linked file
                        dirs.remove(d)
                for n in sorted(names):
                    rf = os.path.relpath(os.path.join(root, n), src_root)
                    try:
                        one(rf)
                        ok = True
                    except (OSError, ValueError) as e:
                        failed.append((rf, str(e) if isinstance(e, ValueError) else f'{type(e).__name__}: {e.strerror or e}'))
            if ok:
                copied.append(rel)
            continue
        try:
            one(norm)
            copied.append(rel)
        except (OSError, ValueError) as e:
            failed.append((rel, str(e) if isinstance(e, ValueError) else f'{type(e).__name__}: {e.strerror or e}'))
    return copied, missing, failed


def ensure_excluded(wt, line=EXCLUDE_LINE):
    """Appends `.live-progress/` once to the repo's local exclude file (git rev-parse --git-path info/exclude), so
    an agent never commits its progress page. Local only, never committed."""
    r = _git(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], wt, timeout=10)
    path = r.stdout.strip() if r.returncode == 0 else ''
    if not path:
        return False
    if not os.path.isabs(path):
        path = os.path.join(wt, path)
    try:
        with open(path, encoding='utf-8') as fh:
            text = fh.read()
    except OSError:
        text = ''
    if line in [x.strip() for x in text.splitlines()]:
        return False
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'a', encoding='utf-8') as fh:
        if text and not text.endswith('\n'):
            fh.write('\n')
        fh.write(line + '\n')
    return True


def start_scripts(store, cfg, run, kind, env):
    """Starts the repos' setup_script / cleanup_script for a run, one process per repo that has one, each in its
    own worktree with its own log <run dir>/<kind>-<repo>.log. Returns the started process rows."""
    out = []
    key = kind + '_script'
    for e in run_repos(run):
        conf = S.repo_conf(cfg, e['repo'])
        script = conf.get(key)
        wt = e.get('worktree')
        if not script or not wt or not os.path.isdir(wt):
            continue
        log = os.path.join(run['run_dir'], f"{kind}-{e['repo']}.log")
        out.append(spawn(store, kind, script_argv(script), wt, log, env=env, run_id=run['id'],
                         wid=R.workspace_id(run['id']), meta={'repo': e['repo']}))
    return out


def run_repos(run):
    """[{repo, path, worktree, branch, base}] of a run (single-repo runs: the one repo)."""
    reps = run.get('repos') or []
    if reps:
        return reps
    return [{'repo': run.get('repo'), 'path': run.get('repo_path'), 'worktree': run.get('worktree'),
             'branch': run.get('branch'), 'base': run.get('base')}]


def workspaces_dir(cfg):
    return os.path.expanduser(os.environ.get('AGENT_HUB_WORKSPACES') or S.ws_conf(cfg).get('workspaces_dir')
                              or '~/.local/share/agent-hub/workspaces')


# ---------------------------------------------------------------- resolve a workspace id

def resolve(wid, cfg=None, board=None):
    """{wid, dir, run, repo, source}. Hub runs come from the run table; other workspaces from the board (pass
    `board`, a dict or a callable, to avoid building it here)."""
    cfg = cfg or _cfg()
    store = _store(cfg)
    if not isinstance(wid, str) or not wid.startswith('w_'):
        raise WorkspaceError(tr('Unknown workspace: {wid}', wid=wid), 404)
    if wid.startswith(HUB_PREFIX):
        run = R.get(store, wid[len(HUB_PREFIX):])
        if not run or run.get('deleted_at'):
            raise WorkspaceError(tr('Workspace not found'), 404)
        return {'wid': wid, 'dir': run.get('worktree') or None, 'run': run, 'repo': run.get('repo'), 'source': 'hub-run'}
    if board is None:
        from .server.writes import get_board
        board = get_board
    b = board() if callable(board) else board
    for iss in (b or {}).get('issues') or []:
        for ws in iss.get('workspaces') or []:
            if ws.get('id') == wid:
                d = ws.get('worktree') or None
                return {'wid': wid, 'dir': d if d and os.path.isdir(d) else None, 'run': None,
                        'repo': _repo_of_dir(cfg, d, ws.get('repo')), 'source': ws.get('source')}
    raise WorkspaceError(tr('Workspace not found'), 404)


def _repo_of_dir(cfg, d, short=None):
    from .dispatch import _main_checkout, repo_key
    key = repo_key(cfg, short) if short else None
    if key or not d:
        return key
    main = _main_checkout(d) if os.path.isdir(d) else None
    for k, r in (cfg.get('repos') or {}).items():
        p = os.path.expanduser((r or {}).get('path') or '')
        if main and p and os.path.realpath(p) == os.path.realpath(main):
            return k
    return repo_key(cfg, os.path.basename(main)) if main else None


def _need_dir(ws):
    if not ws.get('dir') or not os.path.isdir(ws['dir']):
        raise WorkspaceError(tr('This workspace has no local directory'))
    return ws['dir']


def _need_hub(ws, what):
    if not ws.get('run'):
        raise WorkspaceError(tr('Only dispatched workspaces can be {what}', what=what))
    return ws['run']


# ---------------------------------------------------------------- dev server

def dev_state(store, wid):
    reap(store)
    p = next((p for p in reversed(R.processes(store, wid=wid, kind='dev'))), None)
    return R.dev_json(p)


def _ensure_proxy():          # replaced in tests: never start the node proxy there
    from . import live
    live.ensure_proxy()


def _register_live(progress_dir, title):
    """Registers the progress dir in registry.json (id ws-<…>) so the live proxy gives it a fixed, framable port.
    Returns the fixed URL or None."""
    from . import legacy
    d = os.path.abspath(progress_dir)
    with legacy.edit_registry() as items:
        it = next((i for i in items if i.get('dir') == d), None)
        if it is None:
            iid = 'ws-' + re.sub(r'[^A-Za-z0-9_-]+', '-', os.path.basename(os.path.dirname(d)))[:40]
            if any(i.get('id') == iid for i in items):
                iid += '-' + uuid.uuid4().hex[:4]
            it = {'id': iid, 'title': title, 'session': 'agent-hub dev', 'dir': d, 'added': legacy.now(),
                  'touched': legacy.now(), 'owner': {'session': 'agent-hub dev', 'session_id': '', 'model': ''}}
            items.append(it)
        legacy.assign_ports([i for i in items if i.get('dir')])
        port = next((i.get('live_port') for i in items if i.get('dir') == d), None)
    return f'http://127.0.0.1:{port}' if port else None


def _write_live(progress_dir, upstream, source, command, pid, stopped=False, url=None):
    """live.json in the `hub live` format (agent_hub.live.cmd_live)."""
    from .legacy import now
    from .live import git_head
    f = os.path.join(progress_dir, 'live.json')
    try:
        with open(f, encoding='utf-8') as fh:
            old = json.load(fh)
    except (OSError, ValueError):
        old = {}
    if stopped:
        j = {**old, 'state': 'stopped', 'updated_at': now()}
    else:
        j = {'state': 'running', 'upstream': upstream, 'fallbacks': [], 'source': source, 'commit': git_head(source),
             'dirty': None, 'command': command, 'pid': pid, 'by': 'agent-hub dev', 'note': tr('workspace dev server'),
             'started_at': now(), 'updated_at': now(), 'url': url or old.get('url')}
    os.makedirs(progress_dir, exist_ok=True)
    tmp = f + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(j, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, f)
    return j


def _dev_lock(wid):
    with _plock:
        lk = _dev_locks.get(wid)
        if lk is None:
            lk = _dev_locks[wid] = threading.Lock()
        return lk


def dev_start(wid, cfg=None, board=None):
    """Starts the repo's dev_script in the workspace dir with a free port in dev_port_env (and PORT), HOST=127.0.0.1
    and the same cleaned environment as the agent. Waits up to workspace.dev_start_wait_s for the port; a slower
    server is watched in a background thread up to workspace.dev_start_timeout_s. Once the port answers (127.0.0.1
    or ::1) live.json is written and the progress dir gets a fixed, framable live port."""
    cfg = cfg or _cfg()
    store = _store(cfg)
    ws = resolve(wid, cfg, board)
    d = _need_dir(ws)
    if not ws.get('repo'):
        raise WorkspaceError(tr('Cannot tell which repo this workspace belongs to, so its dev script cannot be found'))
    conf = S.repo_conf(cfg, ws['repo'])
    if not conf.get('dev_script'):
        raise WorkspaceError(tr('Repo {v0} has no dev script (Settings → Repos)', v0=ws['repo']))
    port_env = conf['dev_port_env']
    if not S.ENV_RX.match(port_env) or S.reserved_env(port_env):
        raise WorkspaceError(tr('dev_port_env cannot be {port_env} (a reserved variable); pick another one in config.json', port_env=port_env))
    from .dispatch import _child_env
    with _dev_lock(wid):
        cur = dev_state(store, wid)
        if cur['state'] in ('running', 'starting'):
            raise WorkspaceError(tr('The dev server is already running'), 409)
        port = free_port()
        env = _child_env(ws.get('run'))
        env.update({port_env: str(port), 'PORT': str(port), 'HOST': '127.0.0.1'})
        log_dir = ws['run']['run_dir'] if ws.get('run') and ws['run'].get('run_dir') else os.path.join(
            S.data_dir(cfg), 'dev', re.sub(r'[^A-Za-z0-9_-]+', '-', wid))
        log = os.path.join(log_dir, 'dev.log')
        p = spawn(store, 'dev', script_argv(conf['dev_script']), d, log, env=env,
                  run_id=ws['run']['id'] if ws.get('run') else None, wid=wid, port=port, meta={'repo': ws['repo']})
    if p['state'] != 'running':
        raise WorkspaceError(tr("The dev server didn't start: ") + ' / '.join(R.log_tail(log, 2)), 500)
    ctx = {'ws': ws, 'dir': d, 'conf': conf, 'port': port}
    wait = float(S.ws_conf(cfg).get('dev_start_wait_s') or 20)
    host = _wait_port(p, port, wait)
    if host:
        _dev_ready(store, p, ctx, host)
    else:
        reap(store, cfg)
        cur = R.proc_get(store, p['id'])
        if cur['state'] != 'running':
            raise WorkspaceError(tr('The dev server exited (exit code {v0}): ', v0=cur.get('exit'))
                                 + ' / '.join(x for x in R.log_tail(log, 4) if not x.startswith('[agent-hub]')), 500)
        limit = float(S.ws_conf(cfg).get('dev_start_timeout_s') or 120)
        threading.Thread(target=_dev_watch, args=(cfg, p, ctx, limit), name='agent-hub-dev-' + wid,
                         daemon=True).start()
    p = R.proc_get(store, p['id'])
    return {'dev': R.dev_json(p), 'process': proc_view(p, 20)}


def _wait_port(p, port, seconds):
    end = time.time() + seconds
    while True:
        host = answering_host(port)
        if host:
            return host
        with _plock:
            po = _popen.get(p['id'])
        if (po is not None and po.poll() is not None) or time.time() >= end:
            return None
        time.sleep(0.1)


def _dev_watch(cfg, p, ctx, limit):
    """Background: keep probing a slow dev server until its port answers, it exits, or `limit` seconds passed since
    it started (then it is stopped and marked failed with the reason)."""
    store = _store(cfg)
    try:
        while True:
            cur = R.proc_get(store, p['id'])
            if not cur or cur['state'] != 'running':
                return                                    # stopped by the user or already reaped
            host = answering_host(ctx['port'])
            if host:
                _dev_ready(store, cur, ctx, host)
                return
            with _plock:
                po = _popen.get(p['id'])
            if po is not None and po.poll() is not None:
                reap(store, cfg)                          # exited: failed, error from its log
                return
            if time.time() - float(cur.get('started_at') or time.time()) > limit:
                _log(cur, tr('no port opened within {limit:g} s; stopped', limit=limit))
                stop_process(store, cur, grace=2.0, final_state='timeout',
                             note=json.dumps(dict(_note(cur), error=tr('The dev server did not listen on port {v1} within {limit:g} s', limit=limit, v1=ctx['port'])),
                                             ensure_ascii=False))
                return
            time.sleep(0.2)
    finally:
        try:
            store.close()                                 # this thread's connection
        except Exception:
            pass


def _dev_ready(store, p, ctx, host):
    ws, d, conf, port = ctx['ws'], ctx['dir'], ctx['conf'], ctx['port']
    upstream = f'http://[{host}]:{port}' if ':' in host else f'http://{host}:{port}'
    progress = os.path.join(d, '.live-progress')
    preview = None
    try:
        preview = _register_live(progress, (ws.get('run') or {}).get('title') or ws['wid'])
    except Exception as e:      # the dev server runs; only the framable preview is missing
        _log(p, tr('Could not register the live preview: {v0}: {e}', v0=type(e).__name__, e=e))
    _write_live(progress, upstream, d, conf['dev_script'], p.get('pid'), url=preview)
    try:
        _ensure_proxy()
    except Exception as e:
        _log(p, tr("The live proxy didn't start: {v0}: {e}", v0=type(e).__name__, e=e))
    R.proc_update(store, p['id'], only_state='running',
                  note=json.dumps({'repo': ws['repo'], 'ready': True, 'host': host, 'preview_url': preview},
                                  ensure_ascii=False))


def dev_stop(wid, cfg=None, board=None):
    cfg = cfg or _cfg()
    store = _store(cfg)
    ws = resolve(wid, cfg, board)
    reap(store)
    running = R.processes(store, wid=wid, kind='dev', states=('running',))
    for p in running:
        stop_process(store, p)
    if ws.get('dir') and os.path.isfile(os.path.join(ws['dir'], '.live-progress', 'live.json')):
        _write_live(os.path.join(ws['dir'], '.live-progress'), None, ws['dir'], None, None, stopped=True)
    return {'dev': dev_state(store, wid), 'stopped': len(running)}


# ---------------------------------------------------------------- open in editor / terminal / Finder

def open_argv(cfg, app, d):
    if app == 'editor':
        ed = S.resolve_editor(cfg)
        if not ed:
            raise WorkspaceError(tr('No editor set and idea not found (Settings → Editor)'))
        return [ed['value'], d] if ed['kind'] == 'command' else [_open_bin(), '-a', ed['value'], d]
    if app == 'terminal':
        return [_open_bin(), '-a', S.ws_conf(cfg).get('terminal_app') or 'Terminal', d]
    if app == 'finder':
        return [_open_bin(), '-a', 'Finder', d]
    raise WorkspaceError(tr('app can only be editor / terminal / finder'))


def _open_bin():
    return shutil.which('open') or '/usr/bin/open'


def open_in(wid, app, cfg=None, board=None):
    cfg = cfg or _cfg()
    ws = resolve(wid, cfg, board)
    d = _need_dir(ws)
    argv = open_argv(cfg, app, d)
    try:
        r = subprocess.run(argv, capture_output=True, text=True, timeout=20, stdin=subprocess.DEVNULL)
    except Exception as e:
        raise WorkspaceError(tr('Cannot open: {v0}: {e}', v0=type(e).__name__, e=e), 500)
    if r.returncode != 0:
        raise WorkspaceError(tr('Cannot open (exit code {returncode}): {v1}', returncode=r.returncode, v1=_last_line(r)), 500)
    return {'opened': app, 'dir': d, 'argv': argv}


# ---------------------------------------------------------------- rename / pin / archive, duplicate, delete

def _kv_meta(store):
    return store.kv_get('workspace.meta', {}) or {}


def workspace_meta(store, wid):
    """{name, pinned, archived} for any workspace (hub runs: their run row; others: config_kv workspace.meta)."""
    if wid.startswith(HUB_PREFIX):
        run = R.get(store, wid[len(HUB_PREFIX):]) or {}
        return {'name': run.get('name'), 'pinned': bool(run.get('pinned')), 'archived': bool(run.get('archived'))}
    m = _kv_meta(store).get(wid) or {}
    return {'name': m.get('name'), 'pinned': bool(m.get('pinned')), 'archived': bool(m.get('archived'))}


def patch_workspace(wid, body, cfg=None, board=None):
    cfg = cfg or _cfg()
    store = _store(cfg)
    if not isinstance(body, dict) or not body:
        raise WorkspaceError(tr('What should change? name / pinned / archived can change'))
    upd = {}
    for k, v in body.items():
        if k == 'name':
            if v is not None and (not isinstance(v, str) or len(v.strip()) > 120):
                raise WorkspaceError(tr('The name must be text of at most 120 characters'))
            upd['name'] = (v or '').strip() or None
        elif k in ('pinned', 'archived'):
            if not isinstance(v, bool):
                raise WorkspaceError(tr('{k} can only be true / false', k=k))
            upd[k] = v
        else:
            raise WorkspaceError(tr('Cannot change {k} (name / pinned / archived can change)', k=k))
    ws = resolve(wid, cfg, board)
    if ws.get('run'):
        R.update(store, ws['run']['id'], **{k: (int(v) if isinstance(v, bool) else v) for k, v in upd.items()})
    else:
        with _meta_lock:                  # read-modify-write of one shared kv value
            meta = _kv_meta(store)
            meta[wid] = dict(meta.get(wid) or {}, **upd)
            store.kv_set('workspace.meta', meta)
    return {'workspace': dict({'id': wid}, **workspace_meta(store, wid))}


def duplicate(wid, cfg=None, board=None, given_cfg=None):
    """A new run on the same issue with the same profile, budget, permission mode, repos and note."""
    cfg = cfg or _cfg()
    ws = resolve(wid, cfg, board)
    run = _need_hub(ws, tr('copied'))
    from . import dispatch as D
    repos = [e['repo'] for e in run.get('repos') or []] or None
    new = D.start(run['issue_id'], run['profile'], budget_usd=run.get('budget_usd'),
                  permission_mode=run.get('permission_mode'), repo=run.get('repo'), note=run.get('note'),
                  repos=repos if repos and len(repos) > 1 else None, cfg=given_cfg, duplicate_of=run['id'])
    return {'run': new}


def _merged(repo, branch, base):
    if not branch:
        return False
    if _git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch], repo).returncode != 0:
        return False
    ref = base or 'HEAD'
    return _git(['merge-base', '--is-ancestor', branch, ref], repo).returncode == 0


def remove_worktree(repo, wt, force=False):
    if not wt:
        return {'ok': True, 'note': tr('No worktree')}
    if not os.path.exists(wt):
        _git(['worktree', 'prune'], repo)
        return {'ok': True, 'note': tr('The worktree is gone')}
    r = _git(['worktree', 'remove'] + (['--force'] if force else []) + [wt], repo, timeout=120)
    if r.returncode != 0:
        return {'ok': False, 'note': _last_line(r)}
    return {'ok': True, 'note': ''}


def delete_workspace(wid, confirm=False, force=False, cfg=None, board=None):
    """Stops the run and its processes, removes each worktree (`git worktree remove`, --force only with force) and
    deletes each branch only when it is merged into its base (or with force). The run row stays, marked deleted."""
    if not confirm:
        raise WorkspaceError(tr('Deleting needs confirmation (confirm=1)'))
    cfg = cfg or _cfg()
    store = _store(cfg)
    ws = resolve(wid, cfg, board)
    run = _need_hub(ws, tr('deleted'))
    from . import dispatch as D
    if run['state'] in R.ACTIVE:
        D.stop(run['id'], cfg=cfg)          # stops the agent first; its cleanup script then starts
    # a run that ended this instant (on its own, or stopped by another request) is marked ended a moment before its
    # cleanup script is started: wait for that script to exist, or the loop below has nothing to wait for
    D.wait_closed(run['id'])
    reap(store, cfg)
    for p in R.processes(store, wid=wid, kind='dev', states=('running',)):
        stop_process(store, p)
    for p in R.processes(store, run_id=run['id'], kind='setup', states=('running',)):
        stop_process(store, p)
    limit = _timeout(cfg, 'cleanup')
    end = time.time() + (limit or 300)
    while R.processes(store, run_id=run['id'], kind='cleanup', states=('running',)) and time.time() < end:
        time.sleep(0.1)
        reap(store, cfg)                    # cleanup must finish before its worktree goes
    for p in R.processes(store, run_id=run['id'], states=('running',)):
        if p['kind'] != 'agent':
            stop_process(store, p)
    results = []
    for e in run_repos(run):
        repo, wt, branch = e.get('path') or run.get('repo_path'), e.get('worktree'), e.get('branch')
        res = {'repo': e.get('repo'), 'worktree': wt, 'branch': branch}
        if not repo or not os.path.isdir(repo):
            res.update(worktree_removed=False, branch_deleted=False, note=tr('The main checkout directory is gone'))
            results.append(res)
            continue
        rm = remove_worktree(repo, wt, force=force)
        res['worktree_removed'] = rm['ok']
        if not rm['ok']:
            res.update(branch_deleted=False, note=tr('The worktree was not deleted (uncommitted changes? add force=1 to force): {v0}', v0=rm['note']))
            results.append(res)
            continue
        merged = _merged(repo, branch, e.get('base'))
        if branch and (merged or force):
            r = _git(['branch', '-D' if force and not merged else '-d', branch], repo)
            if r.returncode != 0 and merged:      # -d checks against HEAD; merged into base is enough here
                r = _git(['branch', '-D', branch], repo)
            res['branch_deleted'] = r.returncode == 0
            res['note'] = '' if r.returncode == 0 else _last_line(r)
        else:
            res['branch_deleted'] = False
            res['note'] = tr('Branch {branch} is not merged into {v1} yet; kept (force=1 deletes it)', branch=branch, v1=e.get('base') or tr('the base')) if branch else ''
        results.append(res)
    gone = all(r.get('worktree_removed') for r in results)
    if gone:
        R.update(store, run['id'], deleted_at=time.time())
        try:
            for p in [os.path.join(workspaces_dir(cfg), run.get('slug') or '')]:
                if run.get('slug') and os.path.isdir(p) and not os.listdir(p):
                    os.rmdir(p)
        except OSError:
            pass
    return {'deleted': gone, 'repos': results}


# ---------------------------------------------------------------- hub worktrees, orphans

def _du_kb(path):
    try:
        r = subprocess.run(['du', '-sk', path], capture_output=True, text=True, timeout=60)
        return int(r.stdout.split()[0]) if r.returncode == 0 and r.stdout.split() else None
    except Exception:
        return None


def _git_worktrees(repo):
    r = _git(['worktree', 'list', '--porcelain'], repo, timeout=20)
    out, cur = [], {}
    for line in (r.stdout or '').splitlines() + ['']:
        if not line.strip():
            if cur.get('worktree'):
                out.append(cur)
            cur = {}
            continue
        k, _, v = line.partition(' ')
        cur[k] = v or True
    return out


def _is_hub_path(cfg, repo, path):
    p = os.path.realpath(path)
    hub_local = os.path.realpath(os.path.join(repo, '.claude', 'worktrees'))
    if p.startswith(hub_local + os.sep) and os.path.basename(p).startswith('hub-'):
        return True
    return p.startswith(os.path.realpath(workspaces_dir(cfg)) + os.sep)


def _preparing_owner(cfg, preparing, path):
    base = os.path.basename(path.rstrip('/'))
    if base.startswith('hub-') and base[4:] in preparing:
        return preparing[base[4:]]
    parent = os.path.dirname(os.path.realpath(path))
    if os.path.dirname(parent) == os.path.realpath(workspaces_dir(cfg)):
        return preparing.get(os.path.basename(parent))
    return None


def list_worktrees(cfg=None, sizes=True):
    """Hub worktrees in every known repo: {path, repo, branch, size_kb, run_id, issue_id, run_state, orphaned}.
    orphaned = no run uses it, or its run was deleted."""
    cfg = cfg or _cfg()
    store = _store(cfg)
    from .dispatch import repo_paths
    by_path, preparing = {}, {}
    for run in R.all_runs(store):
        for e in run_repos(run):
            if e.get('worktree'):
                by_path[os.path.realpath(e['worktree'])] = run
        if run['state'] in ('queued', 'starting') and run.get('slug'):
            preparing[run['slug']] = run         # may be between `git worktree add` and recording it
    out = []
    for key, repo in sorted(repo_paths(cfg, store).items()):
        if not repo or not os.path.isdir(repo):
            continue
        for w in _git_worktrees(repo):
            path = w['worktree']
            if not _is_hub_path(cfg, repo, path):
                continue
            run = by_path.get(os.path.realpath(path)) or _preparing_owner(cfg, preparing, path)
            branch = (w.get('branch') or '').replace('refs/heads/', '') if isinstance(w.get('branch'), str) else ''
            out.append({'path': path, 'repo': key, 'repo_path': repo, 'branch': branch,
                        'exists': os.path.isdir(path), 'size_kb': _du_kb(path) if sizes and os.path.isdir(path) else None,
                        'run_id': run['id'] if run else None, 'issue_id': run.get('issue_id') if run else None,
                        'run_state': run.get('state') if run else None,
                        'orphaned': not run or bool(run.get('deleted_at'))})
    return {'worktrees': out}


def cleanup_worktrees(dry_run=True, cfg=None):
    """Removes orphaned hub worktrees (`git worktree remove`, no --force: one with uncommitted changes is kept and
    reported). Branches are kept. dry_run (the default) only lists what would go."""
    cfg = cfg or _cfg()
    rows = [w for w in list_worktrees(cfg, sizes=True)['worktrees'] if w['orphaned']]
    if dry_run:
        return {'dry_run': True, 'would_remove': rows, 'removed': [], 'kept': []}
    removed, kept = [], []
    fresh = {os.path.realpath(w['path']): w for w in list_worktrees(cfg, sizes=False)['worktrees']}
    for w in rows:
        now = fresh.get(os.path.realpath(w['path']))
        if not now or not now['orphaned']:
            continue                     # a run claimed it since the list was made
        rm = remove_worktree(w['repo_path'], w['path'])
        (removed if rm['ok'] else kept).append(dict(w, note=rm['note']))
    return {'dry_run': False, 'would_remove': [], 'removed': removed, 'kept': kept}
