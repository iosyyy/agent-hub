"""Track K: hub-chat records on the board and messages read back from the CLIs' own session files."""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_chat'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import chatfix as X  # noqa: E402
from agent_hub import chat as C  # noqa: E402
from agent_hub.discover import chats as DC  # noqa: E402
from agent_hub.model import SessionRecord, SourceHealth  # noqa: E402


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name)
        self.m = C.manager()

    def tearDown(self):
        self.env.close()
        self.tmp.cleanup()

    def cfg(self):
        from agent_hub.board import load_config
        return load_config()


class HubChatRecords(Base):
    def test_issue_chat_is_a_record(self):
        a = self.m.create(executor='claude', dir=self.env.work, issue_id='i_chat_1')
        self.m.create(executor='claude', dir=self.env.work)          # not bound: no workspace
        recs, h = DC.discover(self.cfg())
        self.assertEqual([r.native_id for r in recs], [a['id']])
        r = recs[0]
        self.assertEqual(r.source, 'hub-chat')
        self.assertEqual(r.cwd, self.env.work)
        self.assertEqual(r.state, 'idle')
        self.assertEqual(r.extra['issue_id'], 'i_chat_1')
        self.assertEqual(r.extra['chat']['id'], a['id'])
        self.assertTrue(h.ok)

    def test_merge_drops_cli_duplicates_and_adds_chats(self):
        a = self.m.create(executor='claude', dir=self.env.work, issue_id='i_chat_1')
        dup = SessionRecord(source='claude-cli', native_id=a['session_id'], title='dup')
        other = SessionRecord(source='claude-cli', native_id='other', title='keep')
        health = [SourceHealth('claude-cli', True, 2, '')]
        out = DC.merge([dup, other], health, self.cfg())
        self.assertEqual([(r.source, r.native_id) for r in out], [('claude-cli', 'other'), ('hub-chat', a['id'])])
        self.assertEqual(health[-1].source, 'hub-chat')

    def test_merge_never_raises(self):
        out = DC.merge([SessionRecord(source='desktop', native_id='x', title='t')], [], {'data_dir': '/dev/null/x'})
        self.assertEqual(len(out), 1)

    def test_no_db_no_records(self):
        recs, h = DC.discover({'data_dir': os.path.join(self.env.tmp, 'empty')})
        os.environ.pop('AGENT_HUB_DATA', None)
        self.assertEqual(recs, [])
        self.assertTrue(h.ok)

    def test_discover_all_includes_hub_chat(self):
        from agent_hub.discover import discover_all
        a = self.m.create(executor='claude', dir=self.env.work, issue_id='i_chat_1')
        recs, _ = discover_all(self.cfg())
        self.assertIn(('hub-chat', a['id']), [(r.source, r.native_id) for r in recs])

    def test_board_puts_chat_on_its_issue(self):
        from agent_hub import board as B
        a = self.m.create(executor='claude', dir=self.env.work, issue_id='i_chat_1')
        b = B.build(self.cfg(), store=self.env.store, block_prs=None)
        issue = next(i for i in b['issues'] if any(w['native_id'] == a['id'] for w in i['workspaces']))
        self.assertEqual(issue['id'], 'i_chat_1')
        ws = next(w for w in issue['workspaces'] if w['native_id'] == a['id'])
        self.assertEqual(ws['source'], 'hub-chat')


class History(Base):
    def write(self, path, lines):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w') as fh:
            for j in lines:
                fh.write(json.dumps(j, ensure_ascii=False) + '\n')

    def test_claude_transcript_text_and_tool_summaries(self):
        sid = 'aaaaaaaa-2222-4333-8444-555555555555'
        long_input = {'command': 'echo ' + 'y' * 900}
        self.write(os.path.join(self.env.projects, '-x', sid + '.jsonl'), [
            {'type': 'summary', 'summary': 'ignored'},
            {'type': 'user', 'isMeta': True, 'message': {'role': 'user', 'content': '<command-name>meta</command-name>'}},
            {'type': 'user', 'timestamp': 't1', 'message': {'role': 'user', 'content': [
                {'type': 'text', 'text': 'question'}, {'type': 'image', 'source': {'type': 'base64', 'data': 'AAAA'}}]}},
            {'type': 'assistant', 'timestamp': 't2', 'message': {'role': 'assistant', 'content': [
                {'type': 'thinking', 'thinking': 'secret'}, {'type': 'text', 'text': 'let me look'},
                {'type': 'tool_use', 'id': 'tu1', 'name': 'Bash', 'input': long_input}]}},
            {'type': 'user', 'message': {'role': 'user', 'content': [
                {'type': 'tool_result', 'tool_use_id': 'tu1', 'content': [{'type': 'text', 'text': 'z' * 2000}]}]}},
            {'type': 'assistant', 'isSidechain': True, 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'sub'}]}},
            {'type': 'assistant', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'done'}]}},
        ])
        msgs = C.read_claude_messages(sid, self.cfg())
        self.assertEqual([m['role'] for m in msgs], ['user', 'assistant', 'tool', 'tool_result', 'assistant'])
        self.assertEqual(msgs[0]['text'], 'question [image]')
        self.assertEqual(msgs[0]['ts'], 't1')
        self.assertEqual(msgs[1]['text'], 'let me look')
        self.assertEqual(msgs[2]['name'], 'Bash')
        self.assertLessEqual(len(msgs[2]['text']), 400)
        self.assertLessEqual(len(msgs[3]['text']), 400)
        self.assertNotIn('secret', json.dumps(msgs, ensure_ascii=False))

    def test_codex_rollout(self):
        tid = 'bbbbbbbb-2222-4333-8444-555555555555'
        self.write(os.path.join(self.env.codex_sessions, '2026', '12', '18', f'rollout-2026-12-18T01-02-03-{tid}.jsonl'), [
            {'type': 'session_meta', 'payload': {'id': tid, 'base_instructions': 'never'}},
            {'type': 'response_item', 'payload': {'type': 'message', 'role': 'developer', 'content': [{'type': 'input_text', 'text': 'never'}]}},
            {'type': 'response_item', 'payload': {'type': 'message', 'role': 'user', 'content': [{'type': 'input_text', 'text': '<environment_context>x</environment_context>'}]}},
            {'type': 'response_item', 'payload': {'type': 'message', 'role': 'user', 'content': [{'type': 'input_text', 'text': 'hello'}]}},
            {'type': 'response_item', 'payload': {'type': 'reasoning', 'summary': [{'text': 'never'}]}},
            {'type': 'response_item', 'payload': {'type': 'function_call', 'name': 'shell', 'arguments': '{"command":["ls"]}'}},
            {'type': 'response_item', 'payload': {'type': 'function_call_output', 'output': 'q' * 1000}},
            {'type': 'response_item', 'payload': {'type': 'message', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': 'ok'}]}},
        ])
        msgs = C.read_codex_messages(tid, self.cfg())
        self.assertEqual([m['role'] for m in msgs], ['user', 'tool', 'tool_result', 'assistant'])
        self.assertEqual(msgs[1]['text'], 'shell · ls')
        self.assertLessEqual(len(msgs[2]['text']), 400)
        self.assertNotIn('never', json.dumps(msgs))

    def test_missing_file_is_empty(self):
        self.assertEqual(C.read_claude_messages('nope', self.cfg()), [])
        self.assertEqual(C.read_codex_messages('nope', self.cfg()), [])


if __name__ == '__main__':
    unittest.main()
