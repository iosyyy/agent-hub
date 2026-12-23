"""Live conversations (agent_hub.conversation, routes_conversation): a dispatched run's stream and transcripts of
sessions started elsewhere become chat events, tailed live over SSE; CLI / Codex sessions continue in place."""
import http.client
import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_chat'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import chatfix as X  # noqa: E402
from agent_hub import chat as C  # noqa: E402
from agent_hub import config  # noqa: E402
from agent_hub import conversation as V  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import runs as R  # noqa: E402
from agent_hub.server import plugins as P  # noqa: E402
from tests.test_legacy_fixture import free_ports  # noqa: E402

RUN_LINES = [
    {'type': 'hub', 'subtype': 'turn', 'turn': 1, 'ts': 100.0, 'text': 'Dispatch · Opus · budget unlimited · permissions auto'},
    {'type': 'system', 'subtype': 'init', 'session_id': 's1', 'model': 'm'},
    {'type': 'assistant', 'message': {'content': [{'type': 'text', 'text': 'look at the code first'},
                                                  {'type': 'tool_use', 'id': 't1', 'name': 'Bash',
                                                   'input': {'command': 'rg -n board'}}]}},
    {'type': 'assistant', 'parent_tool_use_id': 't0', 'message': {'content': [{'type': 'text', 'text': 'sub'}]}},
    {'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': 't1', 'content': 'board.py:1'}]}},
    {'type': 'result', 'total_cost_usd': 0.42, 'duration_ms': 2500, 'is_error': False, 'subtype': 'success'},
    {'type': 'hub', 'subtype': 'turn', 'turn': 2, 'ts': 200.0, 'text': 'Turn 2 · you said: change it once more', 'message': 'change it once more'},
]


def write_lines(path, lines, mode='a'):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, mode, encoding='utf-8') as fh:
        for j in lines:
            fh.write(json.dumps(j, ensure_ascii=False) + '\n')


class Convert(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def test_run_stream_becomes_chat_events(self):
        p = os.path.join(self.tmp.name, 'stream.jsonl')
        write_lines(p, RUN_LINES)
        t = V.Tail(p, 'run')
        evs = t.read()
        self.assertEqual([e['event'] for e in evs], ['note', 'delta', 'tool', 'tool_result', 'result', 'user'])
        self.assertEqual(evs[1]['data'], {'text': 'look at the code first', 'new': True})
        self.assertEqual(evs[2]['data']['input_summary'], 'rg -n board')
        self.assertEqual(evs[3]['data']['summary'], 'board.py:1')
        self.assertEqual(evs[4]['data']['cost_usd'], 0.42)
        self.assertEqual(evs[4]['data']['duration'], 2.5)
        self.assertEqual(evs[5]['data'], {'text': 'change it once more'})
        self.assertEqual(t.conv.turn_at, 200.0)
        ids = [e['id'] for e in evs]
        self.assertEqual(ids, sorted(set(ids)))                     # unique and increasing
        self.assertEqual(t.read(), [])                              # nothing new
        write_lines(p, [{'type': 'assistant', 'message': {'content': [{'type': 'text', 'text': 'ok'}]}}])
        with open(p, 'a') as fh:
            fh.write('{"type": "assistant", "mess')                 # a line still being written: not read yet
        self.assertEqual([e['data']['text'] for e in t.read()], ['ok'])
        # a reconnect resumes after the last event it saw
        again = V.Tail(p, 'run', last_id=evs[3]['id'])
        self.assertEqual([e['event'] for e in again.read()], ['result', 'user', 'delta'])

    def test_codex_exec_stream(self):
        p = os.path.join(self.tmp.name, 'stream.jsonl')
        write_lines(p, [{'type': 'thread.started', 'thread_id': 'th'},
                        {'type': 'item.started', 'item': {'id': 'i1', 'type': 'command_execution', 'command': 'ls'}},
                        {'type': 'item.completed', 'item': {'id': 'i1', 'type': 'command_execution', 'command': 'ls',
                                                            'exit_code': 0, 'aggregated_output': 'a b'}},
                        {'type': 'item.completed', 'item': {'id': 'i2', 'type': 'agent_message', 'text': 'finished'}},
                        {'type': 'turn.completed', 'usage': {}}])
        evs = V.Tail(p, 'run').read()
        self.assertEqual([e['event'] for e in evs], ['tool', 'tool_result', 'delta', 'result'])

    def test_claude_and_codex_transcripts(self):
        p = os.path.join(self.tmp.name, 's.jsonl')
        write_lines(p, [{'type': 'user', 'message': {'content': 'hello'}, 'cwd': '/x'},
                        {'type': 'user', 'isMeta': True, 'message': {'content': 'meta'}},
                        {'type': 'user', 'message': {'content': '<command-name>/clear</command-name>'}},
                        {'type': 'assistant', 'message': {'content': [{'type': 'text', 'text': 'here'},
                                                                      {'type': 'tool_use', 'id': 'u', 'name': 'Read',
                                                                       'input': {'file_path': '/a.py'}}]}},
                        {'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': 'u',
                                                                  'content': [{'type': 'text', 'text': 'x'}]}]}}])
        evs = V.Tail(p, 'claude').read()
        self.assertEqual([(e['event'], e['data'].get('text') or e['data'].get('name') or e['data'].get('summary'))
                          for e in evs], [('user', 'hello'), ('delta', 'here'), ('tool', 'Read'), ('tool_result', 'x')])
        q = os.path.join(self.tmp.name, 'r.jsonl')
        write_lines(q, [{'type': 'response_item', 'payload': {'type': 'message', 'role': 'user',
                                                               'content': [{'type': 'input_text', 'text': 'edit'}]}},
                        {'type': 'response_item', 'payload': {'type': 'function_call', 'name': 'shell', 'call_id': 'c',
                                                               'arguments': '{"command": ["ls"]}'}},
                        {'type': 'response_item', 'payload': {'type': 'function_call_output', 'call_id': 'c',
                                                               'output': 'ok'}},
                        {'type': 'response_item', 'payload': {'type': 'message', 'role': 'assistant',
                                                               'content': [{'type': 'output_text', 'text': 'done'}]}}])
        self.assertEqual([e['event'] for e in V.Tail(q, 'codex').read()], ['user', 'tool', 'tool_result', 'delta'])

    def test_send_modes(self):
        self.assertEqual(V.send_mode({'source': 'hub-run'}), 'run')
        self.assertEqual(V.send_mode({'source': 'claude-cli', 'live': False}), 'resume')
        self.assertEqual(V.send_mode({'source': 'codex', 'live': False}), 'resume')
        self.assertEqual(V.send_mode({'source': 'claude-cli', 'live': True}), 'fork')
        self.assertEqual(V.send_mode({'source': 'desktop', 'live': False}), 'fork')


class InPlace(unittest.TestCase):
    """A CLI session that is not running continues in place: --resume <id>, no --fork-session, the same file."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name)
        self.m = C.manager()

    def tearDown(self):
        self.env.close()
        self.tmp.cleanup()

    def transcript(self):
        sid = str(uuid.uuid4())
        p = os.path.join(self.env.projects, C._encode_cwd(self.env.work), sid + '.jsonl')
        write_lines(p, [{'type': 'user', 'cwd': self.env.work, 'sessionId': sid, 'message': {'content': 'start'}},
                        {'type': 'assistant', 'cwd': self.env.work, 'message': {'content': [{'type': 'text',
                                                                                             'text': 'sure'}]}}])
        return sid, p

    def test_resume_in_place_writes_the_same_session(self):
        sid, path = self.transcript()
        chat = self.m.create(executor='claude', resume_session=sid, fork=False)
        self.assertEqual(chat['session_id'], sid)
        self.assertIsNone(chat['forked_from'])
        sub = self.m.subscribe(chat['id'], replay=False)
        try:
            self.m.message(chat['id'], 'go on')
            X.drain(sub, lambda ev: ev['event'] == 'result')
        finally:
            sub.close()
        a = [c for c in self.env.calls() if c['argv'][:1] != ['exec']][-1]['argv']
        self.assertEqual(a[a.index('--resume') + 1], sid)
        self.assertNotIn('--fork-session', a)
        msgs = self.m.get(chat['id'])['messages']
        self.assertEqual([m['text'] for m in msgs if m['role'] == 'user'], ['start', 'go on'])    # one conversation
        # asking again opens the same hub chat, not a second writer
        self.assertEqual(self.m.create(executor='claude', resume_session=sid, fork=False)['id'], chat['id'])

    def test_desktop_and_run_sessions_are_never_written_in_place(self):
        with self.assertRaises(C.ChatError) as cm:
            self.m.create(executor='claude', resume_session='local_abc', fork=False)
        self.assertIn('Desktop', cm.exception.msg)
        sid, _ = self.transcript()
        st = D._store(self.env.config)
        R.insert(st, {'id': 'r_x', 'issue_id': 'i_chat_1', 'state': 'done', 'session_id': sid})
        with self.assertRaises(C.ChatError) as cm:
            self.m.create(executor='claude', resume_session=sid, fork=False)
        self.assertEqual(cm.exception.status, 409)
        # a fork is still fine
        self.assertEqual(self.m.create(executor='claude', resume_session=sid, fork=True)['forked_from'], sid)


class Http(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name, chat={'keepalive_s': 0.3})
        self.old = {k: os.environ.get(k) for k in ('AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')}
        self.app, content = free_ports(2)
        os.environ.update({'AGENT_HUB_PORT': str(self.app), 'AGENT_HUB_CONTENT_PORT': str(content)})
        config.reset()
        P.reset()
        from agent_hub.server.run import make_servers
        self.a, self.c = make_servers()
        threading.Thread(target=self.a.serve_forever, daemon=True).start()
        self.rd = os.path.join(self.env.data, 'runs', 'r_live')
        R.insert(D._store(self.env.config), {'id': 'r_live', 'issue_id': 'i_chat_1', 'title': 'Chat task', 'state': 'running',
                                             'runner': 'claude-print', 'executor': 'claude', 'session_id': 's1',
                                             'run_dir': self.rd, 'cost_usd': 0.1, 'budget_usd': None,
                                             'started_at': time.time()})
        write_lines(os.path.join(self.rd, 'stream.jsonl'), RUN_LINES[:3])

    def tearDown(self):
        self.a.shutdown()
        self.a.server_close()
        self.c.server_close()
        P.reset()
        self.env.close()
        for k, v in self.old.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        config.reset()
        self.tmp.cleanup()

    def get(self, path):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=10)
        c.request('GET', path, headers={'Host': f'127.0.0.1:{self.app}'})
        r = c.getresponse()
        return r.status, json.loads(r.read())

    def read_until(self, s, marker, timeout=10):
        buf = b''
        end = time.time() + timeout
        s.settimeout(0.5)
        while time.time() < end:
            try:
                chunk = s.recv(65536)
            except socket.timeout:
                continue
            if not chunk:
                break
            buf += chunk
            if marker.encode() in buf:
                return buf.decode()
        raise AssertionError(f'{marker!r} not seen in {buf!r}')

    def test_run_conversation_streams_live_and_resumes(self):
        st, b = self.get('/api/v2/workspaces/w_hub-run_r_live/conversation')
        self.assertEqual(st, 200, b)
        cv = b['conversation']
        self.assertEqual((cv['source'], cv['kind'], cv['send'], cv['state'], cv['available']),
                         ('hub-run', 'run', 'run', 'running', True))
        self.assertEqual(cv['run']['pending'], 0)
        self.assertIsNone(cv['run']['budget_usd'])
        s = socket.create_connection(('127.0.0.1', self.app), timeout=10)
        s.sendall(f'GET /api/v2/workspaces/w_hub-run_r_live/conversation/stream HTTP/1.1\r\n'
                  f'Host: 127.0.0.1:{self.app}\r\n\r\n'.encode())
        try:
            text = self.read_until(s, 'event: tool')
            self.assertIn('text/event-stream', text)
            self.assertIn('event: state', text)
            self.assertIn('look at the code first', text)
            # the run writes more: it arrives without a reconnect
            write_lines(os.path.join(self.rd, 'stream.jsonl'), RUN_LINES[4:6])
            text = self.read_until(s, 'event: result')
            self.assertIn('board.py:1', text)
            R.update(D._store(self.env.config), 'r_live', state='done', cost_usd=0.52)
            text = self.read_until(s, '"idle"')
            self.assertIn('0.52', text)
            text = self.read_until(s, ': keep-alive')
        finally:
            s.close()
        st, b = self.get('/api/v2/workspaces/w_nope/conversation')
        self.assertEqual(st, 404)


class SentWhileWorking(unittest.TestCase):
    def test_a_message_sent_while_the_agent_worked_is_shown(self):
        from agent_hub.conversation import Converter

        def feed(**a):
            return Converter('claude').feed({'type': 'attachment', 'attachment': {'type': 'queued_command', 'commandMode': 'prompt', **a}})
        self.assertEqual(feed(prompt='And the logo'), [('user', {'text': 'And the logo'})])
        self.assertEqual(feed(prompt=[{'type': 'text', 'text': 'Here'}]), [('user', {'text': 'Here'})])
        for other in ({'prompt': 'x', 'isMeta': True}, {'prompt': 'x', 'commandMode': 'task-notification'}, {'prompt': '<task-notification>x</task-notification>'}):
            self.assertEqual(feed(**other), [])


if __name__ == '__main__':
    unittest.main()
