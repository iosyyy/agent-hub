"""No second copy of a document: docs added by hand link to the original (hard link for spec /
design / PRD, symbolic link otherwise, symbolic when a hard link is impossible), the content port serves only the
links add_file made, deleting a doc keeps the original; found docs keep no text (store v8: contentless doc_fts,
doc_found.text NULL) and search still finds and quotes them by reading the file."""
import errno
import http.client
import os
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import config  # noqa: E402
from agent_hub import doc_scan as S  # noqa: E402
from agent_hub import docs as D  # noqa: E402
from agent_hub import search as SR  # noqa: E402
from agent_hub import store as ST  # noqa: E402
from agent_hub.store import Store  # noqa: E402

from .test_legacy_fixture import free_ports  # noqa: E402


def write(p, text, mode='w'):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, mode, **({} if 'b' in mode else {'encoding': 'utf-8'})) as f:
        f.write(text)
    return p


def read(p):
    with open(p, encoding='utf-8') as f:
        return f.read()


class Links(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = os.path.realpath(self.tmp.name)
        self.data = os.path.join(t, 'data')
        self.cfg = {'data_dir': self.data, 'ports': {'content': 18801}}
        self.store = Store(os.path.join(self.data, 'hub.db'))
        self.src = os.path.join(t, 'src')

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def path(self, d, name):
        return os.path.join(self.data, 'docs', d['id'], name)

    def test_spec_md_is_a_hard_link_and_the_page_is_generated(self):
        f = write(os.path.join(self.src, 'login.md'), '# Login\n\nbody')
        d = D.add_file(self.store, self.cfg, f, 'Login spec', 'spec')
        self.assertEqual(d['storage'], 'hardlink')
        self.assertNotIn('note', d)
        src = self.path(d, 'source.md')
        self.assertFalse(os.path.islink(src))
        self.assertEqual(os.stat(src).st_ino, os.stat(f).st_ino)
        page = self.path(d, 'index.html')
        self.assertFalse(os.path.islink(page))
        self.assertNotEqual(os.stat(page).st_ino, os.stat(f).st_ino)
        self.assertIn('body', read(page))
        self.assertEqual(self.store.doc_file_links(d['id']), {'source.md': {'to': f, 'how': 'hard'}})
        os.remove(f)                                             # the original goes away: the doc keeps it
        self.assertIn('body', read(src))

    def test_report_is_a_symlink_and_prd_title_or_name_is_hard(self):
        f = write(os.path.join(self.src, 'page.html'), '<p>report</p>')
        d = D.add_file(self.store, self.cfg, f, 'Weekly report', 'report')
        self.assertEqual(d['storage'], 'symlink')
        link = self.path(d, 'index.html')
        self.assertTrue(os.path.islink(link))
        self.assertEqual(os.readlink(link), f)
        hard = [D.add_file(self.store, self.cfg, f, 'Catalog PRD v2', 'note'),
                D.add_file(self.store, self.cfg, write(os.path.join(self.src, 'lib-prd.html'), 'x'), 'Page', 'report'),
                D.add_file(self.store, self.cfg, f, 'Board', 'design')]
        self.assertEqual([x['storage'] for x in hard], ['hardlink'] * 3)
        self.assertFalse(D.wants_hard_link('report', 'improved', '/x/approval.md'))      # "prd" inside a word

    def test_another_file_system_falls_back_to_a_symlink_and_says_so(self):
        f = write(os.path.join(self.src, 'spec.html'), '<p>spec</p>')
        with mock.patch('agent_hub.docs.os.link', side_effect=OSError(errno.EXDEV, 'Cross-device link')):
            d = D.add_file(self.store, self.cfg, f, 'Spec', 'spec')
        self.assertEqual(d['storage'], 'symlink')
        self.assertIn('not on the same disk', d['note'])
        self.assertTrue(os.path.islink(self.path(d, 'index.html')))
        self.assertEqual(self.store.doc_file_links(d['id'])['index.html'],
                         {'to': f, 'how': 'soft', 'fallback': True})

    def test_with_dir_links_every_file_and_never_writes_through_a_link(self):
        page = write(os.path.join(self.src, 'notes.md'), '# Notes')
        css = write(os.path.join(self.src, 'assets', 'a.css'), 'body{}')
        theirs = write(os.path.join(self.src, '__doc.html'), 'their own file')     # same name as the generated page
        write(os.path.join(self.src, '.git', 'HEAD'), 'ref')
        os.symlink(css, os.path.join(self.src, 'alias.css'))
        d = D.add_file(self.store, self.cfg, page, 'Notes', 'note', with_dir=True)
        self.assertEqual(d['path'], '__doc.html')
        self.assertTrue(os.path.islink(self.path(d, 'assets/a.css')))
        self.assertTrue(os.path.islink(self.path(d, 'notes.md')))
        self.assertFalse(os.path.lexists(self.path(d, 'alias.css')))
        self.assertFalse(os.path.lexists(self.path(d, '.git')))
        self.assertFalse(os.path.islink(self.path(d, '__doc.html')))
        self.assertEqual(read(theirs), 'their own file')
        self.assertEqual(sorted(self.store.doc_file_links(d['id'])), ['assets/a.css', 'notes.md'])
        h = D.add_file(self.store, self.cfg, page, 'Notes spec', 'spec', with_dir=True)          # hard links
        self.assertEqual(os.stat(self.path(h, 'assets/a.css')).st_ino, os.stat(css).st_ino)
        self.assertEqual(read(theirs), 'their own file')

    def test_delete_keeps_the_originals(self):
        a = write(os.path.join(self.src, 'a.html'), 'A')
        b = write(os.path.join(self.src, 'b.md'), '# B')
        soft = D.add_file(self.store, self.cfg, a, 'A', 'report')
        hard = D.add_file(self.store, self.cfg, b, 'B', 'spec')
        self.store.link_doc(soft['id'], 'issue:i1')
        for d in (soft, hard):
            D.delete(self.store, self.cfg, d['id'])
            self.assertFalse(os.path.exists(os.path.join(self.data, 'docs', d['id'])))
            self.assertIsNone(self.store.doc(d['id']))
        self.assertEqual((read(a), read(b)), ('A', '# B'))
        self.assertEqual(os.stat(b).st_nlink, 1)
        self.assertEqual(self.store.doc_links(soft['id']), [])
        with self.assertRaises(D.DocError):
            D.delete(self.store, self.cfg, soft['id'])

    def test_resolve_follows_only_recorded_links(self):
        f = write(os.path.join(self.src, 'r.html'), 'R')
        other = write(os.path.join(self.src, 'other.html'), 'secret')
        d = D.add_file(self.store, self.cfg, f, 'R', 'report')
        doc, links = self.store.doc(d['id']), self.store.doc_file_links(d['id'])
        self.assertEqual(D.resolve(doc, '', links, self.cfg), f)
        self.assertIsNone(D.resolve(doc, '', {}, self.cfg))                 # not recorded: outside the folder
        link = self.path(d, 'index.html')
        os.unlink(link)
        os.symlink(other, link)                                             # repointed after add_file
        self.assertIsNone(D.resolve(doc, '', links, self.cfg))


class ContentPort(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.saved = {k: os.environ.get(k) for k in ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')}
        cls.tmp = tempfile.TemporaryDirectory()
        t = os.path.realpath(cls.tmp.name)
        cls.data = os.path.join(t, 'data')
        os.makedirs(cls.data)
        app, cls.port = free_ports(2)
        os.environ.update(AGENT_HUB_DATA=cls.data, AGENT_HUB_PORT=str(app), AGENT_HUB_CONTENT_PORT=str(cls.port))
        config.reset()
        st = Store(os.path.join(cls.data, 'hub.db'))
        cls.orig = write(os.path.join(t, 'src', 'page.html'), '<p>original file</p>')
        write(os.path.join(t, 'src', 'img.png'), b'\x89PNG', 'wb')
        cls.secret = write(os.path.join(t, 'private', 'secret.txt'), 'planted secret')
        cls.soft = D.add_file(st, None, cls.orig, 'Page', 'report')
        cls.img = D.add_file(st, None, os.path.join(t, 'src', 'img.png'), 'Image', 'note')
        cls.hard = D.add_file(st, None, cls.orig, 'Page design', 'design')
        st.close()
        os.symlink(cls.secret, os.path.join(cls.data, 'docs', cls.soft['id'], 'planted.txt'))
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

    def get(self, path):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        c.request('GET', path, headers={'Host': f'127.0.0.1:{self.port}'})
        r = c.getresponse()
        body = r.read()
        h = {k.lower(): v for k, v in r.getheaders()}
        c.close()
        return r.status, h, body

    def test_serves_linked_docs(self):
        for d in (self.soft, self.hard):
            st, h, body = self.get(f"/d/{d['id']}/")
            self.assertEqual(st, 200, d)
            self.assertIn(b'original file', body)
            self.assertEqual(h['content-security-policy'], D.CSP)
        self.assertEqual(self.get(f"/d/{self.img['id']}/img.png")[0], 200)
        self.assertEqual(self.get(f"/d/{self.img['id']}/")[0], 200)

    def test_refuses_a_planted_symlink(self):
        st, _, body = self.get(f"/d/{self.soft['id']}/planted.txt")
        self.assertEqual(st, 403)
        self.assertNotIn(b'secret', body)
        self.assertEqual(self.get(f"/d/{self.soft['id']}/../{self.hard['id']}/index.html")[0], 403)


class FoundText(unittest.TestCase):
    """doc_scan + search with no stored text."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = os.path.realpath(self.tmp.name)
        self.data = os.path.join(t, 'data')
        self.root = os.path.join(t, 'reports')
        self.a = write(os.path.join(self.root, 'plan.md'), '# Plan\n\nHere is a sentence with contentlessphrase and zq as two words\n')
        self.b = write(os.path.join(self.root, 'other.html'), '<title>Other</title><p>nothing here</p>')
        self.cfg = {'data_dir': self.data, 'docs': {'roots': [self.root]},
                    'paths': {k: os.path.join(t, 'none') for k in ('desktop_sessions', 'claude_projects',
                                                                     'codex_sessions', 'antigravity')}}
        self.store = Store(os.path.join(self.data, 'hub.db'))

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def query(self, q):
        return [x for x in SR.Index(self.store, self.cfg)._query(q.split(), 30) if x['kind'] == 'doc']

    def test_search_reads_the_file_and_stores_no_text(self):
        S.refresh(self.cfg, self.store)
        n = self.store.db.execute('SELECT COUNT(*) FROM doc_found WHERE text IS NOT NULL').fetchone()[0]
        self.assertEqual(n, 0)
        self.assertTrue(ST.doc_fts_is_v8(self.store.db))
        hits = self.query('contentlessphrase')                       # FTS (>= 3 characters)
        self.assertEqual([h['title'] for h in hits], ['Plan'])
        self.assertIn('contentlessphrase', hits[0]['hit'])
        hits = self.query('zq')                                     # LIKE: under 3 characters, reads the file
        self.assertEqual([h['title'] for h in hits], ['Plan'])
        self.assertIn('zq', hits[0]['hit'])
        # the file changes: the index follows; the file goes: so does its entry
        write(self.a, '# Plan\n\nreplaced by replacedphrase\n')
        os.utime(self.a, (1, 1))
        S.refresh(self.cfg, self.store)
        self.assertEqual(self.query('contentlessphrase'), [])
        self.assertEqual(len(self.query('replacedphrase')), 1)
        os.remove(self.a)
        S.refresh(self.cfg, self.store)
        self.assertEqual(self.query('replacedphrase'), [])
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM doc_fts_key').fetchone()[0], 1)

    def test_like_fallback_without_fts(self):
        S.refresh(self.cfg, self.store)
        with mock.patch.object(SR, 'has_doc_fts', return_value=False), mock.patch.object(SR, 'has_fts',
                                                                                          return_value=False):
            hits = self.query('contentlessphrase')
        self.assertEqual([h['title'] for h in hits], ['Plan'])
        self.assertIn('contentlessphrase', hits[0]['hit'])


class MigrationV8(unittest.TestCase):
    def build_v7(self, p):
        db = sqlite3.connect(p, isolation_level=None)
        for i, step in enumerate(ST.SCHEMA[:7]):
            if callable(step):
                step(db)
            else:
                for stmt in [x for x in step.split(';') if x.strip()]:
                    db.execute(stmt)
            db.execute(f'PRAGMA user_version={i + 1}')
        return db

    def test_v7_to_v8_keeps_search_and_drops_the_text(self):
        with tempfile.TemporaryDirectory() as t:
            f = write(os.path.join(t, 'r', 'a.md'), '# Alpha\n\nmigrationphrase body\n')
            p = os.path.join(t, 'hub.db')
            db = self.build_v7(p)
            db.execute("INSERT INTO doc_found(id, path, root, rel, title, type, fmt, hash, text, fts_sig) "
                       "VALUES ('f_1', ?, ?, 'a.md', 'Alpha', 'report', 'md', 'h', 'migrationphrase body', 'h|Alpha|report|r')",
                       (f, os.path.join(t, 'r')))
            db.execute("INSERT INTO doc_fts(id, title, sub, body) VALUES ('f_1', 'Alpha', 'Report · r/a.md', "
                       "'migrationphrase body')")
            db.execute("INSERT INTO doc(id, title, kind, path, format, created_at) VALUES ('d_1','t','note','index.html','md',1)")
            db.close()
            st = Store(p)
            try:
                self.assertEqual(st.version(), len(ST.SCHEMA))
                self.assertTrue(ST.doc_fts_is_v8(st.db))
                self.assertIsNone(st.found_doc('f_1')['text'])
                self.assertEqual(st.found_doc('f_1')['fts_sig'], 'h|Alpha|report|r')        # no re-index needed
                self.assertEqual(st.doc('d_1')['title'], 't')
                self.assertEqual(st.doc_file_links('d_1'), {})
                hits = SR.Index(st, {})._query(['migrationphrase'], 30)
                self.assertEqual([(h['id'], h['title']) for h in hits], [('f_1', 'Alpha')])
                self.assertIn('migrationphrase', hits[0]['hit'])
                with st.tx() as db:                                    # running v8 again changes nothing
                    ST._migrate_v8(db)
                self.assertEqual(len(SR.Index(st, {})._query(['migrationphrase'], 30)), 1)
            finally:
                st.close()

    def test_without_contentless_delete_the_index_keeps_its_own_text(self):
        real = ST.doc_fts_sql

        def old_sqlite(name='doc_fts', contentless=True):
            return real(name, contentless).replace('contentless_delete=1', 'no_such_option=1')
        with tempfile.TemporaryDirectory() as t, mock.patch.object(ST, 'doc_fts_sql', old_sqlite):
            f = write(os.path.join(t, 'r', 'a.md'), '# Beta\n\nfallbackphrase\n')
            st = Store(os.path.join(t, 'hub.db'))
            try:
                sql = st.db.execute("SELECT sql FROM sqlite_master WHERE name='doc_fts'").fetchone()[0]
                self.assertNotIn("content=''", sql)
                cfg = {'data_dir': os.path.join(t, 'data'), 'docs': {'roots': [os.path.dirname(f)]},
                       'paths': {k: os.path.join(t, 'none') for k in ('desktop_sessions', 'claude_projects',
                                                                        'codex_sessions', 'antigravity')}}
                S.refresh(cfg, st)
                hits = SR.Index(st, cfg)._query(['fallbackphrase'], 30)
                self.assertEqual([h['title'] for h in hits], ['Beta'])
                os.remove(f)
                S.refresh(cfg, st)
                self.assertEqual(SR.Index(st, cfg)._query(['fallbackphrase'], 30), [])
            finally:
                st.close()


if __name__ == '__main__':
    unittest.main()
