import json
import os
import sqlite3
import sys
import tempfile
import unittest
from dataclasses import asdict

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import agfix as A  # noqa: E402
from agent_hub.discover import antigravity as AG  # noqa: E402

NOW = 1_800_000_000.0


class AntigravityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.join(self.tmp.name, 'antigravity')
        self.p = A.make(self.root, NOW, os.path.join(self.tmp.name, 'code'))
        self.cfg = {'_now': NOW, 'paths': {'antigravity': self.root}}
        self.recs, self.health = AG.discover(self.cfg)
        self.by = {r.native_id: r for r in self.recs}

    def tearDown(self):
        self.tmp.cleanup()

    def test_rows_in_window(self):
        self.assertEqual(set(self.by), {A.RUN, A.IDLE, A.CHILD, A.KILLED, A.STALE})
        self.assertTrue(self.health.ok)
        self.assertIn('5 conversations', self.health.note)
        self.assertTrue(all(r.source == 'antigravity' for r in self.recs))

    def test_state_mapping(self):
        st = {k: r.state for k, r in self.by.items()}
        self.assertEqual(st, {A.RUN: 'running', A.IDLE: 'idle', A.CHILD: 'idle', A.KILLED: 'done', A.STALE: 'idle'})
        self.assertEqual(AG.state_of('CASCADE_RUN_STATUS_WAITING_FOR_USER', 0, 0, NOW, NOW, 60), 'waiting')
        self.assertEqual(AG.state_of('CASCADE_RUN_STATUS_ERROR', 0, 0, NOW, NOW, 60), 'failed')
        self.assertEqual(AG.state_of('CASCADE_RUN_STATUS_IDLE', 1, 0, NOW, NOW, 60), 'running')
        self.assertEqual(AG.state_of('CASCADE_RUN_STATUS_IDLE', 'true', 'false', NOW, NOW, 60), 'running')

    def test_worktree_maps_to_repo_and_branch(self):
        r = self.by[A.RUN]
        self.assertEqual(r.cwd, self.p['worktree'])
        self.assertEqual(r.worktree, self.p['worktree'])
        self.assertEqual(r.extra['repo_name'], 'shop-web')
        self.assertEqual(r.branch, 'feat/cart-totals')
        self.assertEqual(len(r.extra['workspaces']), 2)
        plain = self.by[A.IDLE]
        self.assertEqual((plain.cwd, plain.worktree, plain.branch), (self.p['plain'], '', ''))
        self.assertEqual(self.by[A.STALE].title, 'Forgotten run')
        self.assertEqual(self.by[A.STALE].cwd, '')

    def test_title_model_usage(self):
        self.assertEqual(self.by[A.IDLE].title, 'Notes "search" fix')      # the app's annotation wins
        self.assertEqual(self.by[A.RUN].title, 'Cart totals')
        self.assertEqual(self.by[A.RUN].model, 'gemini-test-pro')
        self.assertEqual(self.by[A.RUN].context_used, 2000)
        self.assertEqual(self.by[A.IDLE].model, 'Gemini')
        self.assertEqual(self.by[A.RUN].extra['vendor'], 'gemini')

    def test_parent_child(self):
        c = self.by[A.CHILD]
        self.assertEqual(c.parent_native_id, A.RUN)
        self.assertEqual(c.root_native_id, A.RUN)
        self.assertEqual(self.by[A.RUN].root_native_id, A.RUN)

    def test_parent_from_parents_table(self):
        con = sqlite3.connect(self.p['db'])
        con.execute("UPDATE conversation_summaries SET parent_conversation_id='' WHERE conversation_id=?", (A.CHILD,))
        con.execute('INSERT INTO conversation_parents VALUES (?, ?)', (A.CHILD, A.RUN))
        con.commit()
        con.close()
        recs, _ = AG.discover(self.cfg)
        self.assertEqual({r.native_id: r for r in recs}[A.CHILD].parent_native_id, A.RUN)

    def test_never_reads_private_fields(self):
        blob = json.dumps([asdict(r) for r in self.recs], ensure_ascii=False)
        for secret in ('PRIVATE-PREVIEW-TEXT', 'PRIVATE-RAW-SUMMARY', 'PRIVATE-THINKING', 'PRIVATE-SYSTEM-PROMPT',
                       'Fix the cart totals'):
            self.assertNotIn(secret, blob)

    def test_missing_db(self):
        recs, h = AG.discover({'_now': NOW, 'paths': {'antigravity': os.path.join(self.tmp.name, 'nope')}})
        self.assertEqual(recs, [])
        self.assertTrue(h.ok)

    def test_broken_or_drifted_db(self):
        with open(self.p['db'], 'wb') as f:
            f.write(b'not a database at all' * 100)
        recs, h = AG.discover(self.cfg)
        self.assertEqual(recs, [])
        self.assertFalse(h.ok)
        os.remove(self.p['db'])
        con = sqlite3.connect(self.p['db'])
        con.execute('CREATE TABLE conversation_summaries (conversation_id text, title text, last_modified_time text)')
        con.execute('INSERT INTO conversation_summaries VALUES (?, ?, ?)', ('zzzzzzzz-1', 'Drifted', A.iso(NOW - 5)))
        con.commit()
        con.close()
        recs, h = AG.discover(self.cfg)
        self.assertEqual([(r.native_id, r.title, r.state, r.cwd) for r in recs], [('zzzzzzzz-1', 'Drifted', 'idle', '')])

    def test_db_is_opened_read_only(self):
        before = os.path.getmtime(self.p['db'])
        AG.discover(self.cfg)
        self.assertFalse(os.path.exists(self.p['db'] + '-journal'))
        self.assertEqual(os.path.getmtime(self.p['db']), before)

    def test_timestamps(self):
        self.assertAlmostEqual(AG._ts('2026-12-21 08:29:58.623756+00:00'), 1797841798.623756, places=3)
        self.assertAlmostEqual(AG._ts('2026-12-21T08:29:58Z'), 1797841798, places=3)
        self.assertEqual(AG._ts(1797841798000), 1797841798)
        self.assertEqual(AG._ts('garbage'), 0)

    def test_discover_all_registers_the_source(self):
        from agent_hub import discover
        cfg = {**self.cfg, 'paths': {**self.cfg['paths'], **{k: os.path.join(self.tmp.name, 'none') for k in (
            'desktop_sessions', 'claude_projects', 'codex_sessions')}},
               'data_dir': os.path.join(self.tmp.name, 'data'),
               'discovery': {'sources': {'desktop': False, 'claude_cli': False, 'codex': False, 'manual': False,
                                         'hub_runs': False, 'progress_dirs': False}}}
        recs, health = discover.discover_all(cfg)
        self.assertIn(A.RUN, {r.native_id for r in recs})
        self.assertIn('antigravity', [h.source for h in health])


if __name__ == '__main__':
    unittest.main()


class AntigravityBoardTest(unittest.TestCase):
    """Antigravity conversations become workspaces on the board: task keys, spaces, the spawn tree, a Gemini chip."""

    def setUp(self):
        import datafix as X
        from agent_hub import board
        from agent_hub.store import Store
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, root = X.make_env(self.tmp.name)
        self.p = A.make(self.cfg['paths']['antigravity'], X.NOW, os.path.join(root, 'agcode'))
        board.set_pr_fetcher(lambda url: None)
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.b = board.build(self.cfg, store=self.store, block_prs=True)

    def tearDown(self):
        from agent_hub import board
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.store.close()
        self.tmp.cleanup()

    def ws(self, native):
        for i in self.b['issues']:
            for w in i['workspaces']:
                if w['native_id'] == native:
                    return i, w
        return None, None

    def test_conversations_are_workspaces(self):
        i, w = self.ws(A.RUN)
        self.assertIsNotNone(w)
        self.assertEqual(w['source'], 'antigravity')
        self.assertEqual(w['id'], 'w_ag_aaaaaaaa')
        self.assertEqual(w['state'], 'running')
        self.assertTrue(w['live'])
        self.assertEqual(w['model'], 'gemini-test-pro')
        ci, cw = self.ws(A.CHILD)                       # the sub-agent joins its parent's task (spawn tree)
        self.assertEqual(ci['id'], i['id'])
        self.assertIn('antigravity', [h['source'] for h in self.b['health']])

    def test_gemini_filter_chip(self):
        g = [a for a in self.b['agents'] if a['profile'] == 'gemini']
        self.assertEqual(len(g), 1)
        self.assertEqual((g[0]['label'], g[0]['cap'], g[0]['running']), ('Gemini', 0, 1))


class AntigravityConversation(unittest.TestCase):
    """The Chat tab follows an Antigravity transcript read-only."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.join(self.tmp.name, 'antigravity')
        self.p = A.make(self.root, NOW, os.path.join(self.tmp.name, 'code'))
        self.cfg = {'_now': NOW, 'paths': {'antigravity': self.root}}

    def tearDown(self):
        self.tmp.cleanup()

    def test_transcript_to_events(self):
        from agent_hub import conversation as V
        evs = V.Tail(self.p['transcript'], 'antigravity').read()
        names = [e['event'] for e in evs]
        self.assertEqual(names, ['user', 'delta', 'tool', 'tool_result', 'delta'])
        self.assertEqual(evs[0]['data']['text'], 'Fix the cart totals')
        self.assertEqual(evs[2]['data']['name'], 'run_command')
        self.assertEqual(evs[2]['data']['input_summary'], 'npm test')
        self.assertEqual(evs[3]['data']['tool_use_id'], evs[2]['data']['id'])
        self.assertEqual(evs[3]['data']['summary'], '3 tests passed')
        blob = json.dumps(evs)
        self.assertNotIn('PRIVATE-THINKING', blob)
        self.assertNotIn('PRIVATE-SYSTEM-PROMPT', blob)

    def test_user_request_is_unwrapped_and_errors_marked(self):
        from agent_hub import conversation as V
        tp = A.write_transcript(self.root, A.IDLE, [
            {'type': 'USER_INPUT', 'source': 'USER_EXPLICIT', 'step_index': 0,
             'content': '<USER_REQUEST>\nRename the button\n</USER_REQUEST>\n<ADDITIONAL_METADATA>cursor at x</ADDITIONAL_METADATA>'},
            {'type': 'PLANNER_RESPONSE', 'source': 'MODEL', 'step_index': 1,
             'tool_calls': [{'name': 'read_file', 'args': {'Path': '/work/a.ts'}}]},
            {'type': 'GENERIC', 'source': 'MODEL', 'step_index': 2, 'status': 'ERROR', 'content': '',
             'error': 'file not found'},
        ])
        evs = V.Tail(tp, 'antigravity').read()
        self.assertEqual(evs[0]['data']['text'], 'Rename the button')
        self.assertEqual(evs[1]['data']['input_summary'], '/work/a.ts')
        self.assertEqual((evs[2]['data']['is_error'], evs[2]['data']['summary']), (True, 'file not found'))

    def test_describe_is_read_only(self):
        from agent_hub import conversation as V
        w = {'id': 'w_ag_aaaaaaaa', 'source': 'antigravity', 'native_id': A.RUN, 'model': 'gemini-test-pro',
             'state': 'running', 'live': True, 'title': 'Cart totals'}
        d = V.describe(self.cfg, w, {'id': 'i1'})
        self.assertEqual((d['kind'], d['send'], d['executor'], d['available']), ('antigravity', 'none', 'antigravity', True))
        self.assertEqual(V.source_of(self.cfg, w)[0], self.p['transcript'])
        w2 = {**w, 'native_id': A.KILLED}
        self.assertFalse(V.describe(self.cfg, w2, None)['available'])
