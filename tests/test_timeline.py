"""The Timeline (agent_hub.timeline): what the board build records beyond its snapshot diff, the paging, what a row says
about its PR / approval / run, and GET /api/v2/events over HTTP."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402

from agent_hub import board  # noqa: E402
from agent_hub import timeline as TL  # noqa: E402
from agent_hub import today as TD  # noqa: E402
from agent_hub.store import Store  # noqa: E402

from . import test_today  # noqa: E402  (its classes stay in their module: importing the names would run them twice)

NOW = X.NOW
PR = 'https://github.com/ExampleOrg/acme-h5/pull/12'
issue, ws = test_today.issue, test_today.ws


def merged(iid='i_1', ago=600):
    from datetime import datetime, timezone
    return {'url': PR, 'repo': 'ExampleOrg/acme-h5', 'number': 12, 'title': 'EUR prices', 'state': 'MERGED', 'issue_id': iid,
            'merged_at': datetime.fromtimestamp(NOW - ago, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}


class Env(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def page(self, issues, **kw):
        return TL.page(self.store, {'issues': issues}, **kw)


class RecordTest(Env):
    def test_merges_moves_starts_and_progress_are_kept_once_at_their_own_time(self):
        claim = {'session': 's1', 'agent': 'codex', 'claimed_at': NOW - 900, 'updated_at': NOW - 60, 'text': 'running tests',
                 'progress': '72'}
        i = issue('i_1', claims=[claim])
        self.store.kv_set(TD.LOG_KEY, [{'ts': NOW - 500, 'kind': 'review', 'issue_id': 'i_1'},
                                       {'ts': NOW - 300, 'kind': 'done', 'issue_id': 'i_1'},
                                       {'ts': NOW - 300, 'kind': 'merged', 'issue_id': 'i_1', 'url': PR},
                                       {'ts': NOW - 200, 'kind': 'done', 'issue_id': 'i_gone'}])
        self.assertEqual(TL.record(self.store, [i], [merged()], NOW), 5)
        self.assertEqual(TL.record(self.store, [i], [merged()], NOW + 5), 0)     # the next build adds nothing
        got = [(e['kind'], e['ts']) for e in self.page([i])['events']]
        self.assertEqual(got, [('progress', NOW - 60), ('done', NOW - 300), ('review', NOW - 500), ('merged', NOW - 600),
                               ('start', NOW - 900)])
        # a new report is a new row; the same words again are not
        claim.update(updated_at=NOW - 10)
        self.assertEqual(TL.record(self.store, [i], [], NOW), 0)
        claim.update(progress='90')
        self.assertEqual(TL.record(self.store, [i], [], NOW), 1)

    def test_a_move_to_review_names_the_open_pr_only_when_this_build_saw_it(self):
        op = {'url': PR, 'repo': 'ExampleOrg/acme-h5', 'number': 12, 'state': 'OPEN'}
        i = issue('i_1', wss=[ws(prs=[op])])
        self.store.kv_set(TD.LOG_KEY, [{'ts': NOW - 5000, 'kind': 'review', 'issue_id': 'i_1'},
                                       {'ts': NOW, 'kind': 'review', 'issue_id': 'i_1'}])
        TL.record(self.store, [i], [], NOW)
        new, old = self.page([i])['events']
        self.assertEqual((new['pr']['number'], new['pr']['repo']), (12, 'ExampleOrg/acme-h5'))
        self.assertNotIn('pr', old)

    def test_the_board_payload_and_the_24_hour_count_leave_them_out(self):
        self.store.add_event('ci_red', 'issue:i_1', 'CI failed', dedupe='a', ts=NOW - 5)
        for n in range(60):
            self.store.add_event('progress', 'issue:i_1', 'Progress', dedupe=f'p{n}', ts=NOW - 1)
        self.assertEqual([e['kind'] for e in self.store.events()], ['ci_red'])
        self.assertEqual(self.store.activity_24h(NOW)[1], 1)


class PageTest(Env):
    def seed(self):
        for n in range(7):
            self.store.add_event('run_done', 'issue:i_1', 'Finished · one', dedupe=f'done|k|{n}', ts=NOW - n)
        self.store.add_event('ci_red', 'issue:i_2', 'CI failed · acme-h5#12', dedupe=f'ci|{PR}|1', ts=NOW - 3,
                             data={'ci': {'fail': 1, 'pass': 8, 'failed': ['lint']}})
        self.store.add_event('run_done', 'issue:i_1', 'Finished · run', dedupe='run|r_1|1|run_done', ts=NOW - 100)
        self.store.add_event('ci_red', 'issue:i_gone', 'CI failed', dedupe='ci|x|1', ts=NOW)
        return [issue('i_1', space='HUB', project_id='p_a'), issue('i_2', space='SHOP', project_id='p_b')]

    def test_pages_go_back_without_gaps_or_repeats(self):
        issues, seen, before, pages = self.seed(), [], '', 0
        while True:
            p = self.page(issues, before=before, limit=2)
            seen += [e['id'] for e in p['events']]
            pages += 1
            if not p['next']:
                break
            before = p['next']
        self.assertEqual((len(seen), len(set(seen)), pages), (9, 9, 5))
        times = [e['ts'] for e in self.page(issues)['events']]
        self.assertEqual(times, sorted(times, reverse=True))

    def test_kinds_and_scope(self):
        issues = self.seed()
        kinds = lambda **kw: [e['kind'] for e in self.page(issues, **kw)['events']]  # noqa: E731
        self.assertEqual(kinds(kinds=['turn_done']), ['turn_done'] * 7)          # stored as run_done, told apart by its key
        self.assertEqual(kinds(kinds=['run_done']), ['run_done'])
        self.assertEqual(kinds(space='SHOP'), ['ci_red'])
        self.assertEqual(kinds(project='p_b'), ['ci_red'])
        self.assertEqual(kinds(issue='i_2'), ['ci_red'])
        self.assertEqual(kinds(space='NONE'), [])
        self.assertEqual(TL.parse_kinds(' merged,ci_red ,'), ['merged', 'ci_red'])
        with self.assertRaises(ValueError):
            TL.parse_kinds('merged,nope')
        with self.assertRaises(ValueError):
            self.page(issues, before='soon')

    def test_turns_stored_with_the_old_words_read_as_turns(self):
        self.assertEqual({e['text'] for e in self.page(self.seed(), kinds=['turn_done'])['events']}, {'Turn finished · one'})

    def test_a_row_says_what_it_is_about(self):
        st, i = self.store, issue('i_1')
        st.pr_put(PR, {'title': 'EUR prices'})
        st.db.execute("INSERT INTO approval(id, tool, summary, state) VALUES ('ap_1', 'Bash', 'pnpm test', 'pending')")
        st.db.execute("INSERT INTO run_request(id, issue_id, profile) VALUES ('rq_1', 'i_1', 'opus')")
        add = lambda kind, dedupe, text='x', **kw: st.add_event(kind, 'issue:i_1', text, dedupe=dedupe, ts=NOW, **kw)  # noqa: E731
        add('ci_red', f'ci|{PR}|1', data={'ci': {'fail': 1, 'pass': 8, 'failed': ['lint']}})
        add('pr_ready', f'ready|{PR}|1')
        add('needs_attention', 'approval|ap_1')
        add('needs_attention', 'runreq|rq_1')
        add('needs_attention', 'na|k|1', data={'detail': 'which colour?'})
        add('major', 'run|r_1|1|start', 'Started · one (Opus)', major=True)
        add('major', 'major|k', 'Breakthrough · all currencies pass', major=True)
        add('run_failed', 'fail|/tmp/x|2026-12-20T06:39:22Z|tests | unit')
        rows = [{k: v for k, v in e.items() if k not in ('id', 'ts', 'issue_id', 'text')} for e in self.page([i])['events']][::-1]
        pr = {'url': PR, 'repo': 'ExampleOrg/acme-h5', 'number': 12, 'title': 'EUR prices'}
        self.assertEqual(rows, [
            {'kind': 'ci_red', 'pr': pr, 'ci': {'fail': 1, 'pass': 8, 'failed': ['lint']}},
            {'kind': 'pr_ready', 'pr': pr},
            {'kind': 'needs_attention', 'wants': {'kind': 'approval', 'tool': 'Bash', 'summary': 'pnpm test'}},
            {'kind': 'needs_attention', 'wants': {'kind': 'dispatch', 'tool': '', 'summary': 'opus'}},
            {'kind': 'needs_attention', 'detail': 'which colour?'},
            {'kind': 'start', 'by': '', 'claimed': False},
            {'kind': 'major', 'detail': 'all currencies pass'},
            {'kind': 'run_failed', 'detail': 'tests | unit'},
        ])


class BuildTest(test_today.Env):
    def test_the_board_build_keeps_a_red_pr_with_its_failed_checks(self):
        url, state = {}, {'fail': 0}

        def fetch(u):
            url.setdefault('u', u)
            return {'url': u, 'number': 7, 'title': 't', 'state': 'OPEN', 'draft': False, 'review': '', 'merge_state': '',
                    'branch': 'b', 'updated_at': '', 'ci': {'pass': 8, 'fail': state['fail'], 'pending': 0,
                                                            **({'failed': ['lint']} if state['fail'] else {})}}
        board.set_pr_fetcher(fetch)
        board.build(self.cfg, store=self.store, block_prs=True)
        state['fail'] = 1
        b = board.build({**self.cfg, '_now': NOW + 600}, store=self.store, block_prs=True)
        red = TL.page(self.store, b, kinds=['ci_red'])['events']
        self.assertTrue(red)
        self.assertEqual(red[0]['ci'], {'fail': 1, 'pass': 8, 'failed': ['lint']})
        self.assertEqual(red[0]['pr']['number'], int(red[0]['pr']['url'].rsplit('/', 1)[1]))


class HttpTest(unittest.TestCase):
    ENV = test_today.HttpTest.ENV
    setUpClass = classmethod(test_today.HttpTest.setUpClass.__func__)
    tearDownClass = classmethod(test_today.HttpTest.tearDownClass.__func__)
    req = test_today.HttpTest.req

    def test_route(self):
        status, body = self.req('GET', '/api/v2/events?kinds=merged,done&limit=5')
        self.assertEqual((status, sorted(body)), (200, ['events', 'next']))
        for bad in ('kinds=nope', 'limit=many', 'before=soon'):
            status, body = self.req('GET', '/api/v2/events?' + bad)
            self.assertEqual(status, 400, bad)
            self.assertTrue(body.get('error'))


if __name__ == '__main__':
    unittest.main()
