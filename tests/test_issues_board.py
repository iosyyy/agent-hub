"""The board with wave-3 issue extras: priority, tags (+ top-level tags with counts), parent / children, relations,
pending approvals and run requests (needs + attention), the caller index behind MCP get_context, and tag search."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub import approvals as A  # noqa: E402
from agent_hub import board  # noqa: E402
from agent_hub import issue_meta as M  # noqa: E402
from agent_hub.search import Index  # noqa: E402
from agent_hub.store import Store  # noqa: E402
from tests import restore_dispatch  # noqa: E402

CFG_D = {'budget_usd': 3, 'max_budget_usd': 20, 'profiles': {'opus': {'label': 'Claude Opus 5.5'}}}


class Board(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        restore_dispatch()
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        board.set_pr_fetcher(lambda u: None)
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))

    def tearDown(self):
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.st.close()
        self.tmp.cleanup()

    def build(self):
        return board.build(self.cfg, store=self.st, block_prs=None)

    def issue(self, b, iid=None, native=None):
        return next(i for i in b['issues'] if i['id'] == iid
                    or (native and any(w['native_id'] == native for w in i['workspaces'])))

    def test_defaults_on_every_issue(self):
        b = self.build()
        self.assertEqual(b['tags'], [])
        self.assertEqual(b['approvals'], [])
        self.assertEqual(b['run_requests'], [])
        ids = {i['id'] for i in b['issues']}
        for i in b['issues']:
            self.assertIsNone(i['priority'])
            self.assertEqual((i['tags'], i['relations']), ([], []))
            # parents come from the spawn tree only (v5): a parent is a task on the board, and children mirror it
            self.assertTrue(i['parent_id'] is None or i['parent_id'] in ids)
            for c in i['children']:
                self.assertEqual(next(x for x in b['issues'] if x['id'] == c)['parent_id'], i['id'])

    def test_extras_on_hand_made_and_discovered_issues(self):
        disc = self.issue(self.build(), native=X.A)['id']
        parent = self.st.create_issue('Parent task')
        child = self.st.create_issue('Subtask')
        M.set_priority(self.st, parent, 'high')
        M.set_priority(self.st, disc, 'urgent')
        M.set_parent(self.st, child, parent)
        t = M.create_tag(self.st, 'frontend', '#2da44e')
        M.set_issue_tags(self.st, child, [t['id']])
        M.set_issue_tags(self.st, disc, [t['id']])
        rel = M.create_relation(self.st, parent, 'blocks', disc)
        b = self.build()
        p, c, d = self.issue(b, parent), self.issue(b, child), self.issue(b, disc)
        self.assertEqual((p['priority'], p['children'], p['parent_id']), ('high', [child], None))
        self.assertEqual((c['parent_id'], c['tags']), (parent, [t['id']]))
        self.assertEqual(d['priority'], 'urgent')
        self.assertEqual(p['relations'], [{'id': rel['id'], 'type': 'blocks', 'issue_id': disc}])
        self.assertEqual(d['relations'][0]['type'], 'blocked_by')
        self.assertEqual(b['tags'], [{'id': t['id'], 'name': 'frontend', 'color': '#2da44e', 'count': 2}])

    def test_pending_approval_and_run_request_need_the_user(self):
        iid = self.st.create_issue('Change the login page')
        self.st.db.execute('CREATE TABLE IF NOT EXISTS run (id TEXT PRIMARY KEY, issue_id TEXT)')
        self.st.db.execute("INSERT OR IGNORE INTO run(id, issue_id) VALUES ('r_1', ?)", (iid,))
        a = A.create(self.st, 'r_1', 'Bash', {'command': 'git push'})
        b = self.build()
        i = self.issue(b, iid)
        self.assertEqual(i['needs'], 'Waiting for your approval: Bash git push')
        self.assertEqual(i['column'], 'attention')
        self.assertEqual([x['id'] for x in i['approvals']], [a['id']])
        self.assertEqual(b['approvals'][0]['issue_id'], iid)
        self.assertEqual(b['approvals'][0]['tool'], 'Bash')
        A.decide(self.st, a['id'], 'allow')
        i = self.issue(self.build(), iid)
        self.assertEqual((i['needs'], i['column'], i['approvals']), ('', 'todo', []))
        cfg = dict(self.cfg, dispatch=CFG_D)
        rq = A.request_run(self.st, cfg, iid, 'opus', 2)
        b = self.build()
        i = self.issue(b, iid)
        self.assertEqual(i['needs'], 'Waiting for you to approve a dispatch: opus · cap $2')
        self.assertEqual(i['column'], 'attention')
        self.assertEqual([x['id'] for x in b['run_requests']], [rq['id']])
        self.assertEqual(i['run_requests'][0]['profile'], 'opus')

    def test_manual_column_still_wins(self):
        iid = self.st.create_issue('Change the login page')
        self.st.set_column(iid, 'done')
        A.request_run(self.st, dict(self.cfg, dispatch=CFG_D), iid, 'opus', 2)
        self.assertEqual(self.issue(self.build(), iid)['column'], 'done')

    def test_workspaces_carry_cwd(self):
        b = self.build()
        ws = [w for i in b['issues'] for w in i['workspaces']]
        self.assertTrue(ws and all('cwd' in w for w in ws))
        self.assertTrue(any(w['cwd'] for w in ws))

    def test_caller_index(self):
        b = self.build()
        disc = self.issue(b, native=X.A)
        idx = board.caller_index_for(self.st.path)
        self.assertEqual(idx['by_id'][X.A]['issue_id'], disc['id'])
        self.assertEqual(idx['by_id']['desktop:' + X.A]['issue_id'], disc['id'])
        self.assertTrue(any(e['issue_id'] == disc['id'] for _, e in idx['paths']))

    def test_tag_names_are_searchable(self):
        iid = self.st.create_issue('Change the login page')
        M.add_issue_tag(self.st, iid, 'Performance work')
        idx = Index(self.st, self.cfg)
        idx.rebuild(self.build())
        self.assertIn(iid, [r['id'] for r in idx.query('Performance work')])
        self.assertIn(iid, [r['id'] for r in idx.query('performance')])        # LIKE fallback under 3 chars


if __name__ == '__main__':
    unittest.main()
