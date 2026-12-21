"""agent_hub.search on the fixture board: issues by title / branch / body, PR titles, projects, doc text; LIKE for
short terms and when FTS5 is missing; refresh after a write or after REFRESH_S."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub import board, docs, search  # noqa: E402
from agent_hub.store import Store  # noqa: E402

PR = 'https://github.com/ExampleOrg/acme-h5/pull/3123'


class SearchTest(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        board.set_pr_fetcher(lambda u: {'url': u, 'number': 3123, 'title': 'Fix the welcome banner', 'state': 'OPEN',
                                        'ci': {}} if u == PR else None)
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.builds = 0
        self.idx = search.Index(self.store, self.cfg)

    def tearDown(self):
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.store.close()
        self.tmp.cleanup()

    def board(self):
        self.builds += 1
        return board.build(self.cfg, store=self.store, block_prs=True)

    def q(self, text):
        self.idx.ensure(self.board)
        return self.idx.query(text)

    def kinds_ids(self, res):
        return [(r['kind'], r['id']) for r in res]

    def test_issue_by_title_branch_and_body(self):
        res = self.q('welcome page')
        self.assertEqual(res[0]['kind'], 'issue')
        self.assertEqual(res[0]['id'], 'i_local_bbbbbbbb')
        self.assertEqual(res[0]['href'], '#/i/i_local_bbbbbbbb')
        self.assertIn('welcome', res[0]['hit'])
        res = self.q('feat/shared')                                 # a workspace branch
        self.assertIn(('issue', 'i_local_cccccccc'), self.kinds_ids(res))
        self.assertIn('feat/shared', next(r for r in res if r['id'] == 'i_local_cccccccc')['hit'])
        iid = self.store.create_issue('Task', body='needs to migrate the orders count')
        self.assertIn(('issue', iid), self.kinds_ids(self.q('orders')))

    def test_pr_project_and_doc(self):
        res = self.q('banner')
        pr = next(r for r in res if r['kind'] == 'pr')
        self.assertEqual((pr['id'], pr['href'], pr['title']), (PR, PR, 'Fix the welcome banner'))
        self.assertIn('acme-h5#3123', pr['sub'])
        proj = next(r for r in self.q('ACME-1949') if r['kind'] == 'project')
        self.assertEqual((proj['id'], proj['href']), ('p_ACME-1949', '#/p/p_ACME-1949'))
        d = docs.add_content(self.store, self.cfg, '# Plan\n\nOn narrow screens the mobile cards wrap onto twolinesplit', 'Card plan', 'design')
        self.store.link_doc(d['id'], 'issue:i_local_bbbbbbbb')
        res = self.q('twolinesplit')
        self.assertEqual(self.kinds_ids(res), [('doc', d['id'])])
        self.assertEqual(res[0]['href'], f"#/d/{d['id']}")
        self.assertIn('Design', res[0]['sub'])
        self.assertIn('ACME-1949 welcome page', res[0]['sub'])
        self.assertIn('twolinesplit', res[0]['hit'])

    def test_short_terms_use_like_and_shape(self):
        self.store.create_issue('zq', body='')
        res = self.q('zq')                                     # 2 characters: trigram cannot, LIKE does
        self.assertEqual(res[0]['title'], 'zq')
        self.assertEqual(set(res[0]), {'kind', 'id', 'title', 'sub', 'hit', 'href'})
        self.assertEqual(self.q(''), [])
        self.assertEqual(self.q('   '), [])
        self.assertEqual(self.q('zzqqxxnone'), [])
        self.assertEqual(self.q('%'), [])                        # LIKE wildcards are literal
        self.assertEqual(self.q('"'), [])

    def test_at_most_30_results(self):
        for n in range(40):
            self.store.create_issue(f'Batch task {n}')
        self.assertEqual(len(self.q('Batch task')), 30)

    def test_like_fallback_without_fts(self):
        self.store.db.execute('DROP TABLE search_fts')
        self.assertFalse(search.has_fts(self.store))
        self.assertEqual(self.q('welcome page')[0]['id'], 'i_local_bbbbbbbb')

    def test_refresh_after_write_or_interval(self):
        self.q('welcome')
        n = self.builds
        self.q('welcome')
        self.assertEqual(self.builds, n)                         # fresh: no rebuild
        self.store.create_issue('Searchable right after the write')
        self.assertEqual(self.q('Searchable right')[0]['title'], 'Searchable right after the write')
        self.assertEqual(self.builds, n + 1)
        self.idx.at -= search.REFRESH_S + 1
        self.q('welcome')
        self.assertEqual(self.builds, n + 2)


if __name__ == '__main__':
    unittest.main()
