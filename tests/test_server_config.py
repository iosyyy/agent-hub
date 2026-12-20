"""Config: defaults copied on first run, the user's copy merged over defaults, environment overrides."""
import json
import os
import shutil
import tempfile
import unittest

from agent_hub import config

KEYS = ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT', 'LIVE_HUB_PORT', 'LIVE_HUB_IDLE_EXIT_S',
        'LIVE_HUB_SESSIONS_ROOT')


class ConfigTest(unittest.TestCase):
    def setUp(self):
        self.saved = {k: os.environ.pop(k, None) for k in KEYS}
        self.tmp = tempfile.mkdtemp()
        os.environ['AGENT_HUB_DATA'] = os.path.join(self.tmp, 'data')
        config.reset()

    def tearDown(self):
        for k, v in self.saved.items():
            os.environ.pop(k, None)
            if v is not None:
                os.environ[k] = v
        config.reset()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_first_run_writes_an_override_file_and_uses_defaults(self):
        c = config.load()
        self.assertTrue(os.path.isfile(c.config_path))
        with open(c.config_path) as f:
            self.assertEqual(list(json.load(f)), ['_doc'])         # overrides only; defaults keep flowing in
        self.assertEqual((c.app_port, c.content_port), (18800, 18801))
        self.assertEqual((c.live_ports.start, c.live_ports.stop), (18810, 18890))
        self.assertEqual(c.idle_exit_s, 600)
        self.assertEqual(c.session_window_s, 7 * 86400)
        self.assertEqual(c.registry_path, os.path.join(self.tmp, 'data', 'registry.json'))

    def test_user_copy_wins_and_new_defaults_still_arrive(self):
        d = os.path.join(self.tmp, 'data')
        os.makedirs(d)
        with open(os.path.join(d, 'config.json'), 'w') as f:
            json.dump({'ports': {'app': 19000}, 'idle_exit_minutes': 2}, f)
        c = config.load()
        self.assertEqual((c.app_port, c.content_port, c.idle_exit_s), (19000, 18801, 120))
        self.assertIn('switches', c.raw)      # missing from the user's copy, taken from defaults

    def test_env_overrides_new_names_before_old(self):
        os.environ['LIVE_HUB_PORT'] = '19100'
        self.assertEqual(config.load().app_port, 19100)
        os.environ['AGENT_HUB_PORT'] = '19200'
        os.environ['AGENT_HUB_CONTENT_PORT'] = '19201'
        os.environ['LIVE_HUB_IDLE_EXIT_S'] = '5'
        os.environ['LIVE_HUB_SESSIONS_ROOT'] = '/x/y'
        c = config.load()
        self.assertEqual((c.app_port, c.content_port, c.idle_exit_s, c.sessions_root), (19200, 19201, 5, '/x/y'))

    def test_default_data_dir_follows_home(self):
        os.environ.pop('AGENT_HUB_DATA')
        self.assertEqual(config.data_dir(), os.path.join(os.path.expanduser('~'), '.claude', 'live-hub'))


if __name__ == '__main__':
    unittest.main()


class ForeignProxyPid(unittest.TestCase):
    """A pid file copied from another data dir must never make stop_proxy stop that process."""

    def test_copied_pid_file_is_ignored(self):
        import subprocess
        from agent_hub import live
        saved = os.environ.get('AGENT_HUB_DATA')
        tmp = tempfile.mkdtemp()
        p = subprocess.Popen(['sleep', '30'])
        try:
            os.environ['AGENT_HUB_DATA'] = tmp
            config.reset()
            with open(os.path.join(tmp, 'live-proxy.pid'), 'w') as f:
                f.write(str(p.pid))
            self.assertIsNone(live.proxy_pid())
            live.stop_proxy()
            self.assertIsNone(p.poll())
        finally:
            p.kill()
            p.wait()
            if saved is None:
                os.environ.pop('AGENT_HUB_DATA', None)
            else:
                os.environ['AGENT_HUB_DATA'] = saved
            config.reset()
            shutil.rmtree(tmp, ignore_errors=True)
