"""Phase-2 writes as the board sees them: hand-made issues and projects, moves, inbox accept, manual project / title,
doc links (issue, project, session), runs and capabilities through a stub agent_hub.dispatch."""
import os
import sys
import tempfile
import types
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub import board, docs  # noqa: E402
from agent_hub.store import SCHEMA, Missing, Store  # noqa: E402
from tests import restore_dispatch  # noqa: E402


def stub_dispatch(runs=None, caps=None):
    m = types.ModuleType('agent_hub.dispatch')
    m.runs_for_issue = lambda iid: (runs or {}).get(iid, [])
    if caps is not None:
        m.capabilities = lambda cfg, records: caps
    return m


class Base(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        board.set_pr_fetcher(lambda u: None)
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))

    def tearDown(self):
        restore_dispatch()
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.store.close()
        self.tmp.cleanup()

    def build(self, records=None):
        return board.build(self.cfg, store=self.store, block_prs=None)

    def issue(self, b, iid=None, native=None):
        for i in b['issues']:
            if i['id'] == iid or (native and any(w['native_id'] == native for w in i['workspaces'])):
                return i
        return None


class StoreV2(Base):
    def test_migration_v2_tables_and_columns(self):
        self.assertEqual(self.store.version(), len(SCHEMA))
        cols = {r[1] for r in self.store.db.execute('PRAGMA table_info(issue)')}
        self.assertTrue({'body', 'repo', 'title_manual', 'project_manual'} <= cols)
        names = {r[0] for r in self.store.db.execute("SELECT name FROM sqlite_master")}
        self.assertTrue({'doc_link', 'search_plain', 'search_fts'} <= names)

    def test_v1_database_upgrades_in_place(self):
        import sqlite3
        p = os.path.join(self.tmp.name, 'old.db')
        c = sqlite3.connect(p, isolation_level=None)
        for stmt in [s for s in SCHEMA[0].split(';') if s.strip()]:
            c.execute(stmt)
        c.execute("INSERT INTO issue(id, title, column_manual) VALUES ('i_old', 'old', 'done')")
        c.execute('PRAGMA user_version=1')
        c.close()
        s = Store(p)
        self.assertEqual(s.version(), len(SCHEMA))
        self.assertEqual(s.issue_manual()['i_old']['column'], 'done')
        self.assertEqual(s.issue_manual()['i_old']['created_by'], 'auto')
        s.close()

    def test_create_and_update_issue(self):
        gen = self.store.write_gen()
        iid = self.store.create_issue('Write the README', body='details', repo='h5')
        self.assertGreater(self.store.write_gen(), gen)
        row = self.store.issue_row(iid)
        self.assertEqual((row['created_by'], row['title'], row['body'], row['repo']), ('user', 'Write the README', 'details', 'h5'))
        self.assertEqual(self.store.issue_row(self.store.create_issue('  '))['title'], '')   # untitled: the agent names it
        with self.assertRaises(Missing):
            self.store.create_issue('x', project_id='p_nope')
        with self.assertRaises(ValueError):
            self.store.update_issue(iid, title='')         # a hand-made issue keeps a title
        with self.assertRaises(Missing):
            self.store.update_issue('i_nope', title='x')
        self.store.update_issue(iid, title='New title', column='running', archived=True)
        m = self.store.issue_manual()[iid]
        self.assertEqual((m['title'], m['column'], m['archived']), ('New title', 'running', 1))

    def test_create_project_with_and_without_key(self):
        p1 = self.store.create_project('My requirement')
        self.assertTrue(p1.startswith('p_u'))
        p2 = self.store.create_project('V3', key='acme-1949')
        self.assertEqual(p2, 'p_ACME-1949')
        pm = self.store.project_manual()
        self.assertEqual((pm[p1]['source'], pm[p1]['pinned'], pm[p1]['title']), ('manual', True, 'My requirement'))
        self.assertEqual(pm[p2]['key'], 'ACME-1949')

    def test_doc_links(self):
        self.store.add_doc('d_0001', 'T', 'design', 'index.html', 'html')
        self.store.link_doc('d_0001', 'issue:i_1')
        self.store.link_doc('d_0001', 'issue:i_1')          # idempotent
        self.store.link_doc('d_0001', 'project:p_X')
        self.assertEqual([d['id'] for d in self.store.docs_for('issue:i_1')], ['d_0001'])
        self.assertEqual(len(self.store.doc_links('d_0001')), 2)
        self.store.unlink_doc('d_0001', 'issue:i_1')
        self.assertEqual(self.store.docs_for('issue:i_1'), [])
        with self.assertRaises(Missing):
            self.store.link_doc('d_nope', 'issue:i_1')


class BoardWrites(Base):
    def test_handmade_issue_is_todo_without_sessions(self):
        pid = self.store.create_project('Manual requirement')
        iid = self.store.create_issue('New task', body='what to do', project_id=pid, repo='h5')
        b = self.build()
        i = self.issue(b, iid)
        self.assertEqual((i['column'], i['column_source'], i['created_by'], i['body']), ('todo', 'derived', 'user', 'what to do'))
        self.assertEqual((i['project_id'], i['repo'], i['workspaces'], i['runs'], i['docs']), (pid, 'h5', [], [], []))
        self.assertEqual(i['membership'], {'source': 'manual', 'evidence': 'created by hand', 'locked': True})
        p = next(p for p in b['projects'] if p['id'] == pid)
        self.assertEqual((p['source'], p['pinned'], p['title'], p['issue_count']), ('manual', True, 'Manual requirement', 1))
        auto = self.issue(b, native=X.B)
        self.assertEqual(auto['created_by'], 'auto')
        # a manual column and archive still win on a hand-made issue
        self.store.update_issue(iid, column='review', archived=True)
        i = self.issue(self.build(), iid)
        self.assertEqual((i['column'], i['column_source'], i['archived']), ('review', 'manual', True))

    def test_session_moved_into_handmade_issue_joins_it(self):
        pid = self.store.create_project('Manual requirement')
        iid = self.store.create_issue('Manual task', project_id=pid)
        self.build()
        self.store.lock_membership('desktop:' + X.D, 'issue:' + iid)
        b = self.build()
        i = self.issue(b, iid)
        self.assertEqual([w['native_id'] for w in i['workspaces']], [X.D])
        self.assertEqual((i['title'], i['project_id'], i['created_by']), ('Manual task', pid, 'user'))
        self.assertEqual(i['membership'], {'source': 'manual', 'locked': True, 'evidence': 'created by hand'})
        self.assertNotEqual(i['column'], 'todo')                   # derived from the session now
        self.assertEqual(sum(1 for x in b['issues'] if x['id'] == iid), 1)
        self.assertIsNone(self.issue(b, 'i_local_dddddddd'))          # its old card is gone
        # a second session joins the same card; releasing both brings the old cards back
        self.store.lock_membership('desktop:' + X.F, 'issue:' + iid)
        self.assertEqual(len(self.issue(self.build(), iid)['workspaces']), 2)
        self.store.release_membership('desktop:' + X.D)
        self.store.release_membership('desktop:' + X.F)
        b = self.build()
        self.assertEqual(self.issue(b, iid)['workspaces'], [])
        self.assertIsNotNone(self.issue(b, 'i_local_dddddddd'))

    def test_issue_project_keeps_sessions_together_and_releases(self):
        b = self.build()
        ci = self.issue(b, native=X.C)
        self.assertEqual(len(ci['workspaces']), 2)
        pid = self.store.create_project('Holding')
        self.store.set_issue_project(ci['id'], pid)
        b = self.build()
        ci2 = self.issue(b, ci['id'])
        self.assertEqual((ci2['project_id'], len(ci2['workspaces'])), (pid, 2))
        self.assertEqual(ci2['membership']['source'], 'manual')
        # back to the inbox by hand
        self.store.set_issue_project(ci['id'], 'inbox')
        ci3 = self.issue(self.build(), ci['id'])
        self.assertEqual((ci3['project_id'], len(ci3['workspaces']), ci3['membership']['locked']), (None, 2, True))
        # release: discovery decides again, no locks left
        self.store.set_issue_project(ci['id'], None)
        self.assertEqual(self.store.memberships(), {})
        ci4 = self.issue(self.build(), ci['id'])
        self.assertEqual(ci4['membership']['locked'], False)

    def test_inbox_accept_moves_issue_into_suggested_project(self):
        b = self.build()
        s = b['inbox_suggestions'][0]
        self.store.set_issue_project(s['issue_id'], s['project_id'])
        b = self.build()
        self.assertEqual(self.issue(b, s['issue_id'])['project_id'], s['project_id'])
        self.assertNotIn(s['issue_id'], [x['issue_id'] for x in b['inbox_suggestions']])

    def test_manual_title_on_auto_issue(self):
        b = self.build()
        bi = self.issue(b, native=X.B)
        self.store.update_issue(bi['id'], title='my name for it')
        self.assertEqual(self.issue(self.build(), bi['id'])['title'], 'my name for it')
        self.store.update_issue(bi['id'], title=None)
        self.assertEqual(self.issue(self.build(), bi['id'])['title'], bi['title'])

    def test_session_moved_to_project_and_inbox(self):
        pid = self.store.create_project('Manual requirement')
        self.store.set_project(pid, pinned=False)
        self.build()
        self.store.lock_membership('desktop:' + X.D, 'project:' + pid)
        b = self.build()
        di = self.issue(b, native=X.D)
        self.assertEqual(di['project_id'], pid)
        p = next(p for p in b['projects'] if p['id'] == pid)
        self.assertEqual((p['source'], p['title'], p['pinned']), ('manual', 'Manual requirement', False))
        self.store.lock_membership('desktop:' + X.B, 'inbox', 'moved back to Unsorted by hand')
        self.assertIsNone(self.issue(self.build(), native=X.B)['project_id'])

    def test_docs_on_issue_project_and_session(self):
        iid = self.store.create_issue('Task with docs')
        d1 = docs.add_content(self.store, self.cfg, '# Design', 'Design', 'design')
        d2 = docs.add_content(self.store, self.cfg, '<p>report</p>', 'Report', 'report')
        d3 = docs.add_content(self.store, self.cfg, 'note', 'Notes', 'note')
        self.store.link_doc(d1['id'], 'issue:' + iid)
        self.store.link_doc(d2['id'], 'session:desktop:' + X.B)       # resolves to B's issue at build time
        self.store.link_doc(d3['id'], 'project:p_ACME-1949')
        b = self.build()
        self.assertEqual(self.issue(b, iid)['docs'],
                         [{'id': d1['id'], 'title': 'Design', 'kind': 'design', 'url': d1['url']}])
        self.assertEqual([d['id'] for d in self.issue(b, native=X.B)['docs']], [d2['id']])
        self.assertTrue(d1['url'].startswith('http://127.0.0.1:18801/d/d_'))
        p = next(p for p in b['projects'] if p['id'] == 'p_ACME-1949')
        self.assertEqual([d['id'] for d in p['docs']], [d3['id']])
        # a bare native id and a CLI id listed by a Desktop record resolve too
        self.store.link_doc(d3['id'], 'session:' + X.TCLI)
        self.assertEqual([d['id'] for d in self.issue(self.build(), native=X.TCLI)['docs']], [d3['id']])

    def test_capabilities_fallback_and_runs_from_dispatch(self):
        b = self.build()
        c = b['capabilities']
        self.assertEqual((c['write'], c['dispatch']), (True, False))
        self.assertEqual([p['name'] for p in c['profiles']], ['opus', 'sonnet', 'codex'])
        for p in c['profiles']:
            self.assertLessEqual({'name', 'label', 'model', 'cap', 'running', 'queued'}, set(p))
        self.assertEqual(c['permission_modes'][:3], ['default', 'acceptEdits', 'plan'])
        self.assertEqual((c['default_profile'], c['default_budget_usd'], c['default_permission_mode']),
                         ('opus', None, 'auto'))
        self.assertEqual({r['short'] for r in c['repos']}, {'h5', 'backend', 'agent-hub'})
        self.assertTrue(all(set(r) == {'name', 'short', 'side', 'path'} for r in c['repos']))
        self.assertEqual(c['switches']['sound'], False)
        self.assertNotIn('_doc', c['switches'])
        self.assertEqual(c['content_port'], docs.content_port(self.cfg))   # the docs reader frames HTML docs from it
        # with track E installed: its capabilities and runs pass through
        iid = self.store.create_issue('Dispatched task')
        run = {'id': 'r_1', 'state': 'running', 'profile': 'opus'}
        sys.modules['agent_hub.dispatch'] = stub_dispatch(runs={iid: [run]},
                                                          caps={'dispatch': True, 'profiles': []})
        b = self.build()
        self.assertEqual(b['capabilities'], {'write': True, 'dispatch': True, 'profiles': [],
                                             'content_port': docs.content_port(self.cfg)})
        self.assertEqual(self.issue(b, iid)['runs'], [run])

    def test_workspace_run_passthrough(self):
        from agent_hub.discover import discover_all
        recs, health = discover_all(self.cfg)
        r = next(r for r in recs if r.native_id == X.B)
        r.extra['run'] = {'id': 'r_9', 'state': 'done'}
        b = board.build(self.cfg, store=self.store, block_prs=None, records=recs, health=health)
        w = self.issue(b, native=X.B)['workspaces'][0]
        self.assertEqual(w['run'], {'id': 'r_9', 'state': 'done'})
        other = self.issue(b, native=X.D)['workspaces'][0]
        self.assertNotIn('run', other)

    def test_build_stays_fast(self):
        import time
        self.build()
        for _ in range(3):
            self.store.create_issue('Task')
        t = time.time()
        self.build()
        self.assertLess(time.time() - t, 1.0)


if __name__ == '__main__':
    unittest.main()
