"""Large JSON answers are gzip-compressed when the client accepts it (2026-12-20)."""
import gzip
import io
import json
import unittest

from agent_hub.server import base


class GzipTest(unittest.TestCase):
    def _run(self, accept, obj):
        h = object.__new__(_Fake)
        h.headers = {'Accept-Encoding': accept} if accept else {}
        h.wfile = io.BytesIO()
        h.sent = []
        h.send_json(obj)
        return h

    def test_large_body_is_gzipped_when_accepted(self):
        obj = {'x': 'a' * 50000}
        h = self._run('gzip, deflate', obj)
        self.assertIn(('Content-Encoding', 'gzip'), h.sent)
        self.assertEqual(json.loads(gzip.decompress(h.wfile.getvalue())), obj)

    def test_small_or_not_accepted_stays_plain(self):
        self.assertNotIn(('Content-Encoding', 'gzip'), self._run('gzip', {'x': 1}).sent)
        h = self._run('', {'x': 'a' * 50000})
        self.assertNotIn(('Content-Encoding', 'gzip'), h.sent)
        self.assertEqual(json.loads(h.wfile.getvalue()), {'x': 'a' * 50000})


class _Fake:
    send_json = base.__dict__[next(k for k, v in base.__dict__.items() if isinstance(v, type) and hasattr(v, 'send_json'))].send_json
    _body = lambda self, b: self.wfile.write(b)  # noqa: E731

    def send_response(self, code):
        self.sent.append(('status', code))

    def send_header(self, k, v):
        self.sent.append((k, v))

    def end_headers(self):
        pass


if __name__ == '__main__':
    unittest.main()
