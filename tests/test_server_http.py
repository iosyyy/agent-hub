"""App port (board + API) and content port (progress pages): Host whitelist, path checks, endpoints."""
import json
import os
import unittest

from agent_hub import __version__

from .test_legacy_fixture import Env, free_ports, get, get_json


class Http(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.w = Env()
        cls.app, cls.content = free_ports(2)
        cls.home = cls.w.home('home')
        cls.w.serve(cls.home, ports=[cls.app, cls.content], AGENT_HUB_PORT=cls.app, AGENT_HUB_CONTENT_PORT=cls.content)

    @classmethod
    def tearDownClass(cls):
        cls.w.close()

    # -- Host whitelist
    def test_foreign_host_is_refused_on_both_ports(self):
        for port in (self.app, self.content):
            for host in ('evil.example', f'evil.example:{port}', f'127.0.0.1:{port + 1}', '', '127.0.0.1'):
                st, headers, _ = get(port, '/p/be-page/progress.jsonl', host=host)
                self.assertEqual(st, 403, (port, host))
                self.assertNotIn('access-control-allow-origin', headers)
        st, _, _ = get(self.app, '/api/state', host='evil.example')
        self.assertEqual(st, 403)

    def test_both_local_names_are_allowed(self):
        for host in (f'127.0.0.1:{self.app}', f'localhost:{self.app}', f'LOCALHOST:{self.app}'):
            st, headers, _ = get(self.app, '/api/version', host=host)
            self.assertEqual(st, 200, host)
            self.assertNotIn('access-control-allow-origin', headers)
        st, _, _ = get(self.content, '/p/be-page/progress.jsonl', host=f'localhost:{self.content}')
        self.assertEqual(st, 200)

    # -- path checks
    def test_sibling_dir_with_same_prefix_is_refused(self):
        # pages/be is registered; pages/be-secret shares the prefix. The old hub served it (startswith(root)).
        for port in (self.app, self.content):
            for path in ('/p/be-page/../be-secret/secret.txt', '/p/be-page/..%2Fbe-secret%2Fsecret.txt',
                         '/p/be-page/%2E%2E/be-secret/secret.txt', '/p/be-page/../../../etc/passwd',
                         '/p/be-page/%2Fetc%2Fpasswd'):
                st, _, body = get(port, path)
                self.assertEqual(st, 403, (port, path))
                self.assertNotIn(b'sibling secret', body)

    def test_symlink_out_of_the_dir_is_refused(self):
        link = os.path.join(self.w.root, 'pages', 'be', 'escape')
        os.symlink(os.path.join(self.w.root, 'pages', 'be-secret'), link)
        try:
            st, _, _ = get(self.content, '/p/be-page/escape/secret.txt')
            self.assertEqual(st, 403)
        finally:
            os.unlink(link)

    def test_vendor_traversal_is_refused(self):
        st, _, _ = get(self.app, '/vendor/danmaku.dom.min.js')
        self.assertEqual(st, 200)
        st, _, _ = get(self.app, '/vendor/../hub.py')
        self.assertEqual(st, 403)

    # -- content port
    def test_content_port_serves_progress_pages(self):
        st, headers, body = get(self.content, '/p/be-page/progress.jsonl')
        self.assertEqual(st, 200)
        self.assertEqual(headers['content-type'], 'text/plain; charset=utf-8')
        self.assertIn('Compile'.encode(), body)
        st, headers, _ = get(self.content, '/p/be-page')
        self.assertEqual((st, headers.get('location')), (302, '/p/be-page/'))
        st, _, body = get(self.content, '/p/be-page/__live')
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)['state'], 'down')
        st, headers, _ = get(self.content, '/p/be-page/config.json')
        self.assertEqual((st, headers['content-type']), (200, 'application/json; charset=utf-8'))
        self.assertEqual(get(self.content, '/p/nope/x')[0], 404)
        self.assertEqual(get(self.content, '/p/be-page/missing.html')[0], 404)
        self.assertEqual(get(self.content, '/d/anything/')[0], 404)

    def test_content_port_has_no_api(self):
        for path in ('/api/state', '/api/v2/board', '/api/version', '/', '/vendor/danmaku.dom.min.js'):
            self.assertEqual(get(self.content, path)[0], 404, path)

    def test_progress_pages_still_on_app_port(self):
        st, _, body = get(self.app, '/p/be-page/progress.jsonl')
        self.assertEqual(st, 200)
        self.assertIn('Compile'.encode(), body)

    # -- app endpoints
    def test_board_and_search_and_version(self):
        b = get_json(self.app, '/api/v2/board')
        for k in ('now', 'version', 'health', 'agents', 'projects', 'issues', 'prs', 'events', 'inbox_suggestions'):
            self.assertIn(k, b)
        self.assertEqual(get_json(self.app, '/api/v2/search?q=zzqqzz'), {'results': []})
        v = get_json(self.app, '/api/version')
        self.assertEqual((v['name'], v['version'], v['content_port']), ('agent-hub', __version__, self.content))

    def test_index_classic_and_legacy_pages(self):
        root = os.path.dirname(os.path.dirname(__file__))
        st, headers, _ = get(self.app, '/')            # the Next.js build when present, else the classic page
        self.assertEqual(st, 200)
        self.assertTrue(headers['content-type'].startswith('text/html'))
        for path, rel in (('/classic/', 'web/index.html'), ('/legacy', 'src/index.html')):
            st, headers, body = get(self.app, path)
            self.assertEqual(st, 200)
            with open(os.path.join(root, rel), 'rb') as f:
                self.assertEqual(body, f.read())
        self.assertEqual(get(self.app, '/classic/css/app.css')[0], 200)
        self.assertEqual(get(self.app, '/js/../../agent_hub/config.py')[0], 403)
        self.assertEqual(get(self.app, '/web/dev/mock-api.py')[0], 404)

    def test_state_and_registry(self):
        s = get_json(self.app, '/api/state')
        self.assertEqual(set(s), {'requirements', 'prs', 'now', 'prs_loading'})
        r = get_json(self.app, '/api/registry')
        self.assertIn('be-page', [x['id'] for x in r])

    def test_writes_and_unknown_paths(self):
        import http.client
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=5)
        c.request('POST', '/api/state', body=b'{}', headers={'Host': f'127.0.0.1:{self.app}'})
        self.assertEqual(c.getresponse().status, 405)
        c.close()
        self.assertEqual(get(self.app, '/nope')[0], 404)
        # HEAD must not fall back to serving files from the working directory (the old handler did)
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=5)
        c.request('HEAD', '/hub.py', headers={'Host': f'127.0.0.1:{self.app}'})
        self.assertEqual(c.getresponse().status, 404)
        c.close()


if __name__ == '__main__':
    unittest.main()
