"""The Today page (agent_hub.today): the maybe-stuck flag with a fake clock, seen_at, the done log the board build
keeps, the aggregation, today's spend, the PR additions the PRs page reads, and the two routes over HTTP."""
import http.client
import json
import os
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402

from agent_hub import board, chat, config, runs  # noqa: E402
from agent_hub import today as T  # noqa: E402
from agent_hub.store import Store  # noqa: E402

from .test_legacy_fixture import free_ports  # noqa: E402

NOW = X.NOW
PR = 'https://github.com/ExampleOrg/acme-h5/pull/12'


def ws(state='running', ago_min=0, **kw):
    return {'id': 'w_1', 'source': 'desktop', 'native_id': 'local_1', 'title': 'one', 'model': 'Opus 5.5',
            'vendor': 'claude', 'state': state, 'live': state in ('running', 'waiting'), 'last_at': NOW - ago_min * 60,
            'prs': [], **kw}


def issue(iid='i_1', column='running', wss=None, **kw):
    return {'id': iid, 'key': '', 'space': 'HUB', 'seq': int(iid[2:]) if iid[2:].isdigit() else 1, 'title': 'Task ' + iid,
            'column': column, 'archived': False, 'needs': '', 'ci_red': False, 'last_step': '', 'claims': [],
            'approvals': [], 'run_requests': [], 'workspaces': [ws()] if wss is None else wss, **kw}


class StuckTest(unittest.TestCase):
    def test_running_and_quiet_past_the_limit_is_stuck(self):
        self.assertEqual(T.stuck_for(issue(wss=[ws(ago_min=42)]), NOW, 30), 42)
        self.assertEqual(T.stuck_for(issue(wss=[ws(ago_min=30)]), NOW, 30), 30)
        self.assertIsNone(T.stuck_for(issue(wss=[ws(ago_min=29)]), NOW, 30))

    def test_only_in_progress_with_a_running_session(self):
        quiet = [ws(ago_min=90)]
        self.assertIsNone(T.stuck_for(issue(column='attention', wss=quiet), NOW, 30))
        self.assertIsNone(T.stuck_for(issue(column='review', wss=quiet), NOW, 30))
        self.assertIsNone(T.stuck_for(issue(archived=True, wss=quiet), NOW, 30))
        # In progress between turns (idle, not running): the agent ended its turn, nothing is stuck
        self.assertIsNone(T.stuck_for(issue(wss=[ws('idle', ago_min=90)]), NOW, 30))
        self.assertIsNone(T.stuck_for(issue(wss=[]), NOW, 30))

    def test_any_workspace_with_activity_keeps_the_task_alive(self):
        self.assertIsNone(T.stuck_for(issue(wss=[ws(ago_min=90), ws('idle', ago_min=2)]), NOW, 30))

    def test_limit_comes_from_config(self):
        self.assertEqual(T.stuck_minutes({}), 30)
        self.assertEqual(T.stuck_minutes({'board': {'stuck_minutes': 10}}), 10)
        for bad in (0, -5, True, '10', None):
            self.assertEqual(T.stuck_minutes({'board': {'stuck_minutes': bad}}), 30, bad)
        with open(os.path.join(X.REPO, 'config', 'defaults.json'), encoding='utf-8') as fh:
            self.assertEqual(json.load(fh)['board']['stuck_minutes'], 30)

    def test_mark_stuck_sets_the_flag_only_on_stuck_tasks(self):
        a, b = issue('i_1', wss=[ws(ago_min=42)]), issue('i_2', wss=[ws(ago_min=5)])
        T.mark_stuck([a, b], NOW, {'board': {'stuck_minutes': 30}})
        self.assertEqual((a.get('stuck'), a.get('stuck_min')), (True, 42))
        self.assertNotIn('stuck', b)
        self.assertNotIn('stuck_min', b)


class Env(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))
        board.set_pr_fetcher(lambda u: None)

    def tearDown(self):
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.store.close()
        self.tmp.cleanup()


class BoardStuckTest(Env):
    def at(self, minutes, **cfg):
        return board.build({**self.cfg, '_now': NOW + minutes * 60, **cfg}, store=self.store, block_prs=True)

    def test_the_board_flags_a_quiet_running_task_with_a_fake_clock(self):
        b = self.at(0)
        self.assertFalse([i for i in b['issues'] if i.get('stuck')])
        b = self.at(40)
        stuck = [i for i in b['issues'] if i.get('stuck')]
        self.assertTrue(stuck)
        for i in stuck:
            self.assertEqual(i['column'], 'running')
            self.assertTrue(any(w['state'] == 'running' for w in i['workspaces']))
            self.assertGreaterEqual(i['stuck_min'], 30)
            self.assertEqual(i['stuck_min'], int((b['now'] - max(w['last_at'] for w in i['workspaces'])) / 60))
        # a higher limit in config: the same board has no stuck task
        self.assertFalse([i for i in self.at(40, board={'stuck_minutes': 120})['issues'] if i.get('stuck')])


class SeenTest(Env):
    def test_never_marked_then_marked(self):
        self.assertIsNone(T.seen_at(self.store))
        out = T.build({'issues': []}, self.store, now=NOW)
        self.assertIsNone(out['seen_at'])
        self.assertEqual(out['since'], NOW - 86400)              # never marked: the last 24 hours
        self.assertEqual(T.mark_seen(self.store, NOW - 600), NOW - 600)
        out = T.build({'issues': []}, self.store, now=NOW)
        self.assertEqual((out['seen_at'], out['since']), (NOW - 600, NOW - 600))
        # reading the page never moves it; an explicit since wins for this one read
        self.assertEqual(T.build({'issues': []}, self.store, since=NOW - 7200, now=NOW + 60)['since'], NOW - 7200)
        self.assertEqual(T.seen_at(self.store), NOW - 600)

    def test_marking_reads_every_notification_and_bumps_the_board(self):
        self.store.add_event('ci_red', 'issue:i_1', 'CI failed', dedupe='a', ts=NOW)
        self.store.add_event('run_done', 'issue:i_1', 'Finished', dedupe='b', ts=NOW)
        gen = self.store.write_gen()
        T.mark_seen(self.store, NOW)
        self.assertTrue(all(e['seen'] for e in self.store.events()))
        self.assertGreater(self.store.write_gen(), gen)


def snap(prs=None):
    return {'state': 'idle', 'prs': prs or {}}


class ObserveTest(Env):
    def log(self):
        return self.store.kv_get(T.LOG_KEY, [])

    def test_first_build_logs_nothing_then_moves_are_logged(self):
        a = issue('i_1', column='running')
        T.observe(self.store, {}, {}, [a], {}, NOW)
        self.assertEqual(self.log(), [])
        a['column'] = 'review'
        T.observe(self.store, {}, {}, [a], {}, NOW + 10)
        a['column'] = 'done'
        T.observe(self.store, {}, {}, [a], {}, NOW + 20)
        T.observe(self.store, {}, {}, [a], {}, NOW + 30)          # nothing moved: nothing new
        self.assertEqual([(e['kind'], e['issue_id'], e['ts']) for e in self.log()],
                         [('review', 'i_1', NOW + 10), ('done', 'i_1', NOW + 20)])

    def test_moves_that_do_not_count(self):
        a, new = issue('i_1', column='review'), issue('i_2', column='done')
        T.observe(self.store, {}, {}, [a], {}, NOW)
        a['column'] = 'running'                                   # back to work
        T.observe(self.store, {}, {}, [a, new], {}, NOW + 10)     # i_2 is new on the board, already done
        a['column'] = 'attention'
        T.observe(self.store, {}, {}, [a, new], {}, NOW + 20)
        gone = issue('i_3', column='running', archived=True)
        T.observe(self.store, {}, {}, [a, new, gone], {}, NOW + 30)
        gone['column'] = 'done'                                   # an archived task ageing into Done
        T.observe(self.store, {}, {}, [a, new, gone], {}, NOW + 40)
        self.assertEqual(self.log(), [])

    def test_a_pr_going_from_open_to_merged_is_logged_once(self):
        prev = {'desktop:a': {'snapshot': snap({PR: {'state': 'OPEN'}})},
                'codex:b': {'snapshot': snap({PR: {'state': 'OPEN'}})}}
        cur = {'desktop:a': snap({PR: {'state': 'MERGED'}}), 'codex:b': snap({PR: {'state': 'MERGED'}}),
               'desktop:new': snap({PR: {'state': 'MERGED'}})}    # a workspace seen for the first time says nothing
        of = {'desktop:a': 'i_1', 'codex:b': 'i_1', 'desktop:new': 'i_9'}
        T.observe(self.store, prev, cur, [issue('i_1')], of, NOW)
        T.observe(self.store, prev, cur, [issue('i_1')], of, NOW + 5)     # the same diff again (two processes)
        self.assertEqual(self.log(), [{'ts': NOW, 'kind': 'merged', 'issue_id': 'i_1', 'url': PR}])
        # merged before it was first seen, or closed without a merge: not logged
        T.observe(self.store, {'x:1': {'snapshot': snap({'u2': {'state': 'MERGED'}})},
                               'x:2': {'snapshot': snap({'u3': {'state': 'OPEN'}})}},
                  {'x:1': snap({'u2': {'state': 'MERGED'}}), 'x:2': snap({'u3': {'state': 'CLOSED'}})},
                  [issue('i_1')], {'x:1': 'i_1', 'x:2': 'i_1'}, NOW + 9)
        self.assertEqual(len(self.log()), 1)

    def test_the_log_forgets_after_a_week(self):
        a = issue('i_1', column='running')
        T.observe(self.store, {}, {}, [a], {}, NOW)
        a['column'] = 'done'
        T.observe(self.store, {}, {}, [a], {}, NOW + 1)
        b = issue('i_2', column='running')
        T.observe(self.store, {}, {}, [a, b], {}, NOW + 8 * 86400)
        b['column'] = 'review'
        T.observe(self.store, {}, {}, [a, b], {}, NOW + 8 * 86400 + 1)
        self.assertEqual([e['issue_id'] for e in self.log()], ['i_2'])

    def test_the_board_build_keeps_the_log(self):
        cfg = dict(self.cfg)
        b = board.build(cfg, store=self.store, block_prs=True)
        self.assertEqual(self.log(), [])
        moved = next(i for i in b['issues'] if i['column'] == 'running' and not i['archived'])
        self.store.set_column(moved['id'], 'done')                 # the user drags it to Done
        board.build(cfg, store=self.store, block_prs=True)
        self.assertEqual([(e['kind'], e['issue_id']) for e in self.log()], [('done', moved['id'])])
        out = T.build(board.build(cfg, store=self.store, block_prs=True), self.store, cfg, since=NOW - 60)
        self.assertEqual([(d['kind'], d['issue_id']) for d in out['done']], [('done', moved['id'])])


class AggregateTest(Env):
    def setUp(self):
        super().setUp()
        open_pr = {'url': PR, 'repo': 'ExampleOrg/acme-h5', 'number': 12, 'state': 'OPEN',
                   'ci': {'pass': 8, 'fail': 1, 'pending': 0, 'failed': ['lint']}}
        ok_pr = {'url': PR[:-2] + '9', 'repo': 'ExampleOrg/acme-h5', 'number': 9, 'state': 'OPEN', 'ci': {'pass': 9}}
        self.issues = [
            issue('i_1', column='attention', needs='Waiting for your approval: Bash pnpm db:migrate',
                  approvals=[{'id': 'ap_1', 'tool': 'Bash', 'summary': 'pnpm db:migrate', 'state': 'pending'}]),
            issue('i_2', column='attention', ci_red=True, wss=[ws('idle', prs=[open_pr])]),
            issue('i_3', column='running', wss=[ws(ago_min=42)], stuck=True, stuck_min=42),
            issue('i_4', column='attention', needs='Pick design A or B', wss=[ws('waiting')]),
            issue('i_5', column='attention', run_requests=[{'id': 'rq_1', 'profile': 'opus', 'state': 'pending'}]),
            issue('i_6', column='running', wss=[ws(ago_min=4, model='Fable 5.2')], last_step='Step from the page',
                  claims=[{'text': 'Running the tests', 'progress': '72', 'updated_at': NOW - 240, 'live': True},
                          {'text': 'Older', 'progress': '10', 'updated_at': NOW - 900, 'live': True}]),
            issue('i_7', column='running', wss=[ws(ago_min=11, model='', vendor='gemini')], last_step='Reading'),
            issue('i_8', column='running', wss=[ws('idle', ago_min=50)]),          # between turns: not running
            issue('i_9', column='done', wss=[ws('done', ago_min=200)]),
            issue('i_10', column='review', wss=[ws('idle', ago_min=300, prs=[ok_pr])]),
            issue('i_11', column='done', wss=[ws('done', ago_min=100, prs=[{**ok_pr, 'url': PR[:-2] + '7', 'number': 7,
                                                                            'state': 'MERGED'}])]),
            issue('i_12', column='running', wss=[ws('idle', ago_min=20)]),         # entered review, then went back
            issue('i_13', column='attention', archived=True, needs='old', wss=[ws('waiting')]),
            issue('i_14', column='done', space='SHOP', wss=[ws('done', ago_min=30)]),
        ]
        self.store.kv_set(T.LOG_KEY, [
            {'ts': NOW - 7200, 'kind': 'merged', 'issue_id': 'i_11', 'url': PR[:-2] + '7'},
            {'ts': NOW - 7100, 'kind': 'done', 'issue_id': 'i_11'},            # folded into its merge
            {'ts': NOW - 10800, 'kind': 'done', 'issue_id': 'i_9'},
            {'ts': NOW - 18000, 'kind': 'review', 'issue_id': 'i_10'},
            {'ts': NOW - 20000, 'kind': 'review', 'issue_id': 'i_10'},         # an older entry of the same move
            {'ts': NOW - 3600, 'kind': 'review', 'issue_id': 'i_12'},          # no longer in review
            {'ts': NOW - 90000, 'kind': 'done', 'issue_id': 'i_9'},            # before since
            {'ts': NOW - 1800, 'kind': 'done', 'issue_id': 'i_14'},
            {'ts': NOW - 60, 'kind': 'done', 'issue_id': 'i_gone'},            # not on the board any more
        ])

    def today(self, **kw):
        return T.build({'issues': self.issues}, self.store, since=NOW - 86400, now=NOW, **kw)

    def test_needs_you_lists_approvals_questions_failed_ci_and_stuck_in_that_order(self):
        t = self.today()
        self.assertEqual([(n['kind'], n['issue_id']) for n in t['needs']],
                         [('approval', 'i_1'), ('dispatch', 'i_5'), ('question', 'i_4'), ('ci_failed', 'i_2'),
                          ('stuck', 'i_3')])
        by = {n['kind']: n for n in t['needs']}
        self.assertEqual((by['approval']['key'], by['approval']['tool'], by['approval']['summary']),
                         ('HUB-1', 'Bash', 'pnpm db:migrate'))
        self.assertEqual(by['dispatch']['profile'], 'opus')
        self.assertEqual(by['question']['text'], 'Pick design A or B')
        self.assertEqual((by['ci_failed']['pr'], by['ci_failed']['failed'], by['ci_failed']['fail']),
                         ({'url': PR, 'repo': 'ExampleOrg/acme-h5', 'number': 12}, ['lint'], 1))
        self.assertEqual(by['stuck']['minutes'], 42)

    def test_done_is_merged_moved_to_done_and_entered_review_since_the_time_given(self):
        t = self.today()
        self.assertEqual([(d['kind'], d['issue_id'], d['at']) for d in t['done']],
                         [('done', 'i_14', NOW - 1800), ('merged', 'i_11', NOW - 7200), ('done', 'i_9', NOW - 10800),
                          ('review', 'i_10', NOW - 18000)])
        by = {d['issue_id']: d for d in t['done']}
        self.assertEqual(by['i_11']['pr']['number'], 7)
        self.assertEqual(by['i_10']['pr']['number'], 9)             # the PR it waits on
        self.assertNotIn('pr', by['i_9'])
        self.assertEqual([d['issue_id'] for d in T.build({'issues': self.issues}, self.store, since=NOW - 9000,
                                                         now=NOW)['done']], ['i_14', 'i_11'])

    def test_running_is_a_running_session_that_is_not_stuck(self):
        t = self.today()
        self.assertEqual([r['issue_id'] for r in t['running']], ['i_6', 'i_7'])
        a, b = t['running']
        self.assertEqual((a['key'], a['vendor'], a['model'], a['progress'], a['status'], a['last_at']),
                         ('HUB-6', 'claude', 'Fable 5.2', '72', 'Running the tests', NOW - 240))
        self.assertEqual((b['vendor'], b['model'], b['progress'], b['status']), ('gemini', '', None, 'Reading'))

    def test_counts_keep_stuck_apart_from_needs(self):
        self.assertEqual(self.today()['counts'], {'needs': 4, 'running': 2, 'done': 4, 'stuck': 1, 'spend_usd': 0.0})

    def test_one_project(self):
        t = self.today(space='SHOP')
        self.assertEqual(([d['issue_id'] for d in t['done']], t['needs'], t['running']), (['i_14'], [], []))


class SpendTest(Env):
    def setUp(self):
        super().setUp()
        runs.ensure(self.store)
        chat.ensure(self.store)
        self.day = T.day_start(NOW)

    def run_row(self, rid, cost, created, model='claude-opus-5-5', executor='claude'):
        self.store.db.execute('INSERT INTO run (id, cost_usd, state, executor, model, created_at) VALUES (?,?,?,?,?,?)',
                              (rid, cost, 'running', executor, model, created))

    def chat_row(self, cid, cost, created, model='gpt-6.3-astra', executor='codex'):
        self.store.db.execute('INSERT INTO chat (id, executor, model, cost_usd, state, created_at) VALUES (?,?,?,?,?,?)',
                              (cid, executor, model, cost, 'idle', created))

    def test_today_is_what_was_spent_since_the_local_day_began(self):
        self.run_row('r_old', 1.0, self.day - 3600)                 # started yesterday, $1.00 by midnight
        self.chat_row('c_old', 0.5, self.day - 7200)
        T.observe(self.store, {}, {}, [], {}, self.day + 5)        # the first board build of the day
        self.assertEqual(T.spend(self.store, self.day + 10), {'total_usd': 0.0, 'by': []})
        self.store.db.execute("UPDATE run SET cost_usd=1.5 WHERE id='r_old'")
        self.run_row('r_new', 2.0, self.day + 60)                   # started today
        self.run_row('r_sonnet', 0.25, self.day + 90, model='claude-sonnet-5-5')
        self.chat_row('c_new', 1.2, self.day + 120)
        self.chat_row('c_free', 0, self.day + 130)
        self.assertEqual(T.spend(self.store, self.day + 3600),
                         {'total_usd': 3.95, 'by': [{'vendor': 'claude', 'label': 'Opus', 'usd': 2.5},
                                                    {'vendor': 'openai', 'label': 'Codex', 'usd': 1.2},
                                                    {'vendor': 'claude', 'label': 'Sonnet', 'usd': 0.25}]})
        self.assertNotIn('hours', T.spend(self.store, self.day + 3600))      # no per-hour split in this build

    def test_a_new_day_starts_from_zero(self):
        self.run_row('r_1', 2.0, self.day + 60)
        self.assertEqual(T.spend(self.store, self.day + 3600)['total_usd'], 2.0)
        self.assertEqual(T.spend(self.store, self.day + 86400 + 3600)['total_usd'], 0.0)

    def test_no_run_or_chat_table_is_no_spend(self):
        st = Store(os.path.join(self.tmp.name, 'empty.db'))
        try:
            self.assertEqual(T.spend(st, NOW), {'total_usd': 0.0, 'by': []})
        finally:
            st.close()

    def test_agent_label(self):
        self.assertEqual(T.agent_label('claude', 'claude-opus-5-5'), ('claude', 'Opus'))
        self.assertEqual(T.agent_label('claude', ''), ('claude', 'Claude'))
        self.assertEqual(T.agent_label('codex', 'gpt-6.3-astra'), ('openai', 'Codex'))
        self.assertEqual(T.agent_label('gemini', 'gemini-3'), ('gemini', 'Gemini'))
        self.assertEqual(T.agent_label('', 'claude-haiku-5-5'), ('claude', 'Haiku'))


class PrPayloadTest(Env):
    def test_ci_counts_name_the_failed_checks(self):
        ci = board.ci_counts([
            {'name': 'lint', 'conclusion': 'FAILURE', 'detailsUrl': 'https://github.com/ExampleOrg/acme-h5/runs/1'},
            {'name': 'lint', 'conclusion': 'FAILURE'}, {'context': 'deploy', 'state': 'ERROR', 'targetUrl': 'javascript:1'},
            {'name': 'unit', 'conclusion': 'SUCCESS'}, {'name': 'e2e', 'status': 'IN_PROGRESS'},
            {'name': 'docs', 'conclusion': 'SKIPPED'}])
        self.assertEqual(ci, {'pass': 1, 'fail': 3, 'pending': 1, 'skipped': 1, 'failed': ['lint', 'deploy'],
                              'log_url': 'https://github.com/ExampleOrg/acme-h5/runs/1'})
        self.assertEqual(board.ci_counts([{'name': 'unit', 'conclusion': 'SUCCESS'}]),
                         {'pass': 1, 'fail': 0, 'pending': 0, 'skipped': 0})

    def test_recently_merged_keeps_the_last_seven_days_newest_first(self):
        def pr(n, state, **kw):
            return {'url': f'https://github.com/ExampleOrg/acme-h5/pull/{n}', 'repo': 'ExampleOrg/acme-h5', 'number': n,
                    'title': f'PR {n}', 'state': state, 'updated_at': '', **kw}
        iso = lambda ago: time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(NOW - ago))   # noqa: E731
        issues = [issue('i_1', wss=[ws(prs=[pr(1, 'MERGED', merged_at=iso(7200)), pr(2, 'OPEN', updated_at=iso(60)),
                                            pr(3, 'MERGED', updated_at=iso(3600)), pr(4, 'MERGED', merged_at=iso(8 * 86400)),
                                            pr(5, 'MERGED'), pr(6, 'CLOSED', updated_at=iso(60))])]),
                  issue('i_2', wss=[ws(prs=[pr(1, 'MERGED', merged_at=iso(7200))])])]
        out = board.recently_merged(issues, NOW)
        self.assertEqual([(p['number'], p['issue_id']) for p in out], [(3, 'i_1'), (1, 'i_1')])
        self.assertEqual(out[0]['merged_at'], iso(3600))            # an older cache entry: the time it was last read
        self.assertEqual(out[0]['owner'], {'title': 'one', 'model': 'Opus 5.5', 'native_id': 'local_1', 'vendor': 'claude'})

    def test_the_board_carries_merged_prs(self):
        b = board.build(self.cfg, store=self.store, block_prs=True)
        self.assertEqual(b['merged_prs'], [])


class HttpTest(unittest.TestCase):
    ENV = ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')

    @classmethod
    def setUpClass(cls):
        from agent_hub.server.run import make_servers
        cls.saved = {k: os.environ.get(k) for k in cls.ENV}
        cls.tmp = tempfile.TemporaryDirectory()
        cfg, _ = X.make_env(cls.tmp.name)
        cfg.pop('_now')                       # the server's own clock
        data = cfg.pop('data_dir')
        os.makedirs(data, exist_ok=True)
        with open(os.path.join(data, 'config.json'), 'w', encoding='utf-8') as f:
            json.dump(cfg, f, ensure_ascii=False)
        cls.app, cls.content = free_ports(2)
        os.environ.update(AGENT_HUB_DATA=data, AGENT_HUB_PORT=str(cls.app), AGENT_HUB_CONTENT_PORT=str(cls.content))
        config.reset()
        board.set_pr_fetcher(lambda u: None)
        cls.servers = make_servers(config.get())
        for s in cls.servers:
            threading.Thread(target=s.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        for s in cls.servers:
            s.shutdown()
            s.server_close()
        board.set_pr_fetcher(board.gh_fetch_pr)
        for k, v in cls.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        config.reset()
        cls.tmp.cleanup()

    def req(self, method, path, headers=None):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=10)
        h = {'Host': f'127.0.0.1:{self.app}', **(headers or {})}
        c.request(method, path, body=b'{}' if method == 'POST' else None,
                  headers={**h, **({'Content-Type': 'application/json'} if method == 'POST' else {})})
        r = c.getresponse()
        body = json.loads(r.read() or b'{}')
        c.close()
        return r.status, body

    def test_read_mark_seen_read(self):
        st, t = self.req('GET', '/api/v2/today')
        self.assertEqual(st, 200)
        self.assertEqual(set(t), {'now', 'seen_at', 'since', 'counts', 'needs', 'done', 'running', 'spend'})
        self.assertEqual(set(t['counts']), {'needs', 'running', 'done', 'stuck', 'spend_usd'})
        self.assertIsNone(t['seen_at'])
        self.assertEqual(set(t['spend']), {'total_usd', 'by'})
        for n in t['needs']:
            self.assertIn(n['kind'], ('approval', 'dispatch', 'question', 'ci_failed', 'stuck'))
            self.assertTrue(n['issue_id'])
        # opening the page did not move seen_at
        self.assertIsNone(self.req('GET', '/api/v2/today')[1]['seen_at'])
        before = time.time()
        st, r = self.req('POST', '/api/v2/today/seen', {'X-Agent-Hub': '1'})
        self.assertEqual((st, r['ok']), (200, True))
        self.assertGreaterEqual(r['seen_at'], before - 1)
        t = self.req('GET', '/api/v2/today')[1]
        self.assertEqual((t['seen_at'], t['since']), (r['seen_at'], r['seen_at']))
        self.assertEqual(self.req('GET', '/api/v2/today?since=100&space=NOPE')[1]['since'], 100)

    def test_bad_input_and_write_rules(self):
        for bad in ('abc', '-5', 'nan', 'inf'):
            st, r = self.req('GET', '/api/v2/today?since=' + bad)
            self.assertEqual((st, r['ok']), (400, False), bad)
        self.assertEqual(self.req('POST', '/api/v2/today/seen')[0], 403)                 # no X-Agent-Hub
        self.assertEqual(self.req('POST', '/api/v2/today/seen', {'X-Agent-Hub': '1',
                                                                 'Origin': 'http://evil.example'})[0], 403)


if __name__ == '__main__':
    unittest.main()
