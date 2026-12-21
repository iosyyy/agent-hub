"""Settings › Executors: version and a one-line check per CLI, remembered, and fed to the tier health."""
import os
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_hub import executors as E
from agent_hub import health
from agent_hub.store import Store


class Check(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.p = mock.patch.object(E, 'find_bin', return_value='/bin/gemini')
        self.p.start()

    def tearDown(self):
        self.p.stop()
        self.store.close()
        self.tmp.cleanup()

    def test_gemini_check_is_read_only_and_ok_clears_a_block(self):
        health.note_failure(self.store, 'gemini', 'quota exceeded')
        seen = {}

        def fake(argv, input=None, **kw):
            seen['argv'] = argv
            return SimpleNamespace(returncode=0, stdout='{"response": "OK"}', stderr='')
        r = E.check({}, self.store, 'gemini', run=fake)
        self.assertTrue(r['ok'])
        self.assertIn('--approval-mode', seen['argv'])
        self.assertEqual(seen['argv'][seen['argv'].index('--approval-mode') + 1], 'plan')
        self.assertNotIn('--yolo', seen['argv'])
        self.assertEqual(E.last_checks(self.store)['gemini']['ok'], True)
        self.assertEqual(health.blocked(self.store), {})

    def test_not_signed_in_says_how_to_sign_in(self):
        err = ('Approval mode overridden to "default" because the current folder is not trusted.\n{\n  "session_id": "x",\n'
               '  "error": {\n    "type": "Error",\n    "message": "Please set an Auth method in your settings.json",\n'
               '    "code": 41\n  }\n}\n')
        fake = lambda argv, input=None, **kw: SimpleNamespace(returncode=41, stdout='', stderr=err)  # noqa: E731
        r = E.check({}, self.store, 'gemini', run=fake)
        self.assertFalse(r['ok'])
        self.assertTrue(r['note'].startswith('Not signed in: run gemini once in a terminal'), r['note'])
        self.assertIn('Please set an Auth method', r['note'])

    def test_other_errors_keep_their_last_line(self):
        fake = lambda argv, input=None, **kw: SimpleNamespace(returncode=1, stdout='', stderr='boom\nmodel not found\n')  # noqa: E731
        self.assertEqual(E.check({}, self.store, 'gemini', run=fake)['note'], 'model not found')

    def test_timeout_and_missing_cli(self):
        def slow(argv, input=None, **kw):
            raise subprocess.TimeoutExpired(argv, 1)
        self.assertIn('seconds', E.check({}, self.store, 'gemini', run=slow)['note'])
        with mock.patch.object(E, 'find_bin', return_value=None):
            with self.assertRaises(E.ExecutorError):
                E.check({}, self.store, 'gemini')

    def test_claude_check_has_no_tools_and_a_budget(self):
        argv, stdin = E.check_argv('claude', '/bin/claude')
        self.assertEqual(argv[argv.index('--tools') + 1], '')
        self.assertIn('--max-budget-usd', argv)
        self.assertEqual(stdin, E.CHECK_PROMPT)
        self.assertIn('read-only', E.check_argv('codex', '/bin/codex')[0])


if __name__ == '__main__':
    unittest.main()


class CheckOutput(unittest.TestCase):
    """Raw CLI output is cleaned (no ANSI escapes), a known failure says what to do, the long text is kept as detail,
    and every try runs in the same folder."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.p = mock.patch.object(E, 'find_bin', return_value='/bin/gemini')
        self.p.start()

    def tearDown(self):
        self.p.stop()
        self.store.close()
        self.tmp.cleanup()

    def test_ansi_is_stripped_for_every_executor(self):
        self.assertEqual(E.strip_ansi('\x1b[31mred\x1b[0m \x1b]0;title\x07done\x1b[2K'), 'red done')
        fake = lambda argv, input=None, **kw: SimpleNamespace(returncode=1, stdout='', stderr='\x1b[31mmodel not found\x1b[0m\n')  # noqa: E731
        with mock.patch.object(E, 'find_bin', return_value='/bin/codex'):
            r = E.check({}, self.store, 'codex', run=fake)
        self.assertEqual(r['note'], 'model not found')
        self.assertNotIn('\x1b', json_dump(E.last_checks(self.store)))

    def test_untrusted_folder_is_named_and_not_bypassed(self):
        seen = {}
        err = ('\x1b[31mGemini CLI is not running in a trusted directory. To proceed, either use `--skip-trust`, set the '
               '`GEMINI_CLI_TRUST_WORKSPACE=true` environment variable, or trust this directory in interactive mode.\x1b[0m\n')

        def fake(argv, input=None, cwd=None, env=None, **kw):
            seen.setdefault('cwds', []).append(cwd)
            seen['argv'], seen['env'] = argv, env
            return SimpleNamespace(returncode=1, stdout='', stderr=err)
        r = E.check({}, self.store, 'gemini', run=fake)
        E.check({}, self.store, 'gemini', run=fake)
        d = os.path.join(self.tmp.name, 'executor-check')
        self.assertEqual(seen['cwds'], [d, d])                          # the same folder every time
        self.assertEqual(r['note'], f'Folder not trusted: run gemini once in {d} and choose Trust')
        self.assertEqual(r['dir'], d)
        self.assertIn('--skip-trust', r['detail'])                       # the raw text stays available
        self.assertNotIn('\x1b', r['detail'])
        self.assertNotIn('--skip-trust', seen['argv'])
        self.assertNotIn('GEMINI_CLI_TRUST_WORKSPACE', json_dump(seen['env'] or {}))

    def test_detail_is_capped(self):
        fake = lambda argv, input=None, **kw: SimpleNamespace(returncode=2, stdout='', stderr='x' * 5000 + '\nlast line')  # noqa: E731
        r = E.check({}, self.store, 'gemini', run=fake)
        self.assertEqual(len(r['detail']), E.DETAIL_MAX)
        self.assertTrue(r['detail'].endswith('last line'))


def json_dump(v):
    import json
    return json.dumps(v)
