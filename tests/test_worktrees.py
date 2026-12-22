"""The worktrees page backend (agent_hub/worktrees.py): every linked worktree of the known repos, who made it, its
task and state, the cached background scan, and the clean-up with its dry run. Real git repos in temp dirs only."""
import http.client
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dispatchfix as X  # noqa: E402
from agent_hub import config  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import runs as R  # noqa: E402
from agent_hub import settings as S  # noqa: E402
from agent_hub import worktrees as WT  # noqa: E402
from agent_hub.server import plugins as P  # noqa: E402
from tests.test_legacy_fixture import free_ports  # noqa: E402

DAY = 86400


def ws(d, wid='w_s1', source='desktop', live=False, last_at=1.0):
    return {'id': wid, 'source': source, 'cwd': d, 'worktree': '', 'live': live,
            'state': 'running' if live else 'idle', 'last_at': last_at}


def issue(iid, wss, column='running', archived=False, **kw):
    return dict({'id': iid, 'key': '', 'title': 'A task', 'column': column, 'archived': archived, 'num': 3,
                 'workspaces': list(wss)}, **kw)


def board(*issues):
    return {'issues': list(issues)}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.tmp.name)
        self.env = X.Env(self.root)
        self.saved_env = {k: os.environ.get(k) for k in ('CODEX_HOME', 'AGENT_HUB_WORKSPACES')}
        os.environ['AGENT_HUB_WORKSPACES'] = os.path.join(self.root, 'workspaces')
        os.environ['CODEX_HOME'] = os.path.join(self.root, 'codex')
        self.env.config['paths']['antigravity'] = os.path.join(self.root, 'ag')
        self.env.write_config()
        config.reset()
        WT.reset()
        self.repo = self.env.repo
        self.procs = []

    def tearDown(self):
        for p in self.procs:
            p.kill()
            p.wait()
        for _ in range(200):                       # let a scan that is still running finish before the dir goes
            with WT._cv:
                if not any(c['scanning'] for c in WT._caches.values()):
                    break
            time.sleep(0.05)
        WT.reset()
        self.env.close()
        for k, v in self.saved_env.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        config.reset()
        self.tmp.cleanup()

    def cfg(self):
        return WT._cfg()

    def add(self, path, branch, repo=None, *more):
        X.git('worktree', 'add', *more, '-b', branch, path, cwd=repo or self.repo)
        return path

    def claude(self, name, repo=None):
        return self.add(os.path.join(repo or self.repo, '.claude', 'worktrees', name), 'claude/' + name, repo)

    def commit(self, wt, name='note.txt'):
        X.write(os.path.join(wt, name), 'x\n')
        X.git('add', name, cwd=wt)
        X.git('commit', '-m', 'add ' + name, cwd=wt)

    def rows(self, b=None, now=None):
        out = WT.scan(self.cfg(), self.env.store, b or board(), now=now)
        return {os.path.realpath(r['path']): r for r in out}

    def state(self, wt, b=None, now=None):
        r = self.rows(b, now)[os.path.realpath(wt)]
        return r['state'], r['reason']

    def listed(self, b=None, **kw):
        out = WT.listing(wait=60, board=b or board(), **kw)
        self.assertFalse(out['scanning'])
        self.assertEqual(out['error'], '')
        return out

    def branches(self, repo=None):
        return X.git('branch', '--format=%(refname:short)', cwd=repo or self.repo).split()

    def registered(self, repo=None):
        out = X.git('worktree', 'list', '--porcelain', cwd=repo or self.repo)
        return [os.path.realpath(x[len('worktree '):]) for x in out.splitlines() if x.startswith('worktree ')]


class ReposTest(Base):
    def test_main_checkout_is_read_from_the_files(self):
        wt = self.claude('quiet-fox')
        os.makedirs(os.path.join(wt, 'src', 'deep'))
        self.assertEqual(WT.main_checkout(self.repo), self.repo)
        self.assertEqual(WT.main_checkout(wt), self.repo)
        self.assertEqual(WT.main_checkout(os.path.join(wt, 'src', 'deep')), self.repo)
        self.assertIsNone(WT.main_checkout(os.path.join(self.root, 'ctl')))

    def test_repos_of_board_workspaces_are_scanned_too(self):
        other = X.make_repo(self.env.repos_root, 'side-project', origin=False)
        wt = self.add(os.path.join(self.root, 'trees', 'side-a'), 'side-a', other)
        self.assertNotIn(wt, self.rows())                                   # not a config repo
        b = board(issue('i_1', [ws(os.path.join(wt))]))
        row = self.rows(b)[wt]
        self.assertEqual((row['repo'], row['repo_path']), ('side-project', other))

    def test_main_checkout_and_missing_dirs_are_never_rows(self):
        gone = self.claude('gone')
        kept = self.claude('kept')
        subprocess.run(['rm', '-r', gone], check=True)                       # a stale record: git still lists it
        self.assertIn(os.path.realpath(gone), self.registered())
        rows = self.rows()
        self.assertEqual(list(rows), [kept])
        self.assertNotIn(self.repo, rows)


class MakerTest(Base):
    def test_who_made_it_by_path(self):
        R.insert(self.env.store, {'id': 'r_recorded001', 'issue_id': 'i_hand_1', 'profile': 'opus', 'runner': 'claude-print',
                                  'repo': 'agent-hub', 'repo_path': self.repo, 'slug': 'rec', 'state': 'done',
                                  'worktree': os.path.join(self.root, 'odd', 'place')})
        want = {
            os.path.join(self.repo, '.claude', 'worktrees', 'hub-task-1'): 'hub',
            os.path.join(self.root, 'workspaces', 'two-repos', 'agent-hub'): 'hub',
            os.path.join(self.root, 'odd', 'place'): 'hub',
            os.path.join(self.repo, '.claude', 'worktrees', 'quiet-fox-91'): 'claude',
            os.path.join(self.root, 'ag', 'worktrees', 'agent-hub', 'task_one'): 'antigravity',
            os.path.join(self.root, 'codex', 'worktrees', 'ab12', 'agent-hub'): 'codex',
            os.path.join(self.root, 'elsewhere', 'side'): 'other',
        }
        for n, path in enumerate(want):
            self.add(path, f'b{n}')
        rows = self.rows()
        self.assertEqual({p: r['maker'] for p, r in rows.items()}, want)
        self.assertEqual({r['maker_by'] for r in rows.values()}, {'path'})
        self.assertNotIn(self.repo, rows)

    def test_a_path_that_says_nothing_takes_the_agent_of_its_session(self):
        wt = self.add(os.path.join(self.root, 'trees', 'r1-board'), 'r1')
        b = board(issue('i_1', [ws(os.path.join(wt, 'packages'), source='claude-cli')], space='HUB', seq=1))
        os.makedirs(os.path.join(wt, 'packages'))
        row = self.rows(b)[wt]
        self.assertEqual((row['maker'], row['maker_by'], row['task'], row['wid']), ('claude', 'session', 'HUB-1', 'w_s1'))
        codex = self.rows(board(issue('i_1', [ws(wt, source='codex')])))[wt]
        self.assertEqual((codex['maker'], codex['task']), ('codex', '#3'))
        self.assertEqual(self.rows()[wt]['maker'], 'other')

    def test_task_comes_from_the_workspace_working_in_it(self):
        wt = self.claude('quiet-fox')
        b = board(issue('i_main', [ws(self.repo, wid='w_main')], key='ACME-1'),      # works in the main checkout
                  issue('i_wt', [ws(wt, wid='w_wt')], key='ACME-48'),
                  issue(WT.ONEOFF_ID, [ws(wt, wid='w_one', source='codex')], num=0))
        row = self.rows(b)[wt]
        self.assertEqual((row['task'], row['issue_id'], row['wid']), ('ACME-48', 'i_wt', 'w_wt'))
        self.assertEqual(self.rows()[wt]['task'], '')
        only_oneoff = self.rows(board(issue(WT.ONEOFF_ID, [ws(wt, source='codex')], num=0)))[wt]
        self.assertEqual((only_oneoff['task'], only_oneoff['issue_id']), ('', None))


class StateTest(Base):
    def done(self, wt, **kw):
        return board(issue('i_1', [ws(wt)], column='done', **kw))

    def test_clean_and_pushed_with_a_done_task_can_be_cleaned_up(self):
        wt = self.claude('quiet-fox')                    # branch tip = origin/main
        self.assertEqual(self.state(wt, self.done(wt)), ('cleanable', ''))
        self.assertEqual(self.state(wt, board(issue('i_1', [ws(wt)], column='review', archived=True))), ('cleanable', ''))
        self.assertEqual(self.state(wt, board(issue('i_1', [ws(wt)], column='review'))), ('keep', 'task_open'))

    def test_every_task_of_the_worktree_must_be_done(self):
        wt = self.claude('quiet-fox')
        b = board(issue('i_1', [ws(wt, last_at=9)], column='done'), issue('i_2', [ws(wt, wid='w_2')], column='running'))
        self.assertEqual(self.state(wt, b), ('keep', 'task_open'))

    def test_no_task_waits_seven_days(self):
        wt = self.claude('quiet-fox')
        now = time.time()
        self.assertEqual(self.state(wt, now=now), ('keep', 'recent'))
        self.assertEqual(self.state(wt, now=now + 6 * DAY), ('keep', 'recent'))
        self.assertEqual(self.state(wt, now=now + 8 * DAY), ('cleanable', ''))

    def test_uncommitted_changes(self):
        for name, change in (('untracked', lambda wt: X.write(os.path.join(wt, 'new.txt'), 'x')),
                             ('modified', lambda wt: X.write(os.path.join(wt, 'README.md'), 'changed\n')),
                             ('staged', lambda wt: (X.write(os.path.join(wt, 's.txt'), 'x'), X.git('add', 's.txt', cwd=wt)))):
            wt = self.claude(name)
            change(wt)
            row = self.rows(self.done(wt))[wt]
            self.assertEqual((row['state'], row['dirty']), ('dirty', 1), name)

    def test_ignored_files_are_not_changes(self):
        X.write(os.path.join(self.repo, '.gitignore'), 'node_modules/\n')
        X.git('add', '.gitignore', cwd=self.repo)
        X.git('commit', '-m', 'ignore', cwd=self.repo)
        X.git('push', 'origin', 'main', cwd=self.repo)
        wt = self.claude('deps')
        os.makedirs(os.path.join(wt, 'node_modules', 'x'))
        X.write(os.path.join(wt, 'node_modules', 'x', 'i.js'), 'x')
        self.assertEqual(self.state(wt, self.done(wt)), ('cleanable', ''))

    def test_unpushed_commits(self):
        wt = self.claude('ahead')
        self.commit(wt)
        self.commit(wt, 'second.txt')
        row = self.rows(self.done(wt))[wt]
        self.assertEqual((row['state'], row['unpushed'], row['dirty']), ('unpushed', 2, 0))
        X.git('push', 'origin', 'claude/ahead', cwd=wt)                      # now on a remote ref
        row = self.rows(self.done(wt))[wt]
        self.assertEqual((row['state'], row['unpushed']), ('cleanable', 0))

    def test_detached_head_with_commits_nowhere_else(self):
        wt = os.path.join(self.repo, '.claude', 'worktrees', 'detached')
        X.git('worktree', 'add', '--detach', wt, cwd=self.repo)
        self.assertEqual(self.state(wt, self.done(wt)), ('cleanable', ''))
        self.commit(wt)
        self.assertEqual(self.state(wt, self.done(wt)), ('unpushed', ''))

    def test_commits_on_the_default_branch_count_as_safe_without_a_remote(self):
        local = X.make_repo(self.env.repos_root, 'local-only', origin=False)
        self.env.config['repos']['local-only'] = {'path': local}
        self.env.write_config()
        config.reset()
        wt = self.claude('feature', local)
        self.assertEqual(self.state(wt, self.done(wt)), ('cleanable', ''))      # tip is main's tip
        self.commit(wt)
        self.assertEqual(self.state(wt, self.done(wt)), ('unpushed', ''))
        X.git('merge', '--ff-only', 'claude/feature', cwd=local)                 # main now has the commit
        self.assertEqual(self.state(wt, self.done(wt)), ('cleanable', ''))

    def test_commits_only_on_another_local_branch_are_still_unpushed(self):
        wt = self.claude('ahead')
        self.commit(wt)
        X.git('branch', 'copy-of-it', 'claude/ahead', cwd=self.repo)
        self.assertEqual(self.state(wt, self.done(wt)), ('unpushed', ''))

    def test_in_use_by_a_live_session(self):
        wt = self.claude('busy')
        b = board(issue('i_1', [ws(wt, live=True)], column='done'))
        self.assertEqual(self.state(wt, b), ('in_use', 'session'))
        oneoff = board(issue(WT.ONEOFF_ID, [ws(wt, live=True, source='codex')], num=0))
        self.assertEqual(self.state(wt, oneoff, now=time.time() + 30 * DAY), ('in_use', 'session'))

    def test_in_use_by_a_process_whose_cwd_is_inside(self):
        wt = self.claude('busy')
        os.makedirs(os.path.join(wt, 'sub'))
        X.write(os.path.join(wt, 'sub', '.gitignore'), '*\n')
        idle = self.claude('idle')
        self.procs.append(subprocess.Popen(['sleep', '60'], cwd=os.path.join(wt, 'sub')))
        b = board(issue('i_1', [ws(wt), ws(idle, wid='w_2')], column='done'))
        rows = self.rows(b)
        self.assertEqual((rows[wt]['state'], rows[wt]['reason']), ('in_use', 'process'))
        self.assertEqual(rows[idle]['state'], 'cleanable')

    def test_in_use_by_an_active_run_or_a_tracked_process(self):
        wt = self.add(os.path.join(self.repo, '.claude', 'worktrees', 'hub-race-1'), 'hub/race-1')
        old = time.time() + 30 * DAY
        self.assertEqual(self.state(wt, now=old), ('cleanable', ''))
        # a run that is still preparing owns hub-<its slug> even before the worktree is recorded
        R.insert(self.env.store, {'id': 'r_race000001', 'issue_id': 'i_hand_1', 'profile': 'opus', 'runner': 'claude-print',
                                  'repo': 'agent-hub', 'repo_path': self.repo, 'slug': 'race-1', 'state': 'starting'})
        row = self.rows(now=old)[wt]
        self.assertEqual((row['state'], row['reason'], row['run_id']), ('in_use', 'session', 'r_race000001'))
        R.update(self.env.store, 'r_race000001', state='done')
        other = self.claude('dev-server')
        R.proc_insert(self.env.store, {'id': 'p_dev0000001', 'kind': 'dev', 'state': 'running', 'cwd': other,
                                       'cmd': '[]', 'log': os.path.join(self.root, 'dev.log')})
        self.assertEqual(self.state(other, now=old), ('in_use', 'process'))

    def test_locked_by_git(self):
        wt = self.claude('locked')
        X.git('worktree', 'lock', wt, cwd=self.repo)
        self.assertEqual(self.state(wt, self.done(wt)), ('in_use', 'locked'))

    def test_the_running_hub_is_never_cleanable(self):
        wt = self.claude('hub-home')
        b = self.done(wt)
        self.assertEqual(self.state(wt, b), ('cleanable', ''))
        saved = WT.ROOT
        try:
            WT.ROOT = os.path.join(wt, 'inner')
            self.assertEqual(self.state(wt, b), ('in_use', 'hub'))
        finally:
            WT.ROOT = saved
        cfg = self.cfg()
        self.assertEqual(WT.protected_reason(self.repo, self.repo, cfg), 'main')
        self.assertEqual(WT.protected_reason(self.root, self.repo, cfg), 'hub')                    # holds the data dir
        self.assertEqual(WT.protected_reason(os.path.join(self.env.data, 'x'), self.repo, cfg), 'hub')
        self.assertEqual(WT.protected_reason(os.getcwd(), self.repo, cfg), 'hub')
        self.assertEqual(WT.protected_reason(os.path.dirname(os.getcwd()), self.repo, cfg), 'hub')
        self.assertIsNone(WT.protected_reason(wt, self.repo, cfg))

    def test_an_unreadable_process_list_keeps_everything(self):
        wt = self.claude('quiet-fox')
        real = WT.process_cwds
        self.assertTrue(any(p[0] == os.getpid() for p in real()))                # the real list has this process
        WT.process_cwds = lambda: None
        try:
            row = self.rows(self.done(wt))[wt]
        finally:
            WT.process_cwds = real
        self.assertEqual((row['state'], row['reason'], row['note']), ('keep', 'unchecked', 'process list unavailable'))

    def test_git_that_cannot_answer_keeps_the_worktree(self):
        wt = self.claude('odd')
        real = WT._git
        WT._git = lambda args, cwd, timeout: (subprocess.CompletedProcess(args, 124, '', 'timeout')
                                              if args[0] == 'status' else real(args, cwd, timeout))
        try:
            self.assertEqual(self.state(wt, self.done(wt)), ('keep', 'unchecked'))
        finally:
            WT._git = real


class ListingTest(Base):
    def test_scan_runs_in_the_background_and_is_cached(self):
        wt = self.claude('quiet-fox')
        calls, gate, real = [], threading.Event(), WT.scan

        def slow(*a, **kw):
            calls.append(1)
            gate.wait(30)
            return real(*a, **kw)
        WT.scan = slow
        try:
            first = WT.listing(wait=0.05, board=board())
            self.assertEqual((first['scanning'], first['worktrees'], first['scanned_at']), (True, [], None))
            self.assertTrue(WT.listing(wait=0.05, board=board())['scanning'])
            self.assertEqual(len(calls), 1)                                   # one scan at a time
            gate.set()
            out = self.listed()
            self.assertEqual([r['path'] for r in out['worktrees']], [wt])
            self.assertIsInstance(out['took_ms'], int)
            self.listed()
            self.assertEqual(len(calls), 1)                                   # served from the cache
            gate.clear()
            again = WT.listing(refresh=True, wait=0.05, board=board())        # refresh: last rows, scanning again
            self.assertEqual((again['scanning'], [r['path'] for r in again['worktrees']]), (True, [wt]))
            gate.set()
            self.listed()
            self.assertEqual(len(calls), 2)
        finally:
            gate.set()
            WT.scan = real

    def test_sizes_arrive_later(self):
        wt = self.claude('quiet-fox')
        X.write(os.path.join(wt, 'big.bin'), 'x' * 300000)
        gate, real = threading.Event(), WT.du_kb

        def slow(path, timeout=WT.DU_TIMEOUT):
            gate.wait(30)
            return real(path, timeout)
        WT.du_kb = slow
        try:
            out = self.listed()
            self.assertEqual((out['worktrees'][0]['size_kb'], out['worktrees'][0]['size_pending'], out['sizes_pending']),
                             (None, True, 1))
            gate.set()
            row = X.wait_for(lambda: (lambda r: r if not r['size_pending'] else None)(self.listed()['worktrees'][0]),
                             tick=False)
            self.assertGreaterEqual(row['size_kb'], 290)
            self.assertEqual(self.listed()['sizes_pending'], 0)
        finally:
            gate.set()
            WT.du_kb = real

    def test_a_repo_git_does_not_answer_for_is_named_as_a_problem(self):
        self.claude('quiet-fox')
        real = WT._git
        WT._git = lambda args, cwd, timeout: (subprocess.CompletedProcess(args, 124, '', 'timeout')
                                              if args[:2] == ['worktree', 'list'] else real(args, cwd, timeout))
        try:
            out = WT.listing(wait=60, board=board())
        finally:
            WT._git = real
        self.assertEqual((out['worktrees'], out['scanning']), ([], False))
        self.assertIn('git did not answer in 1 of the repos', out['error'])

    def test_a_failed_scan_keeps_the_last_rows_and_says_why(self):
        self.claude('quiet-fox')
        self.assertEqual(len(self.listed()['worktrees']), 1)
        real = WT.scan

        def boom(*a, **kw):
            raise RuntimeError('disk on fire')
        WT.scan = boom
        try:
            out = WT.listing(refresh=True, wait=60, board=board())
        finally:
            WT.scan = real
        self.assertEqual((len(out['worktrees']), out['scanning']), (1, False))
        self.assertIn('disk on fire', out['error'])


class CleanupTest(Base):
    def setUp(self):
        super().setUp()
        self.clean = self.claude('quiet-fox')
        self.dirty = self.claude('welcome-fix')
        X.write(os.path.join(self.dirty, 'wip.txt'), 'x')
        self.ahead = self.add(os.path.join(self.root, 'ag', 'worktrees', 'agent-hub', 'task_one'), 'ag/task-one')
        self.commit(self.ahead)
        self.hub = self.add(os.path.join(self.repo, '.claude', 'worktrees', 'hub-task-9d8d'), 'hub/task-9d8d')
        self.open_task = self.claude('still-going')
        self.board = board(
            issue('i_done', [ws(self.clean, wid='w_1'), ws(self.dirty, wid='w_2'), ws(self.ahead, wid='w_3'),
                             ws(self.hub, wid='w_4')], column='done'),
            issue('i_open', [ws(self.open_task, wid='w_5')], column='running'))
        self.all = [self.clean, self.dirty, self.ahead, self.hub, self.open_task]

    def run_cleanup(self, paths, **kw):
        return WT.cleanup(paths, cfg=self.cfg(), board=self.board, **kw)

    def test_needs_the_list_first(self):
        with self.assertRaises(WT.WorktreeError) as e:
            self.run_cleanup([self.clean])
        self.assertEqual(e.exception.status, 409)

    def test_dry_run_lists_and_touches_nothing(self):
        self.listed(self.board)
        dry = self.run_cleanup(self.all)
        self.assertTrue(dry['dry_run'])
        self.assertEqual([(r['path'], r['maker']) for r in dry['would_remove']], [(self.clean, 'claude'), (self.hub, 'hub')])
        self.assertEqual({r['path']: (r['why'], r['reason']) for r in dry['skipped']},
                         {self.dirty: ('dirty', ''), self.ahead: ('unpushed', ''), self.open_task: ('keep', 'task_open')})
        self.assertTrue(all(r['size_kb'] > 0 for r in dry['would_remove']))
        self.assertEqual(dry['freed_kb'], sum(r['size_kb'] for r in dry['would_remove']))
        self.assertEqual(dry['removed'], [])
        for p in self.all:
            self.assertTrue(os.path.isdir(p))
        self.assertEqual(len(self.registered()), 6)

    def test_unused_for_30_days_can_go_even_with_an_open_task_or_unpushed_commits(self):
        now = 1_800_000_000
        f = {'checked': True, 'dirty': 0, 'unpushed': 0, 'issue_id': 'i', 'task_done': False, 'branch': 'b',
             'touched_at': now - 31 * 86400}
        self.assertEqual(WT.decide(f, now), ('cleanable', 'idle'))
        self.assertEqual(WT.decide(dict(f, unpushed=2), now), ('cleanable', 'idle'))          # they stay on branch b
        self.assertEqual(WT.decide(dict(f, unpushed=2, branch=''), now), ('unpushed', ''))    # nothing would hold them
        self.assertEqual(WT.decide(dict(f, dirty=1), now), ('dirty', ''))
        self.assertEqual(WT.decide(dict(f, live=True), now), ('in_use', 'session'))
        self.assertEqual(WT.decide(dict(f, touched_at=now - 29 * 86400), now), ('keep', 'task_open'))
        self.assertEqual(WT.decide(dict(f, unpushed=2, touched_at=now - 29 * 86400), now), ('unpushed', ''))

    def test_a_long_unused_worktree_goes_and_its_unpushed_commits_stay_on_the_branch(self):
        head = X.git('rev-parse', 'HEAD', cwd=self.ahead).strip()
        branch = X.git('branch', '--show-current', cwd=self.ahead).strip()
        with mock.patch.object(WT, 'last_touched', return_value=time.time() - 40 * 86400):
            self.listed(self.board)
            row = self.run_cleanup([self.ahead])['would_remove'][0]
            self.assertEqual((row['reason'], row['unpushed'], row['branch']), ('idle', 1, branch))
            self.assertEqual([r['path'] for r in self.run_cleanup([self.ahead], dry_run=False, confirm=True)['removed']], [self.ahead])
        self.assertFalse(os.path.isdir(self.ahead))
        self.assertEqual(X.git('rev-parse', branch, cwd=self.repo).strip(), head)

    def test_the_dry_run_names_ignored_files_that_would_go_too(self):
        for name in ('.env', 'node_modules/x/.env', 'notes/plan.md', 'web/.next/a.js'):
            p = os.path.join(self.clean, name)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, 'w', encoding='utf-8') as fh:
                fh.write('x')
        info = subprocess.run(['git', 'rev-parse', '--git-common-dir'], cwd=self.repo, capture_output=True, text=True).stdout.strip()
        with open(os.path.join(self.repo, info, 'info', 'exclude'), 'a', encoding='utf-8') as fh:
            fh.write('.env\nnode_modules/\nnotes/\n.next/\n')
        self.listed(self.board)
        row = {r['path']: r for r in self.run_cleanup([self.clean, self.hub])['would_remove']}
        self.assertEqual((sorted(row[self.clean]['local']), row[self.clean]['local_count']), (['.env', 'notes/'], 2))
        self.assertEqual((row[self.hub]['local'], row[self.hub]['local_count']), ([], 0))

    def test_real_run_needs_confirm(self):
        self.listed(self.board)
        with self.assertRaises(WT.WorktreeError):
            self.run_cleanup([self.clean], dry_run=False)
        self.assertTrue(os.path.isdir(self.clean))

    def test_real_run_removes_only_what_is_cleanable_and_keeps_every_branch(self):
        self.listed(self.board)
        before = self.branches()
        X.git('worktree', 'add', '-b', 'stale', os.path.join(self.root, 'stale'), cwd=self.repo)
        subprocess.run(['rm', '-r', os.path.join(self.root, 'stale')], check=True)
        out = self.run_cleanup(self.all, dry_run=False, confirm=True)
        self.assertEqual([r['path'] for r in out['removed']], [self.clean, self.hub])
        self.assertEqual({r['path']: r['why'] for r in out['skipped']},
                         {self.dirty: 'dirty', self.ahead: 'unpushed', self.open_task: 'keep'})
        self.assertGreater(out['freed_kb'], 0)
        for p in (self.clean, self.hub):
            self.assertFalse(os.path.exists(p))
        for p in (self.dirty, self.ahead, self.open_task):
            self.assertTrue(os.path.isdir(p))
        self.assertTrue(os.path.isfile(os.path.join(self.dirty, 'wip.txt')))
        self.assertEqual(sorted(self.branches()), sorted(before + ['stale']))    # no branch is ever deleted
        reg = self.registered()
        self.assertEqual(sorted(reg), sorted([self.repo, self.dirty, self.ahead, self.open_task]))   # pruned too
        self.assertEqual([r['path'] for r in self.listed(self.board)['worktrees']],
                         sorted([self.dirty, self.ahead, self.open_task]))

    def test_state_is_checked_again_at_execution(self):
        self.listed(self.board)
        dry = self.run_cleanup([self.clean, self.hub])
        self.assertEqual(len(dry['would_remove']), 2)
        X.write(os.path.join(self.clean, 'late.txt'), 'written after the dry run')
        self.commit(self.hub)
        out = self.run_cleanup([self.clean, self.hub], dry_run=False, confirm=True)
        self.assertEqual(out['removed'], [])
        self.assertEqual({r['path']: r['why'] for r in out['skipped']}, {self.clean: 'dirty', self.hub: 'unpushed'})
        self.assertTrue(os.path.isfile(os.path.join(self.clean, 'late.txt')))
        self.assertTrue(os.path.isdir(self.hub))

    def test_in_use_is_checked_again_at_execution(self):
        self.listed(self.board)
        self.procs.append(subprocess.Popen(['sleep', '60'], cwd=self.clean))
        out = self.run_cleanup([self.clean], dry_run=False, confirm=True)
        self.assertEqual([(r['why'], r['reason']) for r in out['skipped']], [('in_use', 'process')])
        self.assertTrue(os.path.isdir(self.clean))

    def test_the_running_hub_is_refused_at_execution(self):
        self.listed(self.board)
        saved = WT.ROOT
        try:
            WT.ROOT = os.path.join(self.clean, 'agent_hub')          # as if this hub ran from that worktree
            out = self.run_cleanup([self.clean], dry_run=False, confirm=True)
        finally:
            WT.ROOT = saved
        self.assertEqual([(r['why'], r['reason']) for r in out['skipped']], [('in_use', 'hub')])
        self.assertTrue(os.path.isdir(self.clean))

    def test_only_paths_of_the_current_scan_are_accepted(self):
        self.listed(self.board)
        outside = os.path.join(self.root, 'not-a-worktree')
        os.makedirs(outside)
        late = self.claude('made-after-the-scan')
        for bad in ([outside], [self.repo], [self.clean + '/'], [os.path.join(self.clean, '..', 'quiet-fox')],
                    [self.clean, '/'], [late], [], 'x', [7], None):
            with self.assertRaises(WT.WorktreeError, msg=bad):
                self.run_cleanup(bad, dry_run=False, confirm=True)
        for p in (outside, self.repo, self.clean, late):
            self.assertTrue(os.path.isdir(p))

    def test_a_worktree_that_is_gone_is_reported(self):
        self.listed(self.board)
        X.git('worktree', 'remove', self.clean, cwd=self.repo)
        out = self.run_cleanup([self.clean], dry_run=False, confirm=True)
        self.assertEqual([(r['path'], r['why']) for r in out['skipped']], [(self.clean, 'gone')])

    def test_a_failed_removal_is_reported_and_never_forced(self):
        self.listed(self.board)
        real, seen = WT._git, []

        def spy(args, cwd, timeout):
            seen.append(list(args))
            if args[:2] == ['worktree', 'remove']:
                return subprocess.CompletedProcess(args, 128, '', "fatal: cannot remove: it's complicated")
            return real(args, cwd, timeout)
        WT._git = spy
        try:
            out = self.run_cleanup([self.clean], dry_run=False, confirm=True)
        finally:
            WT._git = real
        self.assertEqual([(r['why'], r['note']) for r in out['skipped']], [('failed', "fatal: cannot remove: it's complicated")])
        self.assertTrue(os.path.isdir(self.clean))
        self.assertIn(['worktree', 'remove', self.clean], seen)
        self.assertFalse(any('--force' in a or '-f' in a or a[0] == 'branch' for a in seen))


class RoutesTest(Base):
    def setUp(self):
        super().setUp()
        self.old = {k: os.environ.get(k) for k in ('AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT', 'PATH')}
        self.app, content = free_ports(2)
        os.environ.update({'AGENT_HUB_PORT': str(self.app), 'AGENT_HUB_CONTENT_PORT': str(content)})
        self.bin = os.path.join(self.root, 'bin')
        os.makedirs(self.bin)
        os.environ['PATH'] = self.bin + ':/usr/bin:/bin:/usr/sbin'
        self.saved_fb = S.IDEA_FALLBACKS
        S.IDEA_FALLBACKS = ()
        P.reset()
        from agent_hub.server.run import make_servers
        self.a, self.c = make_servers()
        threading.Thread(target=self.a.serve_forever, daemon=True).start()

    def tearDown(self):
        self.a.shutdown()
        self.a.server_close()
        self.c.server_close()
        P.reset()
        S.IDEA_FALLBACKS = self.saved_fb
        for k, v in self.old.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        super().tearDown()

    def req(self, method, path, body=None):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=60)
        h = {'Host': f'127.0.0.1:{self.app}', 'X-Agent-Hub': '1', 'Content-Type': 'application/json'}
        data = json.dumps(body).encode() if body is not None else (b'{}' if method != 'GET' else None)
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        out = r.status, json.loads(r.read() or b'null')
        c.close()
        return out

    def scanned(self, query=''):
        def done():
            st, b = self.req('GET', '/api/v2/worktrees' + query)
            self.assertEqual(st, 200)
            return b if not b['scanning'] else None
        return X.wait_for(done, timeout=60, tick=False)

    def age(self, wt, days=8):
        then = time.time() - days * DAY
        admin = WT._git_file(wt)[0]
        for f in (wt, os.path.join(admin, 'HEAD'), os.path.join(admin, 'logs', 'HEAD')):
            if os.path.exists(f):
                os.utime(f, (then, then))

    def test_list_open_and_clean_up_over_http(self):
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        run = X.wait_for(lambda: D.get(run['id'])['run'] if D.get(run['id'])['run']['state'] == 'done' else None)
        old = self.claude('quiet-fox')
        new = self.claude('made-today')
        self.age(old)
        st, b = self.req('POST', '/api/v2/worktrees/cleanup', {'paths': [old]})
        self.assertEqual(st, 409)                                             # no list yet
        b = self.scanned('?refresh=1')
        rows = {r['path']: r for r in b['worktrees']}
        self.assertEqual(sorted(rows), sorted([run['worktree'], old, new]))
        self.assertEqual((rows[run['worktree']]['maker'], rows[run['worktree']]['run_id'], rows[run['worktree']]['task']),
                         ('hub', run['id'], 'AGENT-1'))
        self.assertEqual([(rows[p]['maker'], rows[p]['state'], rows[p]['reason']) for p in (old, new)],
                         [('claude', 'cleanable', ''), ('claude', 'keep', 'recent')])
        # open: a listed path only
        rec = os.path.join(self.root, 'open.argv')
        X.write(os.path.join(self.bin, 'open'), '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done > "' + rec + '"\n')
        os.chmod(os.path.join(self.bin, 'open'), 0o755)
        st, b = self.req('POST', '/api/v2/worktrees/open', {'path': old, 'app': 'terminal'})
        self.assertEqual((st, b['dir']), (200, old))
        self.assertEqual(X.read(rec).splitlines(), ['-a', 'Terminal', old])
        self.assertEqual(self.req('POST', '/api/v2/worktrees/open', {'path': old, 'app': 'sh'})[0], 400)
        self.assertEqual(self.req('POST', '/api/v2/worktrees/open', {'path': self.root, 'app': 'finder'})[0], 400)
        # clean up: dry run by default, confirm for the real one, nothing but listed paths
        st, b = self.req('POST', '/api/v2/worktrees/cleanup', {'paths': [old, new]})
        self.assertEqual((st, b['dry_run'], [r['path'] for r in b['would_remove']], [r['path'] for r in b['skipped']]),
                         (200, True, [old], [new]))
        self.assertTrue(os.path.isdir(old))
        for body in ({'paths': [old], 'dry_run': False}, {'paths': [old], 'dry_run': 'no'}, {'paths': [self.repo]},
                     {'paths': ['/'], 'dry_run': False, 'confirm': True}, {'dry_run': False, 'confirm': True}):
            st, b = self.req('POST', '/api/v2/worktrees/cleanup', body)
            self.assertEqual(st, 400, body)
        self.assertTrue(os.path.isdir(old))
        st, b = self.req('POST', '/api/v2/worktrees/cleanup', {'paths': [old, new], 'dry_run': False, 'confirm': True})
        self.assertEqual((st, [r['path'] for r in b['removed']], [r['why'] for r in b['skipped']]), (200, [old], ['keep']))
        self.assertFalse(os.path.exists(old))
        self.assertIn('claude/quiet-fox', self.branches())
        self.assertEqual(sorted(r['path'] for r in self.scanned()['worktrees']), sorted([run['worktree'], new]))


if __name__ == '__main__':
    unittest.main()
