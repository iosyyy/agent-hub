"""agent_hub.docs: adding files and content, the size / type / path rules, Markdown -> HTML, text for search, and the
content port's /d/ pages (CSP, sibling paths refused)."""
import http.client
import os
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import config, docs as D  # noqa: E402
from agent_hub.store import Store  # noqa: E402

from .test_legacy_fixture import free_ports  # noqa: E402


class Add(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = os.path.join(self.tmp.name, 'data')
        self.cfg = {'data_dir': self.data, 'ports': {'content': 18801}}
        self.store = Store(os.path.join(self.data, 'hub.db'))
        self.src = os.path.join(self.tmp.name, 'src')
        os.makedirs(os.path.join(self.src, 'assets'))

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def write(self, rel, text='x', mode='w'):
        p = os.path.join(self.src, rel)
        with open(p, mode, **({} if 'b' in mode else {'encoding': 'utf-8'})) as f:
            f.write(text)
        return p

    def read(self, d, name):
        with open(os.path.join(self.data, 'docs', d['id'], name), encoding='utf-8') as f:
            return f.read()

    def files(self, d):
        return sorted(os.listdir(os.path.join(self.data, 'docs', d['id'])))

    def test_html_file_alone_and_with_its_dir(self):
        f = self.write('page.html', '<link href="assets/a.css">页面')
        self.write('assets/a.css', 'body{}')
        d = D.add_file(self.store, self.cfg, f, '设计', 'design')
        self.assertEqual((d['path'], d['format'], self.files(d)), ('index.html', 'html', ['index.html']))
        self.assertTrue(D.ID_RX.match(d['id']))
        self.assertEqual(d['url'], f"http://127.0.0.1:18801/d/{d['id']}/")
        d2 = D.add_file(self.store, self.cfg, f, '设计含素材', 'design', with_dir=True)
        self.assertEqual(d2['path'], 'page.html')
        self.assertEqual(self.files(d2), ['assets', 'page.html'])
        self.assertEqual(self.store.doc(d2['id'])['path'], 'page.html')

    def test_markdown_text_and_image(self):
        d = D.add_file(self.store, self.cfg, self.write('spec.md', '# 标题\n\n正文 **重点**'), '说明', 'spec')
        html = self.read(d, 'index.html')
        self.assertIn('<strong>重点</strong>', html)
        self.assertIn('prefers-color-scheme: dark', html)
        self.assertEqual(self.files(d), ['index.html', 'source.md'])
        t = D.add_file(self.store, self.cfg, self.write('log.txt', 'a <b> c'), '日志', 'report')
        html = self.read(t, 'index.html')
        self.assertIn('a &lt;b&gt; c', html)
        img = D.add_file(self.store, self.cfg, self.write('shot.png', b'\x89PNG', 'wb'), '截图', 'design')
        self.assertEqual((img['format'], img['path']), ('image', '__doc.html'))
        self.assertEqual(self.files(img), ['__doc.html', 'shot.png'])

    def test_refusals(self):
        big = self.write('big.html', 'a' * (D.MAX_FILE + 1))
        cases = [('relative.md', '绝对路径'), (os.path.join(self.src, 'missing.md'), '找不到'),
                 (self.src, '找不到'), (self.write('x.pdf'), '只支持'), (big, '太大')]
        link = os.path.join(self.src, 'link.html')
        os.symlink(self.write('real.html'), link)
        cases.append((link, '找不到'))
        for path, msg in cases:
            with self.assertRaises(D.DocError) as e:
                D.add_file(self.store, self.cfg, path, 't', 'note')
            self.assertIn(msg, str(e.exception), path)
        with self.assertRaises(D.DocError):
            D.add_file(self.store, self.cfg, self.write('ok.md'), 't', 'poster')
        with self.assertRaises(D.DocError):
            D.add_file(self.store, self.cfg, self.write('ok2.md'), ' ', 'note')
        with self.assertRaises(D.DocError):
            D.add_content(self.store, self.cfg, '', 't', 'note')
        with self.assertRaises(D.DocError):
            D.add_content(self.store, self.cfg, 'x', 't', 'note', 'pdf')
        self.assertEqual(self.store.docs(), [])
        root = os.path.join(self.data, 'docs')
        self.assertEqual([n for n in (os.listdir(root) if os.path.isdir(root) else []) if n.startswith('.tmp')], [])

    def test_with_dir_refuses_a_huge_dir_and_skips_links_and_dot_dirs(self):
        f = self.write('page.html', 'p')
        os.makedirs(os.path.join(self.src, '.git'))
        self.write('.git/config', 'secret')
        os.symlink('/etc', os.path.join(self.src, 'etc-link'))
        d = D.add_file(self.store, self.cfg, f, '设计', 'design', with_dir=True)
        self.assertEqual(self.files(d), ['assets', 'page.html'] if os.listdir(os.path.join(self.src, 'assets'))
                         else ['page.html'])
        old = D.MAX_DIR_FILES
        D.MAX_DIR_FILES = 2
        try:
            for n in range(3):
                self.write(f'assets/{n}.css')
            with self.assertRaises(D.DocError) as e:
                D.add_file(self.store, self.cfg, f, '设计', 'design', with_dir=True)
            self.assertIn('目录太大', str(e.exception))
        finally:
            D.MAX_DIR_FILES = old

    def test_content_and_format_guess(self):
        a = D.add_content(self.store, self.cfg, '<h1>直接 HTML</h1>', '页', 'note')
        b = D.add_content(self.store, self.cfg, '- 一\n- 二', '列表', 'note')
        self.assertEqual((a['format'], b['format']), ('html', 'md'))
        self.assertEqual(D.doc_text(self.store.doc(b['id']), self.cfg), '列表 一 二')
        self.assertEqual(D.doc_text(self.store.doc(a['id']), self.cfg), '直接 HTML')

    def test_strip_tags_drops_scripts_and_styles(self):
        self.assertEqual(D.strip_tags('<style>a{}</style><p>可见 &amp; 文本</p><script>x()</script>'), '可见 & 文本')


class Markdown(unittest.TestCase):
    def test_subset(self):
        h = D.md_to_html('# 一级\n### 三级\n\n段落 *斜* **粗** ~~删~~ `a<b>`\n\n'
                         '- a\n  - a1\n- b\n\n1. x\n2. y\n\n'
                         '| 左 | 右 |\n|:--|--:|\n| 1 | 2 |\n\n```js\nif (a < b) {}\n```\n\n> 引用\n\n---\n')
        for frag in ('<h1>一级</h1>', '<h3>三级</h3>', '<em>斜</em>', '<strong>粗</strong>', '<del>删</del>',
                     '<code>a&lt;b&gt;</code>', '<ul><li>a<ul><li>a1</li></ul></li><li>b</li></ul>',
                     '<ol><li>x</li><li>y</li></ol>', '<th style="text-align:left">左</th>',
                     '<td style="text-align:right">2</td>', '<pre><code class="language-js">if (a &lt; b) {}</code></pre>',
                     '<blockquote><p>引用</p></blockquote>', '<hr>'):
            self.assertIn(frag, h)

    def test_everything_else_is_escaped(self):
        h = D.md_to_html('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>')
        self.assertNotIn('<script', h)
        self.assertNotIn('<img', h)
        self.assertIn('&lt;script&gt;', h)

    def test_links(self):
        h = D.md_to_html('[好](https://example.com/?a=1&b=2) [坏](javascript:alert(1)) [相对](./x.html) <https://a.b/c>')
        self.assertIn('<a href="https://example.com/?a=1&amp;b=2" target="_blank" rel="noopener">好</a>', h)
        self.assertNotIn('javascript:', h)
        self.assertIn('href="./x.html"', h)
        self.assertIn('href="https://a.b/c"', h)
        self.assertNotIn('href="data:', D.md_to_html('[x](data:text/html,hi)'))

    def test_page_wrapper_escapes_title(self):
        p = D.page('<标题>', '<p>x</p>')
        self.assertIn('<title>&lt;标题&gt;</title>', p)
        self.assertIn('system-ui', p.replace('-apple-system', 'system-ui'))


class ContentPort(unittest.TestCase):
    """/d/ on a content-port server in this process."""

    @classmethod
    def setUpClass(cls):
        cls.saved = {k: os.environ.get(k) for k in ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')}
        cls.tmp = tempfile.TemporaryDirectory()
        cls.data = os.path.join(cls.tmp.name, 'data')
        os.makedirs(cls.data)
        app, cls.port = free_ports(2)
        os.environ.update(AGENT_HUB_DATA=cls.data, AGENT_HUB_PORT=str(app), AGENT_HUB_CONTENT_PORT=str(cls.port))
        config.reset()
        st = Store(os.path.join(cls.data, 'hub.db'))
        cls.a = D.add_content(st, None, '<p>甲</p>', '甲', 'note')
        cls.b = D.add_content(st, None, '<p>乙的秘密</p>', '乙', 'note')
        st.close()
        # a directory next to docs/<id> that shares its prefix must not be reachable
        os.makedirs(os.path.join(cls.data, 'docs', cls.a['id'] + '-x'))
        with open(os.path.join(cls.data, 'docs', cls.a['id'] + '-x', 'secret.txt'), 'w') as f:
            f.write('sibling secret')
        from agent_hub.server import content
        from agent_hub.server.run import Server
        cls.srv = Server(('127.0.0.1', cls.port), content.handler(cls.port))
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        for k, v in cls.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        config.reset()
        cls.tmp.cleanup()

    def get(self, path, host=None):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        c.request('GET', path, headers={'Host': host or f'127.0.0.1:{self.port}'})
        r = c.getresponse()
        body = r.read()
        h = {k.lower(): v for k, v in r.getheaders()}
        c.close()
        return r.status, h, body

    def test_serves_with_csp(self):
        st, h, body = self.get(f"/d/{self.a['id']}/")
        self.assertEqual(st, 200)
        self.assertIn('甲'.encode(), body)
        self.assertEqual(h['content-security-policy'], D.CSP)
        st, h, _ = self.get(f"/d/{self.a['id']}/index.html")
        self.assertEqual((st, h['content-security-policy']), (200, D.CSP))

    def test_traversal_and_siblings_are_refused(self):
        a, b = self.a['id'], self.b['id']
        for path in (f'/d/{a}/../{b}/index.html', f'/d/{a}/..%2F{b}%2Findex.html', f'/d/{a}/%2E%2E/{a}-x/secret.txt',
                     f'/d/{a}/../{a}-x/secret.txt', f'/d/{a}/../../hub.db', f'/d/{a}/%2Fetc%2Fpasswd'):
            st, _, body = self.get(path)
            self.assertEqual(st, 403, path)
            self.assertNotIn(b'secret', body)
        for path in ('/d/../hub.db', '/d/x/', f'/d/{a}-x/secret.txt', '/d/d_0000ffff/'):
            self.assertEqual(self.get(path)[0], 404, path)
        self.assertEqual(self.get(f'/d/{a}/', host='evil.example')[0], 403)


if __name__ == '__main__':
    unittest.main()
