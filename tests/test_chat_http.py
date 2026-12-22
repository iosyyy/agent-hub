"""Track K over HTTP: /api/v2/chats routes, the SSE stream (events, keep-alive, late subscriber, client disconnect)."""
import http.client
import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_chat'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import chatfix as X  # noqa: E402
from agent_hub import chat as C  # noqa: E402
from agent_hub import config  # noqa: E402
from agent_hub.server import plugins as P  # noqa: E402
from tests.test_legacy_fixture import free_ports  # noqa: E402


class ChatHttp(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name, chat={'keepalive_s': 0.2})
        self.old = {k: os.environ.get(k) for k in ('AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')}
        self.app, content = free_ports(2)
        os.environ.update({'AGENT_HUB_PORT': str(self.app), 'AGENT_HUB_CONTENT_PORT': str(content)})
        config.reset()
        P.reset()
        from agent_hub.server.run import make_servers
        self.a, self.c = make_servers()
        threading.Thread(target=self.a.serve_forever, daemon=True).start()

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

    def req(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=10)
        h = {'Host': f'127.0.0.1:{self.app}', 'X-Agent-Hub': '1', 'Content-Type': 'application/json'}
        h.update(headers or {})
        c.request(method, path, body=json.dumps(body or {}).encode() if method != 'GET' else None, headers=h)
        r = c.getresponse()
        data = r.read()
        try:
            return r.status, json.loads(data)
        except ValueError:
            return r.status, data

    def sse(self, cid, last_id=None, query=''):
        s = socket.create_connection(('127.0.0.1', self.app), timeout=10)
        extra = f'Last-Event-ID: {last_id}\r\n' if last_id is not None else ''
        s.sendall(f'GET /api/v2/chats/{cid}/stream{query} HTTP/1.1\r\nHost: 127.0.0.1:{self.app}\r\n{extra}\r\n'.encode())
        return s

    def read_until(self, s, *markers, timeout=10):
        """Reads the stream until every marker has been seen, in that order, and returns all of it.

        One recv can carry several events (a turn's result and the idle state that follows it are written
        back to back), so a caller that waits for two things must ask for both in one call: a second call
        would start from an empty buffer and wait for bytes that were already consumed."""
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
            pos = 0
            for m in markers:
                pos = buf.find(m, pos)
                if pos < 0:
                    break
                pos += len(m)
            else:
                return buf.decode()
        raise AssertionError(f'{markers!r} not seen in order in {buf!r}')

    def events(self, text):
        out = []
        for block in text.split('\n\n'):
            ev = {}
            for line in block.split('\n'):
                if line.startswith('event: '):
                    ev['event'] = line[7:]
                elif line.startswith('data: '):
                    ev['data'] = json.loads(line[6:])
                elif line.startswith('id: '):
                    ev['id'] = int(line[4:])
            if 'event' in ev:
                out.append(ev)
        return out

    def test_routes_and_stream(self):
        st, b = self.req('POST', '/api/v2/chats', {'executor': 'claude', 'dir': self.env.work, 'issue_id': 'i_chat_1'})
        self.assertEqual(st, 200, b)
        self.assertTrue(b['ok'])
        cid = b['chat']['id']
        s = self.sse(cid)
        try:
            head = self.read_until(s, b'event: state')
            self.assertIn('HTTP/1.0 200', head.split('\r\n')[0].replace('HTTP/1.1', 'HTTP/1.0'))
            self.assertIn('text/event-stream', head)
            st, b = self.req('POST', f'/api/v2/chats/{cid}/messages', {'text': 'hello'})
            self.assertEqual(st, 200, b)
            text = self.read_until(s, b'event: result', b'"idle"')
        finally:
            s.close()
        evs = self.events(text)
        self.assertEqual(''.join(e['data']['text'] for e in evs if e['event'] == 'delta'), 'got it: hello')
        res = next(e for e in evs if e['event'] == 'result')
        self.assertAlmostEqual(res['data']['cost_usd'], 0.01)
        st, b = self.req('GET', '/api/v2/chats')
        self.assertEqual([c['id'] for c in b['chats']], [cid])
        st, b = self.req('GET', f'/api/v2/chats/{cid}')
        self.assertEqual(st, 200)
        self.assertEqual([m['role'] for m in b['messages']], ['user', 'assistant'])
        self.assertEqual(b['messages'][1]['text'], 'got it: hello')
        self.assertAlmostEqual(b['chat']['cost_usd'], 0.01)
        st, b = self.req('POST', f'/api/v2/chats/{cid}/interrupt')
        self.assertEqual(st, 200)
        st, b = self.req('POST', f'/api/v2/chats/{cid}/close')
        self.assertEqual((st, b['chat']['state']), (200, 'closed'))

    def test_errors(self):
        st, b = self.req('POST', '/api/v2/chats', {'executor': 'claude'})
        self.assertEqual(st, 400)
        self.assertFalse(b['ok'])
        self.assertTrue(b['error'])
        st, b = self.req('GET', '/api/v2/chats/c_nope')
        self.assertEqual(st, 404)
        st, b = self.req('POST', '/api/v2/chats/c_nope/messages', {'text': 'x'})
        self.assertEqual(st, 404)
        st, b = self.req('POST', '/api/v2/chats', {'executor': 'claude', 'dir': self.env.work})
        st, b = self.req('POST', f"/api/v2/chats/{b['chat']['id']}/messages", {'text': '  '})
        self.assertEqual(st, 400)
        st, b = self.req('GET', '/api/v2/chats/c_nope/stream')
        self.assertEqual(st, 404)
        st, _ = self.req('POST', '/api/v2/chats', {'executor': 'claude', 'dir': self.env.work}, headers={'X-Agent-Hub': ''})
        self.assertEqual(st, 403)

    def test_keepalive_and_late_subscriber(self):
        st, b = self.req('POST', '/api/v2/chats', {'executor': 'claude', 'dir': self.env.work})
        cid = b['chat']['id']
        s = self.sse(cid)
        self.read_until(s, b'event: state', b'"idle"')      # the whole opening state event, not half of it
        self.req('POST', f'/api/v2/chats/{cid}/messages', {'text': 'early'})
        self.read_until(s, b'event: result', b'"idle"')
        s.close()
        s = self.sse(cid)                       # a late subscriber gets the buffered turn
        try:
            text = self.read_until(s, b'event: result', b': keep-alive')
        finally:
            s.close()
        evs = self.events(text)
        self.assertEqual(''.join(e['data']['text'] for e in evs if e['event'] == 'delta'), 'got it: early')
        last = max(e['id'] for e in evs if 'id' in e)
        s = self.sse(cid, last_id=last)          # with Last-Event-ID nothing is repeated
        try:
            text = self.read_until(s, b': keep-alive')
        finally:
            s.close()
        self.assertNotIn('event: delta', text)
        s = self.sse(cid, query='?replay=0')     # the client already read the history: only live events
        try:
            text = self.read_until(s, b': keep-alive')
        finally:
            s.close()
        self.assertIn('event: state', text)
        self.assertNotIn('event: delta', text)
        self.assertNotIn('event: result', text)

    def test_client_disconnect_does_not_crash(self):
        st, b = self.req('POST', '/api/v2/chats', {'executor': 'claude', 'dir': self.env.work})
        cid = b['chat']['id']
        socks = [self.sse(cid) for _ in range(3)]
        for s in socks:
            self.read_until(s, b'event: state')
        X.wait_for(lambda: C.manager().subscriber_count(cid) == 3)
        for s in socks:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b'\x01\x00\x00\x00\x00\x00\x00\x00')
            s.close()
        self.req('POST', f'/api/v2/chats/{cid}/messages', {'text': 'nobody listening'})
        X.wait_for(lambda: C.manager().subscriber_count(cid) == 0, timeout=10)
        st, b = self.req('GET', '/api/version')
        self.assertEqual(st, 200)
        X.wait_for(lambda: C.manager().get(cid)['chat']['state'] == 'idle')


if __name__ == '__main__':
    unittest.main()
