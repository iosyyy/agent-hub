"""<data>/config.json holds overrides only; an unedited full copy of shipped defaults is migrated."""
import json
import os
import tempfile
import unittest

from agent_hub import config as C


class UserFile(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.f = os.path.join(self.tmp.name, 'config.json')

    def tearDown(self):
        self.tmp.cleanup()

    def test_current_defaults_are_listed(self):
        # changing config/defaults.json? add its fingerprint to SHIPPED_DEFAULTS (agent_hub/config.py)
        with open(C.DEFAULTS_FILE, encoding='utf-8') as f:
            self.assertIn(C._fingerprint(json.load(f)), C.SHIPPED_DEFAULTS)

    def test_first_run_writes_overrides_only(self):
        C._init_user_file(self.f)
        with open(self.f, encoding='utf-8') as f:
            self.assertEqual(list(json.load(f)), ['_doc'])

    def test_unedited_copy_is_migrated_with_a_backup(self):
        with open(C.DEFAULTS_FILE, encoding='utf-8') as f:
            full = json.load(f)
        with open(self.f, 'w', encoding='utf-8') as f:
            json.dump(full, f)
        C._init_user_file(self.f)
        with open(self.f, encoding='utf-8') as f:
            self.assertEqual(list(json.load(f)), ['_doc'])
        self.assertTrue([x for x in os.listdir(self.tmp.name) if x.startswith('config.json.bak-')])

    def test_edited_copy_is_left_alone(self):
        with open(C.DEFAULTS_FILE, encoding='utf-8') as f:
            full = json.load(f)
        full['dispatch']['budget_usd'] = 7
        with open(self.f, 'w', encoding='utf-8') as f:
            json.dump(full, f)
        C._init_user_file(self.f)
        with open(self.f, encoding='utf-8') as f:
            self.assertEqual(json.load(f)['dispatch']['budget_usd'], 7)


if __name__ == '__main__':
    unittest.main()
