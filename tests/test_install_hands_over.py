"""hub install hands a running hub over to the new build (through ensure), and leaves a stopped hub stopped."""
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_hub import config
from agent_hub.server import cli


class InstallHandsOver(unittest.TestCase):
    def run_install(self, running, same_root=True):
        calls = []
        # A fresh machine (CI) has no config yet, and install reads it: keep that first write in a temp data dir.
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as data, \
                mock.patch.dict(os.environ, {'AGENT_HUB_DATA': data}), \
                mock.patch.object(cli, 'install_root', return_value=root), \
                mock.patch.object(cli, 'hub_version', return_value=(
                    {'name': 'agent-hub', 'home': os.path.join(root if same_root else '/elsewhere', '0.3.0')}
                    if running else None)), \
                mock.patch.object(cli.subprocess, 'run', side_effect=lambda argv, **kw: calls.append(argv[1:]) if 'ensure' in argv else mock.DEFAULT), \
                mock.patch.object(cli, 'set_skin'):
            config.reset()
            try:
                cli.cmd_install(SimpleNamespace(no_build=True, skin=None))
            finally:
                config.reset()
        return calls

    def test_running_hub_is_handed_over(self):
        calls = self.run_install(True)
        self.assertEqual(len(calls), 1)
        self.assertTrue(calls[0][0].endswith('/0.3.0/bin/hub') or calls[0][0].endswith('/bin/hub'), calls)
        self.assertEqual(calls[0][1], 'ensure')

    def test_a_hub_from_another_install_root_is_never_touched(self):
        self.assertEqual(self.run_install(True, same_root=False), [])

    def test_stopped_hub_stays_stopped(self):
        self.assertEqual(self.run_install(False), [])


if __name__ == '__main__':
    unittest.main()
