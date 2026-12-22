import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402

from agent_hub import board  # noqa: E402
from agent_hub.store import Store  # noqa: E402

PR = 'https://github.com/ExampleOrg/acme-h5/pull/3123'
PR_BE = 'https://github.com/ExampleOrg/acme-backend/pull/3078'


class FakeGh:
    def __init__(self):
        self.calls = []
        self.data = {
            PR: {'url': PR, 'number': 3123, 'title': 'fix welcome', 'state': 'OPEN', 'draft': False, 'review': '',
                 'merge_state': 'BLOCKED', 'branch': 'fix/welcome-1949', 'updated_at': '2026-12-18T09:00:00Z',
                 'ci': {'pass': 7, 'fail': 0, 'pending': 0, 'skipped': 0}},
            PR_BE: {'url': PR_BE, 'number': 3078, 'title': 'be', 'state': 'MERGED', 'ci': {}},
        }

    def __call__(self, url):
        self.calls.append(url)
        return self.data.get(url)


class BoardTest(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        self.gh = FakeGh()
        board.set_pr_fetcher(self.gh)
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))

    def tearDown(self):
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.store.close()
        self.tmp.cleanup()

    def build(self):
        return board.build(self.cfg, store=self.store, block_prs=True)

    def issue(self, b, native):
        return next(i for i in b['issues'] if any(w['native_id'] == native for w in i['workspaces']))

    def test_shape_matches_contract(self):
        b = self.build()
        self.assertEqual(set(b), {'now', 'version', 'health', 'agents', 'projects', 'issues', 'prs', 'merged_prs', 'events',
                                  'inbox_suggestions', 'capabilities', 'tags', 'approvals', 'run_requests', 'docs_count',
                                  'spaces', 'activity_24h', 'events_24h', 'wip', 'lang'})
        self.assertEqual(len(b['activity_24h']), 24)
        self.assertEqual(sum(b['activity_24h']), b['events_24h'])
        json.dumps(b, ensure_ascii=False)
        i = b['issues'][0]
        for k in ('id', 'key', 'title', 'type', 'project_id', 'repo', 'column', 'column_source', 'needs', 'ci_red',
                  'last_step', 'context', 'membership', 'state_guessed', 'workspaces', 'docs', 'archived', 'last_at',
                  'created_by', 'body', 'runs', 'priority', 'tags', 'parent_id', 'children', 'relations',
                  'approvals', 'run_requests', 'space', 'seq', 'space_aliases'):
            self.assertIn(k, i)
        w = i['workspaces'][0]
        for k in ('id', 'source', 'native_id', 'model', 'state', 'live', 'branch', 'worktree', 'open_url', 'progress',
                  'prs', 'report', 'last_at'):
            self.assertIn(k, w)
        p = b['projects'][0]
        for k in ('id', 'key', 'title', 'color', 'source', 'evidence', 'pinned', 'issue_count', 'repos', 'last_at',
                  'archived'):
            self.assertIn(k, p)
        self.assertTrue(p['color'].startswith('#'))

    def test_grouping_on_fixtures(self):
        b = self.build()
        bi = self.issue(b, X.B)
        self.assertEqual(bi['project_id'], 'p_ACME-1949')
        self.assertEqual(bi['column'], 'attention')
        self.assertEqual(bi['needs'], 'Please pick design A or B')
        self.assertEqual(bi['repo'], 'h5')
        self.assertEqual(bi['type'], 'bug')                            # fix/ branch
        self.assertEqual(bi['context'], {'used': 53000, 'window': 200000})
        prog = bi['workspaces'][0]['progress']
        self.assertEqual(prog['id'], 'page-b')
        self.assertEqual(prog['stale_prs'], [{'label': 'acme-backend#3078', 'url': PR_BE, 'state': 'MERGED'}])
        self.assertEqual(bi['last_step'], 'Pick a design')
        # root A (running) anchors a spawn project; child C joins it; Codex parent on C's branch joins C's issue
        ai = self.issue(b, X.A)
        self.assertEqual(ai['column'], 'running')
        ci = self.issue(b, X.C)
        self.assertEqual(ci['project_id'], ai['project_id'])
        self.assertEqual(self.issue(b, X.CODEX_PARENT)['id'], ci['id'])
        self.assertEqual(ci['column'], 'running')                      # the folded Codex thread runs
        # lone sessions stay in the inbox; D is archived by override
        di = self.issue(b, X.D)
        self.assertIsNone(di['project_id'])
        self.assertTrue(di['archived'])
        self.assertTrue(self.issue(b, X.F)['archived'])
        self.assertEqual(next(p for p in b['projects'] if p['id'] == 'p_ACME-1949')['title'], 'ACME-1949 welcome page')
        cli = self.issue(b, X.TCLI)
        self.assertEqual(cli['project_id'], 'p_HUB-12')
        self.assertTrue(cli['state_guessed'])

    def test_prs_agents_health(self):
        b = self.build()
        self.assertEqual([p['url'] for p in b['prs']], [PR])
        self.assertEqual(b['prs'][0]['owner']['native_id'], X.B)
        self.assertEqual(b['prs'][0]['issue_id'], self.issue(b, X.B)['id'])
        self.assertNotIn('https://github.com/ExampleOrg/acme-h5/pull/3000', self.gh.calls)   # MERGED in Desktop
        agents = {a['profile']: a for a in b['agents']}
        self.assertEqual(agents['opus']['running'], 1)                  # A (CLI agent has no model in fixtures)
        self.assertEqual(agents['codex']['running'], 1)
        self.assertEqual(agents['opus']['cap'], 1)
        sources = [h['source'] for h in b['health']]
        self.assertEqual(sources, ['desktop', 'claude-cli', 'codex', 'manual', 'progress', 'github'])

    def test_pr_cache_is_reused(self):
        self.build()
        n = len(self.gh.calls)
        self.build()
        self.assertEqual(len(self.gh.calls), n)                         # within the 90 s TTL, MERGED never again

    def test_events_only_from_diffs(self):
        b = self.build()
        self.assertEqual(b['events'], [])                               # a fresh store does not replay history
        self.gh.data[PR] = {**self.gh.data[PR], 'ci': {'pass': 6, 'fail': 1}}
        self.cfg['_now'] = X.NOW + 120                                  # past the PR cache TTL
        with open(os.path.join(self.root, 'repos/acme-h5/.claude/worktrees/welcome/.live-progress/progress.jsonl'),
                  'a', encoding='utf-8') as f:
            f.write(json.dumps({'ts': '2026-12-18T05:00:00Z', 'step': 'Go live', 'status': 'FAIL', 'text': 'Deploy failed'},
                               ensure_ascii=False) + '\n')
            f.write(json.dumps({'ts': '2026-12-18T05:01:00Z', 'step': 'Multi-currency', 'status': 'PASS', 'text': 'Multi-currency tests all pass',
                                'major': True}, ensure_ascii=False) + '\n')
        b = self.build()
        kinds = sorted(e['kind'] for e in b['events'])
        self.assertEqual(kinds, ['ci_red', 'major'])
        major = next(e for e in b['events'] if e['kind'] == 'major')
        self.assertEqual(major['text'], 'Breakthrough · Multi-currency tests all pass')
        self.assertTrue(major['major'])
        self.assertEqual(major['ref'], 'issue:' + self.issue(b, X.B)['id'])
        self.assertEqual(len(self.build()['events']), 2)               # unchanged snapshot: nothing new

    def test_run_failed_and_done(self):
        self.build()
        self.cfg['_now'] = X.NOW + 46 * 60                              # A's open turn is now treated as ended
        with open(os.path.join(self.root, 'repos/acme-h5/.claude/worktrees/welcome/.live-progress/progress.jsonl'),
                  'a', encoding='utf-8') as f:
            f.write(json.dumps({'ts': '2026-12-18T06:00:00Z', 'step': 'Go live', 'status': 'FAIL', 'text': 'x'}) + '\n')
        events = self.build()['events']
        kinds = sorted(e['kind'] for e in events)
        self.assertIn('turn_done', kinds)                               # a conversation ending a turn, not a run
        self.assertNotIn('run_done', kinds)
        self.assertIn('run_failed', kinds)
        # the end of a turn is worded as a turn: the task itself is not done
        done = next(e for e in events if e['kind'] == 'turn_done')
        self.assertTrue(done['text'].startswith('Turn finished · '), done['text'])

    def test_turn_events_recorded_with_the_old_wording_read_as_turns(self):
        from agent_hub import board as B
        from agent_hub import locale_zh_matchers as ZHM
        rows = [{'id': 4, 'kind': 'turn_done', 'text': 'Finished · Cart page'},
                {'id': 3, 'kind': 'turn_done', 'text': ZHM.TURN_DONE_OLD + 'Cart page'},
                {'id': 2, 'kind': 'turn_done', 'text': 'Turn finished · Cart page'},
                {'id': 1, 'kind': 'run_done', 'text': 'Finished · Cart page ($0.52)'},      # a hub run that finished
                {'id': 0, 'kind': 'needs_attention', 'text': 'Finished · not a turn event'}]
        out = B.turn_wording(rows)
        self.assertEqual([e['text'] for e in out],
                         ['Turn finished · Cart page', 'Turn finished · Cart page', 'Turn finished · Cart page',
                          'Finished · Cart page ($0.52)', 'Finished · not a turn event'])
        self.assertEqual(rows[0]['text'], 'Finished · Cart page')        # the stored rows are not changed

    def test_manual_fields_win(self):
        b = self.build()
        bi = self.issue(b, X.B)
        self.store.set_column(bi['id'], 'done')
        self.store.lock_membership('desktop:' + X.D, 'project:p_ACME-1949')
        self.store.set_project('p_ACME-1949', pinned=True)
        b = self.build()
        self.assertEqual((self.issue(b, X.B)['column'], self.issue(b, X.B)['column_source']), ('done', 'manual'))
        di = self.issue(b, X.D)
        self.assertEqual(di['project_id'], 'p_ACME-1949')
        self.assertEqual(di['membership']['source'], 'manual')
        self.assertTrue(next(p for p in b['projects'] if p['id'] == 'p_ACME-1949')['pinned'])

    def test_table_has_titles_only(self):
        out = board.table(self.build())
        self.assertIn('ACME-1949 welcome page', out)
        self.assertIn('Unsorted', out)
        self.assertNotIn(self.root, out)
        self.assertNotIn('PLACEHOLDER', out)

    def test_cache_only_mode_never_calls_gh(self):
        board.build(self.cfg, store=self.store, block_prs=None)
        self.assertEqual(self.gh.calls, [])


if __name__ == '__main__':
    unittest.main()
