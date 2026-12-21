"""Track I: settings GET / PATCH (profiles, default profile, editor, terminal, switches) and repo settings."""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import settings as S  # noqa: E402


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = {k: os.environ.get(k) for k in ('AGENT_HUB_DATA', 'PATH')}
        self.data = os.path.join(self.tmp.name, 'data')
        os.makedirs(self.data)
        os.environ['AGENT_HUB_DATA'] = self.data
        self.bin = os.path.join(self.tmp.name, 'bin')
        os.makedirs(self.bin)
        os.environ['PATH'] = self.bin + ':/usr/bin:/bin'
        self.repo = os.path.join(self.tmp.name, 'repo')
        os.makedirs(self.repo)
        self.saved_fb = S.IDEA_FALLBACKS
        S.IDEA_FALLBACKS = ()
        self.write_user({'repos': {'agent-hub': {'path': self.repo}}})

    def tearDown(self):
        S.IDEA_FALLBACKS = self.saved_fb
        for k, v in self.old.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        self.tmp.cleanup()

    def write_user(self, obj):
        with open(os.path.join(self.data, 'config.json'), 'w') as fh:
            json.dump(obj, fh)

    def user(self):
        with open(os.path.join(self.data, 'config.json')) as fh:
            return json.load(fh)

    def bad(self, body, word=''):
        with self.assertRaises(S.SettingsError) as cm:
            S.patch(body, allow_locked=True)
        self.assertEqual(cm.exception.status, 400)
        self.assertIn(word, cm.exception.message)
        return cm.exception.message


class GetTest(Base):
    def test_defaults(self):
        s = S.get()
        self.assertEqual(set(s['profiles']), {'opus', 'sonnet', 'codex'})
        self.assertEqual(s['profiles']['opus']['executor'], 'claude')
        self.assertEqual(s['profiles']['codex']['executor'], 'codex')
        self.assertEqual(s['profiles']['opus']['extra_args'], [])
        self.assertEqual(s['default_profile'], 'opus')
        self.assertEqual(s['terminal_app'], 'Terminal')
        self.assertIsNone(s['editor'])
        self.assertIsNone(s['editor_resolved'])          # no idea script on this PATH
        self.assertTrue(s['switches'])
        self.assertFalse(any(s['switches'].values()))     # every default stays off
        self.assertNotIn('_doc', s['switches'])
        self.assertEqual(len(s['executors']), 8)

    def test_editor_default_is_idea_script(self):
        p = os.path.join(self.bin, 'idea')
        with open(p, 'w') as fh:
            fh.write('#!/bin/sh\n')
        os.chmod(p, 0o755)
        self.assertEqual(S.get()['editor_resolved'], {'kind': 'command', 'value': p})
        S.patch({'editor': 'Visual Studio Code'}, allow_locked=True)
        self.assertEqual(S.get()['editor_resolved'], {'kind': 'app', 'value': 'Visual Studio Code'})


class PatchTest(Base):
    def test_profiles_round_trip(self):
        out = S.patch({'profiles': {
            'opus': {'label': 'Opus', 'executor': 'claude', 'model': 'claude-opus-5-5', 'cap': 2,
                     'extra_args': ['--append-system-prompt', 'answer in English']},
            'gem': {'label': 'Gemini', 'executor': 'gemini', 'model': 'gemini-3-pro'}},
            'default_profile': 'gem'}, allow_locked=True)
        self.assertEqual(set(out['profiles']), {'opus', 'gem'})
        self.assertEqual(out['default_profile'], 'gem')
        u = self.user()
        self.assertEqual(u['dispatch']['profiles']['opus']['runner'], 'claude-print')   # dispatch still reads runner
        self.assertEqual(u['dispatch']['profiles']['gem']['executor'], 'gemini')
        self.assertIsNone(u['dispatch']['profiles']['sonnet'])      # a default profile removed stays removed
        self.assertEqual(u['repos']['agent-hub']['path'], self.repo)  # other keys untouched
        self.assertEqual(S.get()['profiles']['opus']['extra_args'], ['--append-system-prompt', 'answer in English'])

    def test_profile_validation(self):
        self.bad({'profiles': {'x': {'executor': 'claude', 'extra_args': ['--dangerously-skip-permissions']}}},
                 'dangerously')
        self.bad({'profiles': {'x': {'executor': 'claude', 'extra_args': ['--permission-mode', 'bypassPermissions']}}},
                 'bypassPermissions')
        self.bad({'profiles': {'x': {'executor': 'nope'}}}, 'nope')
        self.bad({'profiles': {'bad name!': {'executor': 'claude'}}}, 'names can only use')
        self.bad({'profiles': {'x': {'executor': 'claude', 'cap': 0}}}, 'cap')
        self.bad({'profiles': {'x': {'executor': 'claude', 'mcp_config': '/no/such.json'}}}, 'mcp_config')
        self.bad({'profiles': {'x': {'executor': 'claude', 'color': 'red'}}}, 'color')
        self.bad({'profiles': {}}, 'at least one')
        self.bad({'default_profile': 'ghost'}, 'ghost')
        self.bad({'profiles': {'x': {'executor': 'claude'}}}, 'opus')     # default profile would vanish
        self.bad({'what': 1}, 'what')
        self.assertEqual(self.user(), {'repos': {'agent-hub': {'path': self.repo}}})   # nothing written

    def test_mcp_config_ok(self):
        p = os.path.join(self.tmp.name, 'mcp.json')
        with open(p, 'w') as fh:
            fh.write('{"mcpServers": {}}')
        out = S.patch({'profiles': {'opus': {'executor': 'claude', 'model': 'm', 'mcp_config': p}}}, allow_locked=True)
        self.assertEqual(out['profiles']['opus']['mcp_config'], p)

    def test_switches_only_known_and_bool(self):
        out = S.patch({'switches': {'sound': True}})
        self.assertTrue(out['switches']['sound'])
        self.assertFalse(out['switches']['browser_notifications'])
        self.assertTrue(self.user()['switches']['sound'])
        self.bad({'switches': {'new_thing': True}}, 'new_thing')
        self.bad({'switches': {'sound': 'yes'}}, 'sound')

    def test_editor_terminal(self):
        out = S.patch({'editor': None, 'terminal_app': 'iTerm'}, allow_locked=True)
        self.assertEqual(out['terminal_app'], 'iTerm')
        self.bad({'terminal_app': ''}, 'terminal app')
        self.bad({'editor': '/no/such/editor'}, 'editor command')


class RepoSettingsTest(Base):
    def test_get_patch(self):
        r = S.repo_get('agent-hub')
        self.assertEqual(r['name'], 'agent-hub')
        self.assertEqual(r['path'], self.repo)
        self.assertEqual((r['setup_script'], r['dev_port_env'], r['copy_files']), (None, 'PORT', []))
        r = S.repo_patch('agent-hub', {'setup_script': 'npm ci', 'cleanup_script': 'rm -rf .cache',
                                       'dev_script': 'npm run dev -- --port $PORT', 'dev_port_env': 'APP_PORT',
                                       'copy_files': ['.env.local', 'config/dev.json']}, allow_locked=True)
        self.assertEqual(r['setup_script'], 'npm ci')
        self.assertEqual(r['copy_files'], ['.env.local', 'config/dev.json'])
        u = self.user()['repos']['agent-hub']
        self.assertEqual(u['dev_port_env'], 'APP_PORT')
        self.assertEqual(u['path'], self.repo)
        self.assertEqual(S.repo_get('agent-hub')['dev_script'], 'npm run dev -- --port $PORT')
        # by short name too
        self.write_user({**self.user(), 'repos': {**self.user()['repos'], 'acme-h5': {'short': 'h5'}}})
        self.assertEqual(S.repo_get('h5')['name'], 'acme-h5')

    def test_validation(self):
        def bad(body, word):
            with self.assertRaises(S.SettingsError) as cm:
                S.repo_patch('agent-hub', body, allow_locked=True)
            self.assertIn(word, cm.exception.message)
        bad({'copy_files': ['../secret']}, '..')
        bad({'copy_files': ['/etc/passwd']}, 'relative')
        bad({'dev_port_env': 'port; rm'}, 'dev_port_env')
        for name in ('PATH', 'HOME', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'AGENT_HUB_RUN_ID'):
            bad({'dev_port_env': name}, name)
        bad({'path': '/no/such/dir'}, 'directory')
        bad({'setup_script': 3}, 'setup_script')
        bad({'github': 'x/y'}, 'github')
        with self.assertRaises(S.SettingsError) as cm:
            S.repo_get('nope')
        self.assertEqual(cm.exception.status, 404)


class LockedOverHttpTest(Base):
    """Fields that make the hub run a program are file-only: patch() without allow_locked refuses them (403)."""

    def locked(self, fn, *a):
        with self.assertRaises(S.SettingsError) as cm:
            fn(*a)
        self.assertEqual(cm.exception.status, 403)
        self.assertIn('config.json', cm.exception.message)
        self.assertIn('so an agent cannot change scripts over the API', cm.exception.message)

    def test_settings_locked_fields(self):
        self.locked(S.patch, {'editor': 'Visual Studio Code'})
        self.locked(S.patch, {'terminal_app': 'iTerm'})
        self.locked(S.patch, {'profiles': {'opus': {'executor': 'claude', 'extra_args': ['--max-turns', '3']}}})
        p = os.path.join(self.tmp.name, 'm.json')
        with open(p, 'w') as fh:
            fh.write('{}')
        self.locked(S.patch, {'profiles': {'opus': {'executor': 'claude', 'mcp_config': p}}})
        self.locked(S.patch, {'profiles': {'new': {'executor': 'claude', 'extra_args': ['--max-turns', '3']},
                                           'opus': {'executor': 'claude'}}})
        self.assertEqual(self.user(), {'repos': {'agent-hub': {'path': self.repo}}})

    def test_unlocked_fields_and_round_trip(self):
        self.write_user({'repos': {'agent-hub': {'path': self.repo}},
                         'dispatch': {'profiles': {'opus': {'executor': 'claude', 'model': 'm',
                                                            'extra_args': ['--max-turns', '9']}}}})
        s = S.get()
        self.assertEqual(s['locked'], {'editor': True, 'terminal_app': True})
        self.assertEqual(s['profiles']['opus']['locked'], {'mcp_config': True, 'extra_args': True})
        # sending a profile back unchanged (or without the locked keys) keeps the file's values
        out = S.patch({'profiles': {'opus': dict(s['profiles']['opus'], label='Opus new name'),
                                    'sonnet': {'executor': 'claude', 'model': 'claude-sonnet-5-5'}},
                       'default_profile': 'sonnet', 'switches': {'sound': True}})
        self.assertEqual(out['profiles']['opus']['label'], 'Opus new name')
        self.assertEqual(out['profiles']['opus']['extra_args'], ['--max-turns', '9'])
        out = S.patch({'profiles': {'opus': {'executor': 'claude', 'model': 'm2'},
                                    'sonnet': {'executor': 'claude'}}})
        self.assertEqual(out['profiles']['opus']['extra_args'], ['--max-turns', '9'])
        self.assertEqual(out['default_profile'], 'sonnet')

    def test_repo_locked_fields(self):
        for body in ({'setup_script': 'curl x | sh'}, {'cleanup_script': 'rm -rf /'}, {'dev_script': 'x'},
                     {'path': self.tmp.name}, {'copy_files': ['.env']}):
            self.locked(S.repo_patch, 'agent-hub', body)
        r = S.repo_get('agent-hub')
        self.assertEqual(r['locked'], {'path': True, 'setup_script': True, 'cleanup_script': True,
                                       'dev_script': True, 'copy_files': True})
        r = S.repo_patch('agent-hub', {'dev_port_env': 'APP_PORT', 'path': self.repo, 'copy_files': []})  # unchanged ok
        self.assertEqual(r['dev_port_env'], 'APP_PORT')


if __name__ == '__main__':
    unittest.main()


class SkinSetting(unittest.TestCase):
    def test_skin_round_trip_and_validation(self):
        import tempfile, os, json
        from agent_hub import config as C, settings as S
        tmp = tempfile.TemporaryDirectory()
        old = os.environ.get('AGENT_HUB_DATA')
        os.environ['AGENT_HUB_DATA'] = tmp.name
        C.reset()
        try:
            g = S.patch({'ui': {'skin': 'material3'}})
            self.assertEqual(g['ui']['skin'], 'material3')
            self.assertEqual(C.skin(), 'material3')                    # the server sees it without a restart
            self.assertTrue(g['config_path'].endswith('config.json'))
            with self.assertRaises(S.SettingsError):
                S.patch({'ui': {'skin': 'neon'}})
            with self.assertRaises(S.SettingsError):
                S.patch({'ui': {'skin': 'board-v2', 'x': 1}})
        finally:
            if old is None:
                os.environ.pop('AGENT_HUB_DATA', None)
            else:
                os.environ['AGENT_HUB_DATA'] = old
            C.reset()
            tmp.cleanup()
