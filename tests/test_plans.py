"""Split a requirement into tasks and work them off (agent_hub.plans)."""
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
import dispatchfix as X  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import plans as P  # noqa: E402
from agent_hub import runs as R  # noqa: E402

PR = 'https://github.com/acme/agent-hub/pull/'


def raw(i, deps=(), **kw):
    return {'id': i, 'category': 'backend', 'title': 'Task ' + i, 'body': 'Do ' + i, 'done_when': 'tests of ' + i, 'repo': 'agent-hub',
            'agent': 'opus', 'budget_usd': 2, 'depends_on': list(deps), **kw}


THREE = {'tasks': [raw('c', ['a', 'b']), raw('a'), raw('b', ['a'])]}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(self.env.close)
        self.st, self.cfg = self.env.store, D._load_cfg()
        self.pid = self.st.create_project('Coupons in the cart')
        self.board = {'projects': [{'id': self.pid, 'title': 'Coupons in the cart'}], 'issues': []}
        P._ready.clear()
        kick = mock.patch.object(P, '_kick', lambda cfg, store, i: P.tick(cfg, store, only=i, look=False))
        kick.start()
        self.addCleanup(kick.stop)

    def split(self, profile='opus', **ctl):
        self.env.set_ctl(**{'plan': THREE, **ctl})
        p = P.split(self.cfg, self.st, self.board, self.pid, 'Pay with a coupon', ['agent-hub'], profile)
        return X.wait_for(lambda: (lambda q: q if q['state'] != 'splitting' else None)(P.get(self.st, p['id'])), tick=False)

    def view(self, p):
        return P.view(self.cfg, self.st, P.get(self.st, p['id']))

    def at(self, p):
        return {t['title'][-1]: t['status'] for t in self.view(p)['tasks']}


class SplitTest(Base):
    def test_the_agent_only_reads_and_its_answer_is_put_in_order(self):
        p = self.split()
        self.assertEqual((p['state'], p['cost_usd'], p['progress']['files']), ('ready', 0.3, {'agent-hub': 1}))
        self.assertEqual([(t['title'], len(t['deps'])) for t in p['tasks']], [('Task a', 0), ('Task b', 1), ('Task c', 2)])
        call = self.env.calls()[0]
        self.assertEqual(call['argv'][call['argv'].index('--tools') + 1], 'Read,Grep,Glob')
        self.assertIn('--max-budget-usd', call['argv'])
        self.assertIn('Pay with a coupon', call['stdin'])
        self.assertEqual(R.all_runs(self.st), [])                                 # nothing on the board changed
        self.assertFalse(self.st.db.execute("SELECT 1 FROM issue WHERE title LIKE 'Task %'").fetchone())

    def test_codex_can_split_too(self):
        p = self.split('codex')
        self.assertEqual((p['state'], len(p['tasks'])), ('ready', 3))
        argv = self.env.calls()[0]['argv']
        self.assertEqual(argv[argv.index('-s') + 1], 'read-only')

    def test_a_failed_split_says_why_and_can_be_done_again(self):
        self.assertIn('$1', self.split(mode='budget')['error'])
        self.assertEqual(self.split('codex', mode='fail')['error'], 'model refused')
        self.assertEqual(self.split()['state'], 'ready')

    def test_circles_unknown_names_and_silly_budgets_are_put_right(self):
        t = P.clean({'tasks': [raw('a', ['b']), raw('b', ['a', 'zz', 'b']), raw('c', repo='nope', agent='nope', budget_usd=900)]}, self.cfg, ['agent-hub'])
        by = {x['title']: x for x in t}
        self.assertEqual(sum(len(x['deps']) for x in t), 1)
        self.assertEqual((by['Task c']['repo'], by['Task c']['profile'], by['Task c']['budget_usd']), ('agent-hub', 'sonnet', 20.0))

    def test_cancel_stops_the_agent(self):
        self.env.set_ctl(plan=THREE, wait_file=self.env.wait_path())
        p = P.split(self.cfg, self.st, self.board, self.pid, 'x', ['agent-hub'], 'opus')
        pid = X.wait_for(lambda: P.get(self.st, p['id'])['pid'], tick=False)
        P.drop(self.cfg, self.st, p['id'])
        X.wait_for(lambda: not X.pid_alive(pid), tick=False)
        self.assertIsNone(P.of_project(self.st, self.pid))


class EditTest(Base):
    def test_changes_are_checked(self):
        p = self.split()
        ts = self.view(p)['tasks']
        ts[0]['deps'] = [ts[2]['id']]
        for bad in (ts, [], [{**ts[1], 'deps': ['gone']}], [{**ts[0], 'deps': [], 'title': ' '}], [{**ts[0], 'deps': [], 'budget_usd': None}],
                    [{**ts[0], 'deps': [], 'repo': 'nope'}]):
            with self.assertRaises((P.PlanError, D.DispatchError)):
                P.patch(self.cfg, self.st, p['id'], {'tasks': bad})
        P.patch(self.cfg, self.st, p['id'], {'tasks': [{**ts[1], 'deps': [], 'title': 'Only this'}], 'par': 1, 'start_when': 'done'})
        v = self.view(p)
        self.assertEqual(([t['title'] for t in v['tasks']], v['par'], v['start_when'], v['cap_usd']), (['Only this'], 1, 'done', 2.0))

    def test_saved_as_to_dos_nothing_starts(self):
        p = self.split()
        P.save(self.cfg, self.st, p['id'])
        rows = self.st.db.execute("SELECT title, project_id, category, body FROM issue WHERE title LIKE 'Task %'").fetchall()
        self.assertEqual([(r['title'], r['project_id'], r['category']) for r in rows], [(f'Task {x}', self.pid, 'backend') for x in 'abc'])
        self.assertIn('tests of a', rows[0]['body'])
        self.assertEqual(self.st.db.execute("SELECT count(*) FROM relation WHERE type='blocked_by'").fetchone()[0], 3)
        P.tick(self.cfg, self.st, look=False)
        self.assertEqual(R.all_runs(self.st), [])


class RunTest(Base):
    def setUp(self):
        super().setUp()
        self.prs = {}
        for obj, name, fn in ((P.G, 'pr_for_branch', lambda *a, **k: None), (P.G, 'gh_bin', lambda: 'gh'), (P.G, 'pr_create', self.open_pr),
                              (P, '_pr_states', self.states)):
            m = mock.patch.object(obj, name, fn)
            m.start()
            self.addCleanup(m.stop)

    def open_pr(self, d, base, branch, title, body):
        url = PR + str(len(self.prs) + 1)
        self.prs[url] = 'OPEN'
        self.bases = [*getattr(self, 'bases', []), (title, base)]
        return {'url': url, 'number': len(self.prs), 'state': 'OPEN', 'draft': True}

    def states(self, urls, store):
        for u in urls:
            if u in self.prs:
                store.pr_put(u, {'url': u, 'state': self.prs[u]})

    def until(self, p, **want):
        def ok():
            P.tick(self.cfg, self.st)
            a = self.at(p)
            return all(a[k] == v for k, v in want.items())
        try:
            X.wait_for(ok, timeout=25)
        except AssertionError:
            self.fail(f'{self.at(p)} instead of {want}: {self.view(p)["tasks"]}')

    def begin(self, **f):
        p = self.split(commit=True)
        P.patch(self.cfg, self.st, p['id'], f)
        P.start(self.cfg, self.st, p['id'])
        return p

    def test_the_next_task_waits_for_the_merge_and_the_plan_ends(self):
        p = self.begin()
        self.until(p, a='merge', b='waiting', c='waiting')
        for _ in range(3):
            P.tick(self.cfg, self.st)
        self.assertEqual(len(R.all_runs(self.st)), 1)
        self.prs[PR + '1'] = 'MERGED'
        self.until(p, a='done', b='merge', c='waiting')
        self.prs[PR + '2'] = 'MERGED'
        self.until(p, c='merge')
        self.prs[PR + '3'] = 'MERGED'
        self.until(p, a='done', b='done', c='done')
        P.tick(self.cfg, self.st)
        self.assertEqual((P.get(self.st, p['id'])['state'], len(R.all_runs(self.st))), ('done', 3))
        self.assertEqual({b for _, b in self.bases}, {'main'})
        self.assertIn('Do not push', X.read(os.path.join(R.all_runs(self.st)[0]['run_dir'], 'prompt.md')))

    def test_without_waiting_the_next_one_starts_from_the_finished_branch(self):
        p = self.begin(start_when='done')
        self.until(p, a='merge', b='merge', c='merge')
        a, b, _ = R.all_runs(self.st)
        self.assertEqual(b['base'], a['branch'])
        self.assertIn('by-' + a['id'], X.git('ls-files', cwd=b['worktree']))
        self.assertEqual({x for _, x in self.bases}, {'main'})

    def test_a_task_that_stops_holds_back_what_depends_on_it(self):
        p = self.split(commit=True)
        self.env.set_ctl(mode='budget', cost=2.0)
        P.start(self.cfg, self.st, p['id'])
        self.until(p, a='stopped', b='waiting')
        P.tick(self.cfg, self.st)
        self.assertEqual(len(R.all_runs(self.st)), 1)
        self.env.set_ctl(commit=True, cost=2.5)
        tid = self.view(p)['tasks'][0]['id']
        P.resume(self.cfg, self.st, p['id'], tid, add_usd=2)
        self.until(p, a='merge')
        run = R.all_runs(self.st)[0]
        self.assertEqual((run['budget_usd'], run['turn']), (4.0, 2))
        P.skip(self.cfg, self.st, p['id'], tid)
        self.until(p, a='skipped', b='merge')

    def test_pause_starts_nothing_and_going_on_wakes_what_was_stopped(self):
        p = self.split()
        self.env.set_ctl(commit=True, wait_file=self.env.wait_path())
        P.start(self.cfg, self.st, p['id'])
        self.until(p, a='running')
        P.pause(self.cfg, self.st, p['id'], True, stop=True)
        self.until(p, a='stopped')
        self.env.release()
        P.pause(self.cfg, self.st, p['id'], False)
        self.until(p, a='merge')
        self.assertEqual(len(R.all_runs(self.st)), 1)

    def test_a_pull_request_that_cannot_be_opened_stops_the_task(self):
        with mock.patch.object(P.G, 'pr_create', side_effect=P.G.GitOpError(502, 'no access')):
            p = self.begin()
            self.until(p, a='stopped')
        self.assertIn('no access', self.view(p)['tasks'][0]['text'])
        P.resume(self.cfg, self.st, p['id'], self.view(p)['tasks'][0]['id'])
        self.until(p, a='merge')
        self.assertEqual(R.all_runs(self.st)[0]['turn'], 1)                        # the agent was not bothered

    def test_auto_rework_is_passed_on_and_its_stop_is_the_tasks(self):
        p = self.begin(rework=True)
        self.until(p, a='merge')
        run = R.all_runs(self.st)[0]
        self.assertTrue(run['rework']['on'])
        R.update(self.st, run['id'], rework={'on': True, 'rounds': [{'state': 'fixing'}]})
        self.assertEqual(self.at(p)['a'], 'running')
        R.update(self.st, run['id'], rework={'on': True, 'stopped': True, 'why': 'Stuck on e2e', 'rounds': [{'state': 'failed'}]})
        self.assertEqual((self.at(p)['a'], self.view(p)['tasks'][0]['text']), ('stopped', 'Stuck on e2e'))

    def test_starting_twice_sends_once(self):
        p = self.begin()
        with self.assertRaises(P.PlanError):
            P.start(self.cfg, self.st, p['id'])
        self.assertEqual(self.st.db.execute("SELECT count(*) FROM issue WHERE title='Task a'").fetchone()[0], 1)

    def test_a_second_hub_does_not_send_the_same_task(self):
        """Another process that read the plan before this one changed it must not win the write."""
        p = self.split(commit=True)
        P._claim(self.st, p['id'], 'running')
        mine, theirs = P.get(self.st, p['id']), P.get(self.st, p['id'])
        self.assertTrue(P._save(self.st, mine, tasks=mine['tasks']))
        self.assertFalse(P._save(self.st, theirs, tasks=theirs['tasks']))


if __name__ == '__main__':
    unittest.main()
