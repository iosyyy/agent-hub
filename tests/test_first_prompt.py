"""A conversation without a name is called by the first thing the user asked (design R2 item 5), not by its folder."""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub.discover import _util as U  # noqa: E402
from agent_hub.discover import claude_cli, desktop  # noqa: E402

NOW = 1797600000.0


def write(path, lines):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as fh:
        for j in lines:
            fh.write(json.dumps(j) + '\n')
    os.utime(path, (NOW - 60, NOW - 60))


def user(content, **kw):
    return {'type': 'user', 'entrypoint': 'cli', 'message': {'role': 'user', 'content': content}, **kw}


class FirstPrompt(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.d = self.tmp.name

    def f(self, name, lines):
        p = os.path.join(self.d, name)
        write(p, lines)
        return p

    def test_excerpt_is_one_line_of_at_most_60_characters(self):
        self.assertEqual(U.excerpt('  Add a\n  dark   theme '), 'Add a dark theme')
        self.assertEqual(U.excerpt('# Task: add a dark theme'), 'Task: add a dark theme')
        self.assertEqual(U.excerpt('#12 is broken'), '#12 is broken')
        cut = U.excerpt('x' * 80)
        self.assertEqual((len(cut), cut[-1]), (60, '…'))
        self.assertEqual(U.excerpt('y' * 60), 'y' * 60)

    def test_claude_skips_what_the_user_did_not_type(self):
        f = self.f('a.jsonl', [
            user('Caveat: generated while running local commands', isMeta=True),
            user('<local-command-stdout>ok</local-command-stdout>'),
            user('<command-name>/clear</command-name><command-args></command-args>'),
            user([{'type': 'tool_result', 'content': 'TOOL OUTPUT'}]),
            user('A sub-agent prompt', isSidechain=True),
            user([{'type': 'text', 'text': '<ide_opened_file>notes.md</ide_opened_file>'},
                  {'type': 'text', 'text': 'Make the report page load faster'}]),
            user('A later message'),
        ])
        self.assertEqual(U.first_prompt(f), 'Make the report page load faster')

    def test_a_slash_command_gives_its_arguments(self):
        f = self.f('b.jsonl', [user('<command-message>plan</command-message><command-name>/plan</command-name>'
                                    '<command-args>the checkout rewrite</command-args>')])
        self.assertEqual(U.first_prompt(f), 'the checkout rewrite')

    def test_codex_reads_the_first_user_message_only(self):
        def item(role, text):
            return {'type': 'response_item', 'payload': {'type': 'message', 'role': role,
                                                         'content': [{'type': 'input_text', 'text': text}]}}
        f = self.f('rollout.jsonl', [
            {'type': 'session_meta', 'payload': {'id': 'x', 'base_instructions': {'text': 'user SECRET'}}},
            item('developer', 'user rules'),
            item('user', '<environment_context>cwd</environment_context>'),
            item('user', '# Context from my IDE setup:\nopen tabs\n## My request for Codex:\nReview the cart totals'),
            item('user', 'second message'),
        ])
        self.assertEqual(U.first_prompt(f, 'codex'), 'Review the cart totals')

    def test_a_found_prompt_is_kept_and_a_miss_is_read_again_when_the_file_changes(self):
        f = self.f('c.jsonl', [user('<local-command-stdout>ok</local-command-stdout>')])
        self.assertEqual(U.first_prompt(f), '')
        write(f, [user('<local-command-stdout>ok</local-command-stdout>'), user('Ship the docs page')])
        os.utime(f, (NOW, NOW))
        self.assertEqual(U.first_prompt(f), 'Ship the docs page')
        write(f, [user('Something else entirely')])
        os.utime(f, (NOW + 5, NOW + 5))
        self.assertEqual(U.first_prompt(f), 'Ship the docs page')     # the first prompt of a conversation never changes
        self.assertEqual(U.first_prompt(os.path.join(self.d, 'missing.jsonl')), '')
        self.assertEqual(U.first_prompt(None), '')


class Records(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = self.tmp.name
        self.cfg = {'_now': NOW, 'paths': {'claude_projects': os.path.join(self.root, 'projects'),
                                           'desktop_sessions': os.path.join(self.root, 'desktop')},
                    'data_dir': os.path.join(self.root, 'data'), '_claude_agents': []}
        U._index_cache.clear()

    def transcript(self, sid, lines):
        write(os.path.join(self.root, 'projects', '-w', sid + '.jsonl'), lines)

    def test_cli_session_without_a_name(self):
        cwd = os.path.join(self.root, 'repo', '.claude', 'worktrees', 'quiet-otter-1a2b3c')
        self.transcript('aaaaaaaa-0000-4000-8000-000000000001',
                        [user('Teach the importer about tab-separated files', cwd=cwd)])
        self.transcript('aaaaaaaa-0000-4000-8000-000000000002',
                        [user('Rename me', cwd=cwd), {'type': 'custom-title', 'customTitle': 'Importer cleanup'}])
        self.transcript('aaaaaaaa-0000-4000-8000-000000000003', [user('<local-command-stdout/>', cwd=cwd)])
        recs, _ = claude_cli.discover(self.cfg, desktop_cli_ids=set(), skip_ids=set())
        by = {r.native_id[-1]: r for r in recs}
        self.assertEqual(by['1'].title, 'Teach the importer about tab-separated files')
        self.assertFalse(by['1'].extra['title_placeholder'])
        self.assertEqual(by['2'].title, 'Importer cleanup')           # a name of its own wins
        self.assertEqual(by['3'].title, 'quiet-otter-1a2b3c')         # nothing asked yet: the folder, as before
        self.assertTrue(by['3'].extra['title_placeholder'])

    def test_desktop_session_the_app_has_not_named(self):
        base = {'recordKind': 'ccd', 'createdAt': (NOW - 600) * 1000, 'lastActivityAt': (NOW - 60) * 1000,
                'cwd': '/w/repo', 'worktreeName': 'quiet-otter-1a2b3c'}
        self.transcript('bbbbbbbb-0000-4000-8000-000000000001', [user('Why is the nightly export empty?')])
        self.transcript('bbbbbbbb-0000-4000-8000-000000000002', [user('a later CLI session of the same chat')])
        asked = desktop.to_record({**base, 'sessionId': 'local_1', 'cliSessionId': 'bbbbbbbb-0000-4000-8000-000000000002',
                                   'priorCliSessionIds': ['bbbbbbbb-0000-4000-8000-000000000001']}, self.cfg)
        self.assertEqual(asked.title, 'Why is the nightly export empty?')
        self.assertFalse(asked.extra['title_placeholder'])
        named = desktop.to_record({**base, 'sessionId': 'local_2', 'title': 'Export fix',
                                   'cliSessionId': 'bbbbbbbb-0000-4000-8000-000000000001'}, self.cfg)
        self.assertEqual(named.title, 'Export fix')
        empty = desktop.to_record({**base, 'sessionId': 'local_3'}, self.cfg)
        self.assertEqual(empty.title, 'quiet-otter-1a2b3c')
        self.assertTrue(empty.extra['title_placeholder'])


if __name__ == '__main__':
    unittest.main()
