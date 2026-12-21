"""The built Next.js front end is served at / (with <path>.html fallback and data-skin); classic at /classic/."""
import http.client
import json
import os
import tempfile
import threading
import unittest

from agent_hub import config
from tests.test_legacy_fixture import free_ports


def _w(p, text):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w', encoding='utf-8') as f:
        f.write(text)


class WebRoot(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = os.path.join(cls.tmp.name, 'out')
        _w(os.path.join(cls.root, 'index.html'), '<!DOCTYPE html><html lang="zh"><head><title>t</title></head><body>board</body></html>')
        _w(os.path.join(cls.root, 'list.html'), '<!DOCTYPE html><html lang="zh" data-skin="board-v2"><body>list</body></html>')
        _w(os.path.join(cls.root, '404.html'), '<!DOCTYPE html><html><body>nf</body></html>')
        _w(os.path.join(cls.root, '_next', 'static', 'a.js'), 'console.log(1)')
        data = os.path.join(cls.tmp.name, 'data')
        _w(os.path.join(data, 'config.json'), json.dumps({'ui': {'skin': 'material3'}}))
        cls.app, cls.content = free_ports(2)
        cls.old = {k: os.environ.get(k) for k in ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT',
                                                   'AGENT_HUB_WEB_ROOT')}
        os.environ.update({'AGENT_HUB_DATA': data, 'AGENT_HUB_PORT': str(cls.app),
                           'AGENT_HUB_CONTENT_PORT': str(cls.content), 'AGENT_HUB_WEB_ROOT': cls.root})
        config.reset()
        from agent_hub.server.run import make_servers
        cls.a, cls.c = make_servers()
        threading.Thread(target=cls.a.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.a.shutdown()
        cls.a.server_close()
        cls.c.server_close()
        for k, v in cls.old.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        config.reset()
        cls.tmp.cleanup()

    def get(self, path):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=10)
        c.request('GET', path, headers={'Host': f'127.0.0.1:{self.app}'})
        r = c.getresponse()
        return r.status, r.getheader('Location'), r.read()

    def test_pages_assets_and_skin(self):
        st, _, b = self.get('/')
        self.assertEqual(st, 200)
        self.assertIn(b'<html data-lang="zh" data-skin="material3" lang="zh-CN">', b)   # ui.lang = zh in these tests
        from agent_hub import approvals
        if b'<head' in b:
            self.assertIn(b'name="agent-hub-token" content="' + approvals.decision_token().encode(), b)
        b = self.get('/list')[2]
        self.assertIn(b'data-skin="material3"', b)            # an existing attribute is replaced
        self.assertNotIn(b'board-v2', b)
        self.assertEqual(self.get('/_next/static/a.js')[0], 200)
        st, _, b = self.get('/nope')
        self.assertEqual((st, b'nf' in b), (404, True))
        self.assertEqual(self.get('/_next/../../data/config.json')[0], 403)

    def req(self, path, headers=None, method='GET'):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=10)
        h = {'Host': f'127.0.0.1:{self.app}'}
        h.update(headers or {})
        c.request(method, path, headers=h)
        r = c.getresponse()
        return r.status, dict(r.getheaders()), r.read()

    def test_board_etag_and_head(self):
        st, h, _ = self.req('/api/v2/board')
        self.assertEqual(st, 200)
        tag = h.get('ETag')
        self.assertTrue(tag)
        st, _, body = self.req('/api/v2/board', {'If-None-Match': tag})
        self.assertEqual((st, body), (304, b''))
        st, _, body = self.req('/_next/static/a.js', method='HEAD')
        self.assertEqual((st, body), (200, b''))

    def test_board_etag_ignores_now(self):
        """A rebuilt board with only a new `now` is still not modified (the 195 KB poll became a 304)."""
        from unittest import mock

        from agent_hub.server import writes as W
        boards = iter([{'now': 1.0, 'issues': [{'id': 'i'}]}, {'now': 9.0, 'issues': [{'id': 'i'}]},
                       {'now': 9.5, 'issues': [{'id': 'j'}]}])
        with mock.patch.object(W, 'get_board', side_effect=lambda *a, **k: next(boards)):
            st, h, _ = self.req('/api/v2/board')
            tag = h.get('ETag')
            st, h2, body = self.req('/api/v2/board', {'If-None-Match': tag})
            self.assertEqual((st, body, h2.get('ETag')), (304, b'', tag))
            st, h3, body = self.req('/api/v2/board', {'If-None-Match': tag})   # content changed
            self.assertEqual(st, 200)
            self.assertNotEqual(h3.get('ETag'), tag)

    def test_dev_origin_only_when_set_and_loopback(self):
        hdr = {'X-Agent-Hub': '1', 'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:3000'}
        def post():
            c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=10)
            c.request('POST', '/api/v2/projects', body=b'{"title":"dev"}', headers={'Host': f'127.0.0.1:{self.app}', **hdr})
            return c.getresponse().status
        self.assertEqual(post(), 403)
        os.environ['AGENT_HUB_DEV_ORIGINS'] = 'http://127.0.0.1:3000,http://evil.example:80'
        try:
            self.assertEqual(post(), 200)
            hdr['Origin'] = 'http://evil.example:80'
            self.assertEqual(post(), 403)
        finally:
            os.environ.pop('AGENT_HUB_DEV_ORIGINS', None)

    def test_classic_page_stays_reachable(self):
        st, loc, _ = self.get('/classic')
        self.assertEqual((st, loc), (302, '/classic/'))
        st, _, b = self.get('/classic/')
        self.assertEqual(st, 200)
        self.assertIn(b'Agent Hub', b)
        self.assertEqual(self.get('/classic/css/app.css')[0], 200)
        self.assertEqual(self.get('/classic/dev/mock-api.py')[0], 404)

    def head(self, path):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=10)
        c.request('GET', path, headers={'Host': f'127.0.0.1:{self.app}'})
        r = c.getresponse()
        r.read()
        return r.getheader('Cache-Control'), len([h for h in r.getheaders() if h[0].lower() == 'cache-control'])

    def test_hashed_assets_are_cached_pages_and_api_are_not(self):
        self.assertEqual(self.head('/_next/static/a.js'), ('public, max-age=31536000, immutable', 1))
        self.assertEqual(self.head('/'), ('no-store', 1))
        self.assertEqual(self.head('/list'), ('no-store', 1))
        self.assertEqual(self.head('/api/version'), ('no-store', 1))
        self.assertEqual(self.head('/nope'), ('no-store', 1))


if __name__ == '__main__':
    unittest.main()
