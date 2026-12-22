"""CLI parity: the same command sequence through src/hub.py and bin/hub leaves the same data and prints the same.

Each side runs in its own temp world, one after the other, on the same pair of live ports (picked once; a world's
close() returns only when its live proxy has released them).
"""
import json
import os
import subprocess
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler

from agent_hub.server.run import Server

from .test_legacy_fixture import Env, free_live_ports, free_port, listening


def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


class Upstream(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        b = b'<!doctype html><title>up</title>ok'
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)


def run_sequence(old, app_port, upstream, live):
    """Returns (transcript, final data) with temp paths and request-time values normalised. live: the live ports
    of this side's registry; both sides get the same pair, one after the other."""
    assert not any(listening(p) for p in live), f'live ports {live} are still taken'
    w = Env(live=live)
    try:
        home = w.home('home')
        data = w.data(home)
        root = w.root
        with open(os.path.join(root, 'pages', 'be', 'config.json'), 'w', encoding='utf-8') as f:
            json.dump({'title': 'backend', 'kind': 'backend', 'views': [{'title': 'Home', 'actual': '/'}]}, f)
        port_env = {'LIVE_HUB_PORT': app_port} if old else {'AGENT_HUB_PORT': app_port}
        out = []

        def run(*argv):
            r = w.run(list(argv), home, old=old, **port_env)
            text = (r.stdout + '\n#ERR ' + r.stderr.strip().splitlines()[-1] if r.stderr.strip() else r.stdout)
            text = text.replace(root, '<ROOT>')
            if argv[0] == 'check' and text.startswith('{'):      # first line is the live status JSON, it carries the live.json mtime
                lines = text.splitlines()
                st = json.loads(lines[0])
                st.pop('updated', None)
                text = '\n'.join([json.dumps(st, sort_keys=True, ensure_ascii=False)] + lines[1:])
            out.append((argv, r.returncode, text))
            return r

        run('register', '--id', 'manual-x', '--title', 'X task', '--session', 'codex', '--model', 'gpt-6.3-astra',
            '--note', 'Step one')
        run('register', '--id', 'manual-x', '--note', 'Step two')
        run('keep', '--id', 'be-page')
        run('archive', '--id', 'done-page')
        run('release', '--id', 'done-page')
        run('archive', '--id', 'be-page')
        run('unarchive', '--id', 'be-page')
        run('owner', '--id', 'be-page', '--model', 'Sonnet 5.5', '--session-id', 'local_q')
        run('keep', '--session-id', 'local_aaaa0001')
        run('archive', '--session-id', 'local_cccc0003')
        run('release', '--session-id', 'local_aaaa0001')
        run('archive', '--id', 'nope')
        run('unregister', '--id', 'manual-x')
        run('live', '--dir', os.path.join(root, 'pages', 'be'), '--upstream', f'http://127.0.0.1:{upstream}/',
            '--by', 'test', '--cmd', 'serve it', '--note', 'It is up', '--fallback', 'http://127.0.0.1:9/')
        # the proxy needs a moment to bind the live port after it starts
        live_port = next(i for i in load(os.path.join(data, 'registry.json')) if i['id'] == 'be-page')['live_port']
        for _ in range(50):
            if listening(live_port):
                break
            time.sleep(0.1)
        run('check', '--id', 'be-page')
        run('live', '--dir', os.path.join(root, 'pages', 'be'), '--stopped')
        run('check', '--dir', os.path.join(root, 'pages', 'be'))
        run('check', '--id', 'nope')
        run('live')
        run('bogus')

        def strip(obj):
            if isinstance(obj, dict):
                return {k: strip(v) for k, v in obj.items()
                        if k not in ('added', 'touched', 'keep', 'archived', 'started_at', 'updated_at', 'ts')
                        or not isinstance(v, str)}
            if isinstance(obj, list):
                return [strip(x) for x in obj]
            if isinstance(obj, str):
                return obj.replace(root, '<ROOT>')
            return obj

        reg = load(os.path.join(data, 'registry.json'))
        for it in reg:                       # timestamps become presence flags
            for k in ('keep', 'archived'):
                if k in it:
                    it[k] = True
            if not it.get('dir'):            # deliberate fix: dirless cards get no live port (see legacy.assign_ports)
                it.pop('live_port', None)
        final = {
            'registry': strip(reg),
            'overrides': load(os.path.join(data, 'overrides.json')),
            'live': strip(load(os.path.join(root, 'pages', 'be', 'live.json'))),
            'progress': [strip(json.loads(x)) for x in read(os.path.join(root, 'pages', 'be', 'progress.jsonl')).splitlines()][3:],
        }
        return out, final
    finally:
        w.close()                            # returns once the live proxy is gone and its ports are free again


class CliParity(unittest.TestCase):
    maxDiff = None

    @classmethod
    def setUpClass(cls):
        cls.up = Server(('127.0.0.1', 0), Upstream)   # binds without the slow host-name lookup
        threading.Thread(target=cls.up.serve_forever, daemon=True).start()
        port = free_port()
        up = cls.up.server_address[1]
        live = free_live_ports(2)
        cls.old = run_sequence(True, port, up, live)
        cls.new = run_sequence(False, port, up, live)

    @classmethod
    def tearDownClass(cls):
        cls.up.shutdown()

    def test_same_output_and_exit_codes(self):
        old_out, new_out = self.old[0], self.new[0]
        self.assertEqual(len(old_out), len(new_out))
        for (argv, rc_a, a), (_, rc_b, b) in zip(old_out, new_out):
            self.assertEqual(rc_a, rc_b, argv)
            if argv[0] == 'bogus':           # usage text: the new CLI documents more commands
                self.assertNotEqual(rc_b, 0)
                continue
            self.assertEqual(a, b, argv)

    def test_same_data(self):
        self.assertEqual(self.old[1], self.new[1])

    def test_check_results(self):
        checks = [(a, rc) for a, rc, _ in self.new[0] if a[0] == 'check']
        self.assertEqual(checks[0], (('check', '--id', 'be-page'), 0))      # up and framable through the proxy
        self.assertEqual(checks[1][1], 1)                                    # after live --stopped
        self.assertEqual(checks[2][1], 1)                                    # no such card


SLOW_PROXY = r'''
import signal, socket, sys, time
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', int(sys.argv[1])))
s.listen(64)
signal.signal(signal.SIGTERM, lambda *a: (time.sleep(1.5), sys.exit(0)))   # takes its time to go, like a busy proxy
print('up', flush=True)
while True:
    time.sleep(0.05)
'''


class WorldClose(unittest.TestCase):
    """The parity tests build two worlds one after the other on the same live ports. That only works when closing
    the first one really frees them, however long its live proxy takes to exit."""

    def test_close_returns_when_the_live_proxy_has_released_its_ports(self):
        w = Env()
        home = w.home('home', with_registry=False)
        proxy = subprocess.Popen([sys.executable, '-c', SLOW_PROXY, str(w.live[0])], stdout=subprocess.PIPE,
                                 start_new_session=True)
        try:
            self.assertEqual(proxy.stdout.readline().strip(), b'up')
            with open(os.path.join(w.data(home), 'live-proxy.pid'), 'w') as f:
                f.write(str(proxy.pid))
            self.assertTrue(listening(w.live[0]))
            live = list(w.live)
            t0 = time.time()
            w.close()
            self.assertLess(time.time() - t0, 10)                # it waited for the proxy, not for its own time limit
            self.assertFalse(listening(live[0]))                 # free the moment close() returns: no sleep needed
            self.assertEqual(free_live_ports(2), live)           # so the next world can take the very same ports
        finally:
            proxy.kill()
            proxy.wait()
            proxy.stdout.close()


class RegistryLock(unittest.TestCase):
    def test_parallel_registers_lose_nothing(self):
        w = Env()
        try:
            home = w.home('home', with_registry=False)
            env = w.env(home, AGENT_HUB_PORT=free_port())
            procs = [subprocess.Popen([sys.executable, os.path.join(os.path.dirname(os.path.dirname(
                os.path.abspath(__file__))), 'bin', 'hub'), 'register', '--id', f'c{i}', '--title', f'T{i}'],
                env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) for i in range(12)]
            for p in procs:
                p.wait(60)
                self.assertEqual(p.returncode, 0, p.stderr.read().decode())
                p.stderr.close()
            reg = load(os.path.join(w.data(home), 'registry.json'))
            self.assertEqual(sorted(i['id'] for i in reg), sorted(f'c{i}' for i in range(12)))
            # one proxy only, even with twelve CLIs starting it at once
            out = subprocess.run(['pgrep', '-f', 'live-proxy.cjs'], capture_output=True, text=True).stdout.split()
            pid = read(os.path.join(w.data(home), 'live-proxy.pid')).strip()
            mine = [p for p in out if _env_of(p, w.data(home))]
            self.assertEqual(mine, [pid])
        finally:
            w.close()


def _env_of(pid, data):
    """True when the process runs with AGENT_HUB_DATA=data (macOS `ps eww` shows the environment)."""
    r = subprocess.run(['ps', 'eww', '-p', pid], capture_output=True, text=True).stdout
    return f'AGENT_HUB_DATA={data}' in r


if __name__ == '__main__':
    unittest.main()
