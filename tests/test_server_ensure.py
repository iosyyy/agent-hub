"""ensure (start, keep, replace an old hub), install and the shim."""
import json
import os
import subprocess
import sys
import time
import unittest

from agent_hub import __version__

from .test_legacy_fixture import REPO, Env, free_ports, get_json, listening


class Ensure(unittest.TestCase):
    def setUp(self):
        self.w = Env()
        self.home = self.w.home('home')
        self.app, self.content = free_ports(2)
        self.ports = dict(AGENT_HUB_PORT=self.app, AGENT_HUB_CONTENT_PORT=self.content)

    def tearDown(self):
        for p in (self.app, self.content):
            self.w.stop_port(p)
        self.w.close()

    def test_starts_both_ports_and_proxy_then_reuses(self):
        r = self.w.run(['ensure'], self.home, check=True, **self.ports)
        self.assertEqual(r.stdout.strip(), f'http://127.0.0.1:{self.app}/')
        self.assertTrue(listening(self.app) and listening(self.content))
        v = get_json(self.app, '/api/version')
        self.assertEqual(v['version'], __version__)
        self.assertTrue(os.path.isfile(os.path.join(self.w.data(self.home), 'live-proxy.pid')))
        self.w.run(['ensure'], self.home, check=True, **self.ports)
        self.assertEqual(get_json(self.app, '/api/version')['pid'], v['pid'])      # not restarted

    def test_replaces_an_old_hub_on_the_port(self):
        old = self.w.serve(self.home, old=True, ports=[self.app], LIVE_HUB_PORT=self.app)
        self.assertEqual(subprocess.run(['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}',
                                         f'http://127.0.0.1:{self.app}/api/version'],
                                        capture_output=True, text=True).stdout, '404')   # the old hub has no version
        r = self.w.run(['ensure'], self.home, check=True, **self.ports)
        self.assertIn('旧版统筹页', r.stderr)   # the fixture home has ui.lang = zh
        old.wait(5)
        self.assertIsNotNone(old.returncode)
        self.assertEqual(get_json(self.app, '/api/version')['version'], __version__)


class InstallAndShim(unittest.TestCase):
    def setUp(self):
        self.w = Env()
        self.home = self.w.home('home')

    def tearDown(self):
        self.w.close()

    def shim(self, *argv, **extra):
        return subprocess.run([sys.executable, os.path.join(REPO, 'shim', 'hub.py')] + list(argv),
                              env=self.w.env(self.home, **extra), capture_output=True, text=True, timeout=30)

    def test_shim_falls_back_to_the_repo(self):
        r = self.shim('version')
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(REPO, r.stdout)

    def test_install_then_shim_runs_the_installed_copy(self):
        r = self.w.run(['install', '--no-build', '--skin', 'material3'], self.home, check=True)
        self.assertIn('界面：material3', r.stdout)
        with open(os.path.join(self.home, '.claude', 'live-hub', 'config.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f)['ui']['skin'], 'material3')
        root = os.path.join(self.home, '.local', 'share', 'agent-hub')
        dest = os.path.join(root, __version__)
        self.assertEqual(r.stdout.splitlines()[0], dest)
        self.assertEqual(os.readlink(os.path.join(root, 'current')), __version__)
        for rel in ('bin/hub', 'agent_hub/server/cli.py', 'src/index.html', 'src/vendor/danmaku.dom.min.js',
                    'proxy/live-proxy.cjs', 'config/defaults.json', 'shim/hub.py'):
            self.assertTrue(os.path.isfile(os.path.join(dest, rel)), rel)
        self.assertFalse(any('__pycache__' in dp for dp, _, _ in os.walk(dest)))
        r = self.shim('version', '--id', 'x')          # argv passes through unchanged
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(dest, r.stdout)                   # bin/hub resolves current -> <version>
        # installing again replaces the copy in place; --no-build keeps the web app already installed
        os.makedirs(os.path.join(dest, 'web-dist'))
        with open(os.path.join(dest, 'web-dist', 'index.html'), 'w') as fh:
            fh.write('<!doctype html>built')
        r = self.w.run(['install', '--no-build'], self.home, check=True)
        self.assertIn('沿用已装的前端', r.stdout)
        self.assertTrue(os.path.isfile(os.path.join(dest, 'bin', 'hub')))
        with open(os.path.join(dest, 'web-dist', 'index.html')) as fh:
            self.assertEqual(fh.read(), '<!doctype html>built')
        self.assertEqual([x for x in os.listdir(root) if x not in ('current', __version__)], [])

    def test_reinstall_restarts_an_idle_hub_on_the_new_build(self):
        app, content = free_ports(2)
        ports = dict(AGENT_HUB_PORT=app, AGENT_HUB_CONTENT_PORT=content)
        try:
            self.w.run(['install', '--no-build'], self.home, check=True)
            dest = os.path.join(self.home, '.local', 'share', 'agent-hub', __version__)
            r = self.shim('ensure', **ports)
            self.assertEqual(r.returncode, 0, r.stderr)
            v1 = get_json(app, '/api/version')
            with open(os.path.join(dest, 'BUILD'), encoding='utf-8') as fh:
                self.assertEqual(v1['build'], fh.read().strip())
            self.assertFalse(v1['busy'])
            self.shim('ensure', **ports)
            self.assertEqual(get_json(app, '/api/version')['pid'], v1['pid'])   # same build: kept
            time.sleep(1.1)                                                      # BUILD carries whole seconds
            self.w.run(['install', '--no-build'], self.home, check=True)
            r = self.shim('ensure', **ports)
            self.assertEqual(r.returncode, 0, r.stderr)
            v2 = get_json(app, '/api/version')
            self.assertNotEqual(v2['pid'], v1['pid'])
            self.assertNotEqual(v2['build'], v1['build'])
        finally:
            for p in (app, content):
                self.w.stop_port(p)

    def test_agent_hub_home_wins(self):
        r = self.shim('version', AGENT_HUB_HOME=REPO)
        self.assertIn(REPO, r.stdout)


if __name__ == '__main__':
    unittest.main()
