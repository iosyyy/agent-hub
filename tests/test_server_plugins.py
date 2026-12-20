"""Route plug-ins: READ / WRITE / DELETE from agent_hub.server.plugins reach the app server."""
import http.client
import json
import os
import re
import tempfile
import threading
import unittest

from agent_hub import config
from agent_hub.server import plugins as P
from tests.test_legacy_fixture import free_ports


class Plugins(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.old = {k: os.environ.get(k) for k in ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')}
        cls.app, cls.content = free_ports(2)
        os.environ.update({'AGENT_HUB_DATA': cls.tmp.name, 'AGENT_HUB_PORT': str(cls.app),
                           'AGENT_HUB_CONTENT_PORT': str(cls.content)})
        config.reset()
        P._loaded = ([(re.compile(r'^/api/v2/ping/(\w+)$'), lambda m, q: {'pong': m.group(1), 'q': q.get('x')})],
                     [('DELETE', re.compile(r'^/api/v2/thing/(\w+)$'), lambda m, b: {'deleted': m.group(1), 'confirm': b.get('confirm')})],
                     [(re.compile(r'^/api/v2/sse$'), cls._sse)])
        from agent_hub.server.run import make_servers
        cls.a, cls.c = make_servers()
        threading.Thread(target=cls.a.serve_forever, daemon=True).start()

    @staticmethod
    def _sse(h, m, q):
        h.send_response(200)
        h.send_header('Content-Type', 'text/event-stream')
        h.end_headers()
        h.wfile.write(b'data: hi\n\n')

    @classmethod
    def tearDownClass(cls):
        cls.a.shutdown()
        cls.a.server_close()
        cls.c.server_close()
        P.reset()
        for k, v in cls.old.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        config.reset()
        cls.tmp.cleanup()

    def req(self, method, path, headers=None):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=10)
        h = {'Host': f'127.0.0.1:{self.app}', 'X-Agent-Hub': '1', 'Content-Type': 'application/json'}
        h.update(headers or {})
        c.request(method, path, body=b'{}' if method != 'GET' else None, headers=h)
        r = c.getresponse()
        return r.status, r.read()

    def test_read_write_stream(self):
        st, b = self.req('GET', '/api/v2/ping/abc?x=1')
        self.assertEqual((st, json.loads(b)), (200, {'pong': 'abc', 'q': ['1']}))
        st, b = self.req('DELETE', '/api/v2/thing/t1')
        self.assertEqual((st, json.loads(b)), (200, {'ok': True, 'deleted': 't1', 'confirm': None}))
        st, b = self.req('DELETE', '/api/v2/thing/t2?confirm=1')         # query fills missing body keys
        self.assertEqual(json.loads(b)['confirm'], '1')
        self.assertEqual(self.req('DELETE', '/api/v2/thing/t1', headers={'X-Agent-Hub': ''})[0], 403)
        st, b = self.req('GET', '/api/v2/sse')
        self.assertEqual((st, b), (200, b'data: hi\n\n'))


if __name__ == '__main__':
    unittest.main()
