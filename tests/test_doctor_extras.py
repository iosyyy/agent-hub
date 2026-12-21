"""hub doctor's read-only extras: PermissionRequest hooks in the Claude settings files."""
import json
import os
import tempfile
import unittest

from agent_hub.server import cli


class HookWarning(unittest.TestCase):
    def test_names_every_permission_request_hook_once(self):
        with tempfile.TemporaryDirectory() as home:
            with open(os.path.join(home, 'settings.json'), 'w') as fh:
                json.dump({'hooks': {
                    'PermissionRequest': [{'hooks': [{'type': 'http', 'url': 'http://127.0.0.1:23333/permission'},
                                                     {'type': 'command', 'command': '~/.claude/hooks/x.sh'}]}],
                    'Stop': [{'hooks': [{'type': 'command', 'command': 'not-me'}]}]}}, fh)
            with open(os.path.join(home, 'settings.local.json'), 'w') as fh:
                json.dump({'hooks': {'PermissionRequest': [{'matcher': 'Bash', 'hooks': [{'type': 'command', 'command': 'y'}]}]}}, fh)
            w = cli.hook_warning(home)
            self.assertIn('There are 3 PermissionRequest hooks', w)
            self.assertIn('http://127.0.0.1:23333/permission (settings.json)', w)
            self.assertIn('y (settings.local.json)', w)
            self.assertNotIn('not-me', w)

    def test_none_without_hooks_or_files(self):
        with tempfile.TemporaryDirectory() as home:
            self.assertIsNone(cli.hook_warning(home))
            with open(os.path.join(home, 'settings.json'), 'w') as fh:
                fh.write('{not json')
            self.assertIsNone(cli.hook_warning(home))


if __name__ == '__main__':
    unittest.main()
