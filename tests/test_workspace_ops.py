"""Track I workspace operations: processes API, dev server + live.json, open, rename / pin / archive, duplicate,
delete (merged / unmerged branch), hub worktree list and orphan clean-up."""
import json
import os
import sys
import tempfile
import time
import unittest
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dispatchfix as X  # noqa: E402
from agent_hub import config  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import runs as R  # noqa: E402
from agent_hub import settings as S  # noqa: E402
from agent_hub import workspace_ops as W  # noqa: E402

FAKE_DEV = os.path.join(os.path.dirname(X.FAKE), 'fake_dev.py')


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name)
        os.environ['AGENT_HUB_WORKSPACES'] = os.path.join(self.tmp.name, 'workspaces')
        config.reset()
        self.proxy_calls = []
        self.saved = (W._ensure_proxy, S.IDEA_FALLBACKS, os.environ.get('PATH'))
        W._ensure_proxy = lambda: self.proxy_calls.append(1)
        S.IDEA_FALLBACKS = ()
        self.bin = os.path.join(self.tmp.name, 'bin')
        os.makedirs(self.bin)
        os.environ['PATH'] = self.bin + ':/usr/bin:/bin'

    def tearDown(self):
        store = self.env.store
        for p in R.processes(store, states=('running',)):
            if p['kind'] != 'agent':
                W.stop_process(store, p, grace=1)
        W._ensure_proxy, S.IDEA_FALLBACKS, path = self.saved
        os.environ['PATH'] = path
        for k in ('FAKE_DEV_FAIL', 'FAKE_DEV_DELAY', 'FAKE_DEV_EXIT_AFTER', 'FAKE_DEV_ENV_OUT', 'FAKE_DEV_IPV6',
                  'CLAUDECODE'):
            os.environ.pop(k, None)
        self.env.close()
        config.reset()
        self.tmp.cleanup()

    def repo_conf(self, name='agent-hub', **kw):
        self.env.config['repos'].setdefault(name, {}).update(kw)
        self.env.write_config()

    def done_run(self, issue='i_hand_1', **kw):
        run = D.start(issue, 'opus', budget_usd=1, **kw)
        return X.wait_for(lambda: D.get(run['id'])['run'] if D.get(run['id'])['run']['state'] == 'done' else None)

    def fake_cmd(self, name):
        rec = os.path.join(self.tmp.name, name + '.argv')
        p = os.path.join(self.bin, name)
        X.write(p, '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done > "' + rec + '"\n')
        os.chmod(p, 0o755)
        return rec


class ProcessesTest(Base):
    def test_processes_and_log(self):
        self.repo_conf(setup_script='echo hello-setup')
        run = self.done_run()
        rows = W.run_processes(run['id'])
        self.assertEqual([r['kind'] for r in rows][:2], ['setup', 'agent'])
        setup = rows[0]
        for k in ('id', 'kind', 'state', 'started_at', 'ended_at', 'exit', 'log_tail'):
            self.assertIn(k, setup)
        self.assertIn('hello-setup', setup['log_tail'])
        log = W.process_log(setup['id'], tail=5)
        self.assertIn('hello-setup', log['log'])
        agent = W.process_log(rows[1]['id'])
        self.assertTrue(any('Fixed' in x for x in agent['log']))            # summarised, not raw JSON
        self.assertFalse(any('secret tool output' in x for x in agent['log']))
        with self.assertRaises(W.WorkspaceError) as cm:
            W.process_log('p_nope')
        self.assertEqual(cm.exception.status, 404)


class DevServerTest(Base):
    def test_start_stop_hub_run(self):
        self.repo_conf(dev_script=f'{sys.executable} {FAKE_DEV}', dev_port_env='APP_PORT')
        os.environ['FAKE_DEV_PORT_ENV'] = 'APP_PORT'
        try:
            run = self.done_run()
            wid = R.workspace_id(run['id'])
            out = W.dev_start(wid)
        finally:
            os.environ.pop('FAKE_DEV_PORT_ENV', None)
        dev = out['dev']
        self.assertEqual(dev['state'], 'running')
        port = dev['port']
        self.assertEqual(dev['url'], f'http://127.0.0.1:{port}')
        body = urllib.request.urlopen(dev['url'], timeout=5).read().decode()
        self.assertIn(os.path.realpath(run['worktree']), os.path.realpath(body.split(' ', 2)[2]))
        # live.json for the live proxy, and a fixed framable port from the registry
        lj = json.loads(X.read(os.path.join(run['worktree'], '.live-progress', 'live.json')))
        self.assertEqual((lj['state'], lj['upstream']), ('running', f'http://127.0.0.1:{port}'))
        self.assertEqual(os.path.realpath(lj['source']), os.path.realpath(run['worktree']))
        reg = json.loads(X.read(os.path.join(self.env.data, 'registry.json')))
        item = next(i for i in reg if i['dir'] == os.path.join(run['worktree'], '.live-progress'))
        self.assertTrue(18810 <= item['live_port'] <= 18889)
        self.assertEqual(dev['preview_url'], f"http://127.0.0.1:{item['live_port']}")
        self.assertEqual(lj['url'], dev['preview_url'])
        self.assertEqual(self.proxy_calls, [1])
        # on the run
        self.assertEqual(D.get(run['id'])['run']['dev']['port'], port)
        with self.assertRaises(W.WorkspaceError) as cm:
            W.dev_start(wid)
        self.assertEqual(cm.exception.status, 409)
        st = W.dev_stop(wid)
        self.assertEqual((st['stopped'], st['dev']['state']), (1, 'stopped'))
        self.assertFalse(W.listening(port))
        self.assertEqual(json.loads(X.read(os.path.join(run['worktree'], '.live-progress', 'live.json')))['state'],
                         'stopped')
        self.assertEqual(D.get(run['id'])['run']['dev']['state'], 'stopped')

    def test_no_script_and_failing_script(self):
        run = self.done_run()
        wid = R.workspace_id(run['id'])
        with self.assertRaises(W.WorkspaceError) as cm:
            W.dev_start(wid)
        self.assertIn('dev script', cm.exception.message)
        self.repo_conf(dev_script=f'{sys.executable} {FAKE_DEV}')
        os.environ['FAKE_DEV_FAIL'] = '1'
        with self.assertRaises(W.WorkspaceError) as cm:
            W.dev_start(wid)
        self.assertIn('exit code 4', cm.exception.message)
        self.assertIn('failed on purpose', cm.exception.message)

    def test_non_hub_workspace_via_board(self):
        self.repo_conf(dev_script=f'{sys.executable} {FAKE_DEV}')
        d = os.path.join(self.tmp.name, 'desk')
        X.git('worktree', 'add', '-b', 'desk', d, cwd=self.env.repo)
        board = {'issues': [{'workspaces': [{'id': 'w_local_abc', 'worktree': d, 'repo': 'agent-hub',
                                             'source': 'desktop'}]}]}
        out = W.dev_start('w_local_abc', board=board)
        self.assertEqual(out['dev']['state'], 'running')
        self.assertEqual(W.dev_state(self.env.store, 'w_local_abc')['port'], out['dev']['port'])
        W.dev_stop('w_local_abc', board=board)
        with self.assertRaises(W.WorkspaceError) as cm:
            W.dev_start('w_local_nope', board=board)
        self.assertEqual(cm.exception.status, 404)


class DevSlowTest(Base):
    def ws_conf(self, **kw):
        self.env.config.setdefault('workspace', {}).update(kw)
        self.env.write_config()

    def dev(self, wid):
        return W.dev_state(self.env.store, wid)

    def test_slow_server_becomes_running_in_background(self):
        self.repo_conf(dev_script=f'{sys.executable} {FAKE_DEV}')
        self.ws_conf(dev_start_wait_s=0.2, dev_start_timeout_s=20)
        run = self.done_run()
        wid = R.workspace_id(run['id'])
        out_env = os.path.join(self.tmp.name, 'dev-env.json')
        os.environ.update({'FAKE_DEV_DELAY': '1.2', 'FAKE_DEV_ENV_OUT': out_env, 'CLAUDECODE': '1'})
        out = W.dev_start(wid)
        self.assertEqual(out['dev']['state'], 'starting')
        self.assertIsNone(out['dev']['url'])
        dev = X.wait_for(lambda: self.dev(wid) if self.dev(wid)['state'] == 'running' else None, tick=False)
        self.assertTrue(W.listening(dev['port']))
        lj = json.loads(X.read(os.path.join(run['worktree'], '.live-progress', 'live.json')))
        self.assertEqual(lj['upstream'], f"http://127.0.0.1:{dev['port']}")
        self.assertTrue(dev['preview_url'])
        env = json.loads(X.read(out_env))
        self.assertEqual(env['HOST'], '127.0.0.1')                   # item 2: bind to loopback
        self.assertIsNone(env['CLAUDECODE'])                         # item 6: the cleaned child env
        self.assertEqual(env['AGENT_HUB_RUN_ID'], run['id'])
        self.assertEqual(env['PORT'], str(dev['port']))

    def test_ipv6_only_server(self):
        self.repo_conf(dev_script=f'{sys.executable} {FAKE_DEV}')
        os.environ['FAKE_DEV_IPV6'] = '1'
        run = self.done_run()
        try:
            out = W.dev_start(R.workspace_id(run['id']))
        except OSError:
            self.skipTest('no IPv6 loopback here')
        self.assertEqual(out['dev']['state'], 'running')
        lj = json.loads(X.read(os.path.join(run['worktree'], '.live-progress', 'live.json')))
        self.assertEqual(lj['upstream'], f"http://[::1]:{out['dev']['port']}")

    def test_exit_while_starting_is_failed_with_log(self):
        self.repo_conf(dev_script=f'{sys.executable} {FAKE_DEV}')
        self.ws_conf(dev_start_wait_s=0.2)
        run = self.done_run()
        wid = R.workspace_id(run['id'])
        os.environ['FAKE_DEV_EXIT_AFTER'] = '0.8'
        self.assertEqual(W.dev_start(wid)['dev']['state'], 'starting')
        dev = X.wait_for(lambda: self.dev(wid) if self.dev(wid)['state'] == 'failed' else None, tick=False)
        self.assertIn('dev crashed while compiling', dev['error'])
        self.assertFalse(os.path.exists(os.path.join(run['worktree'], '.live-progress', 'live.json')))
        # a server that ran and then died is failed too, not stopped
        self.assertEqual(D.get(run['id'])['run']['dev']['state'], 'failed')

    def test_start_timeout(self):
        self.repo_conf(dev_script=f'{sys.executable} {FAKE_DEV}')
        self.ws_conf(dev_start_wait_s=0.2, dev_start_timeout_s=0.8)
        run = self.done_run()
        wid = R.workspace_id(run['id'])
        os.environ['FAKE_DEV_DELAY'] = '30'
        W.dev_start(wid)
        dev = X.wait_for(lambda: self.dev(wid) if self.dev(wid)['state'] == 'failed' else None, tick=False)
        self.assertIn('did not listen on port', dev['error'])
        p = R.proc_get(self.env.store, dev['process_id'])
        self.assertFalse(X.pid_alive(p['pid']))

    def test_reserved_port_env(self):
        self.repo_conf(dev_script=f'{sys.executable} {FAKE_DEV}', dev_port_env='PATH')
        run = self.done_run()
        with self.assertRaises(W.WorkspaceError) as cm:
            W.dev_start(R.workspace_id(run['id']))
        self.assertIn('PATH', cm.exception.message)


class ProcessSafetyTest(Base):
    def test_recovered_row_with_reused_pid_is_not_killed(self):
        import subprocess
        other = subprocess.Popen(['sleep', '30'])
        try:
            R.proc_insert(self.env.store, {'id': 'p_reused0001', 'kind': 'dev', 'state': 'running', 'pid': other.pid,
                                           'pgid': other.pid, 'log': os.path.join(self.tmp.name, 'x.log'),
                                           'started_at': time.time() - 3600})
            p = W.stop_process(self.env.store, R.proc_get(self.env.store, 'p_reused0001'), grace=0.5)
            self.assertEqual(p['state'], 'lost')
            self.assertIsNone(other.poll())                              # still running: it was someone else
            W.reap(self.env.store)
        finally:
            other.kill()
            other.wait()

    def test_setup_timeout_fails_run(self):
        self.env.config.setdefault('workspace', {})['setup_timeout_s'] = 0.6
        self.repo_conf(setup_script='sleep 20')
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        failed = X.wait_for(lambda: D.get(run['id'])['run'] if D.get(run['id'])['run']['state'] == 'failed' else None)
        self.assertIn('timed out', failed['error'])
        setup = [p for p in R.processes(self.env.store, run_id=run['id']) if p['kind'] == 'setup'][0]
        self.assertEqual(setup['state'], 'timeout')
        self.assertFalse(X.pid_alive(setup['pid']))
        self.assertEqual(self.env.calls(), [])
        self.env.add_issue('i_hand_2', 'HUB-8', 'Second')                 # the slot is free again
        r2 = D.start('i_hand_2', 'opus', budget_usd=1)
        self.assertNotEqual(r2['state'], 'queued')                     # claimed at once (it runs its own setup)
        D.stop(r2['id'])

    def test_cleanup_timeout(self):
        self.env.config.setdefault('workspace', {})['cleanup_timeout_s'] = 0.6
        self.repo_conf(cleanup_script='sleep 20')
        run = self.done_run()
        X.wait_for(lambda: [p for p in R.processes(self.env.store, run_id=run['id'])
                            if p['kind'] == 'cleanup' and p['state'] == 'timeout'])

    def test_new_session_waits_for_cleanup(self):
        mark = os.path.join(self.tmp.name, 'cleanup-done')
        self.repo_conf(cleanup_script=f'sleep 1; echo done > {mark}')
        run = self.done_run()
        D.new_session(run['id'], 'again')
        X.wait_for(lambda: D.get(run['id'])['run']['state'] == 'done' and D.get(run['id'])['run']['turn'] == 2)
        procs = R.processes(self.env.store, run_id=run['id'])
        first_cleanup = [p for p in procs if p['kind'] == 'cleanup'][0]
        second_agent = [p for p in procs if p['kind'] == 'agent'][1]
        self.assertEqual(first_cleanup['exit'], 0)
        self.assertLessEqual(first_cleanup['ended_at'], second_agent['started_at'] + 0.05)

    def test_delete_lets_cleanup_finish(self):
        mark = os.path.join(self.tmp.name, 'cleanup-ran')
        self.repo_conf(cleanup_script=f'sleep 1; echo ok > {mark}')
        run = self.done_run()
        out = W.delete_workspace(R.workspace_id(run['id']), confirm=True)
        self.assertTrue(out['deleted'])
        self.assertEqual(X.read(mark).strip(), 'ok')
        cl = [p for p in R.processes(self.env.store, run_id=run['id']) if p['kind'] == 'cleanup'][0]
        self.assertEqual((cl['state'], cl['exit']), ('exited', 0))

    def test_delete_just_after_done_waits_for_cleanup_to_start(self):
        """The scheduler marks a run done a moment before it starts the repo's cleanup script. A delete that reads
        "done" in that moment must still let the cleanup run before the worktree goes."""
        mark = os.path.join(self.tmp.name, 'cleanup-ran')
        self.repo_conf(cleanup_script=f'echo ok > {mark}')
        real = D._after_agent
        entered = []

        def slow(store, cfg, run):
            entered.append(run['id'])
            time.sleep(0.8)                              # the moment, held open
            return real(store, cfg, run)
        D._after_agent = slow
        try:
            run = D.start('i_hand_1', 'opus', budget_usd=1)
            # no tick from this thread: the scheduler thread closes the run, this one only watches
            done = X.wait_for(lambda: D.get(run['id'])['run'] if D.get(run['id'])['run']['state'] == 'done' else None,
                              tick=False)
            self.assertEqual(R.processes(self.env.store, run_id=run['id'], kind='cleanup'), [])   # not started yet
            out = W.delete_workspace(R.workspace_id(done['id']), confirm=True)
        finally:
            D._after_agent = real
        self.assertEqual(entered, [run['id']])
        self.assertTrue(out['deleted'])
        self.assertEqual(X.read(mark).strip(), 'ok')
        cl = [p for p in R.processes(self.env.store, run_id=run['id']) if p['kind'] == 'cleanup']
        self.assertEqual([(p['state'], p['exit']) for p in cl], [('exited', 0)])

    def test_two_reaps_at_once_record_the_exit_not_a_loss(self):
        """reap() runs on the scheduler thread and on request threads. When one pass has seen the process exit
        and the other looks at the same row just then, the row must still end as exited with its code."""
        p = W.spawn(self.env.store, 'cleanup', ['/bin/sh', '-c', 'exit 0'], self.tmp.name,
                    os.path.join(self.tmp.name, 'p.log'))
        X.wait_for(lambda: not X.pid_alive(p['pid']), tick=False)
        real = R.proc_update
        nested = []

        def racing(store, pid, only_state=None, **fields):
            if fields.get('state') == 'exited' and not nested:
                nested.append(1)
                W.reap(store)                           # the other pass, at the worst moment
            return real(store, pid, only_state=only_state, **fields)
        R.proc_update = racing
        try:
            W.reap(self.env.store)
        finally:
            R.proc_update = real
        self.assertEqual(nested, [1])
        row = R.proc_get(self.env.store, p['id'])
        self.assertEqual((row['state'], row['exit']), ('exited', 0))

    def test_stop_and_reap_at_once_record_the_stop(self):
        p = W.spawn(self.env.store, 'dev', ['/bin/sh', '-c', 'sleep 30'], self.tmp.name,
                    os.path.join(self.tmp.name, 'd.log'))
        real = R.proc_update
        nested = []

        def racing(store, pid, only_state=None, **fields):
            if fields.get('state') == 'stopped' and not nested:
                nested.append(1)
                W.reap(store)                           # a reap while the stop is being recorded
            return real(store, pid, only_state=only_state, **fields)
        R.proc_update = racing
        try:
            out = W.stop_process(self.env.store, R.proc_get(self.env.store, p['id']), grace=2)
        finally:
            R.proc_update = real
        self.assertEqual(nested, [1])
        self.assertEqual(out['state'], 'stopped')
        self.assertFalse(X.pid_alive(p['pid']))

    def test_meta_writes_do_not_lose_updates(self):
        import threading
        board = {'issues': [{'workspaces': [{'id': f'w_local_{i}', 'worktree': None} for i in range(20)]}]}

        def go(i):
            W.patch_workspace(f'w_local_{i}', {'pinned': True}, board=board)
        ts = [threading.Thread(target=go, args=(i,)) for i in range(20)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        self.assertEqual(len(self.env.store.kv_get('workspace.meta')), 20)


class OpenTest(Base):
    def test_open_argv(self):
        rec = self.fake_cmd('open')
        run = self.done_run()
        wid = R.workspace_id(run['id'])
        with self.assertRaises(W.WorkspaceError) as cm:
            W.open_in(wid, 'editor')                     # no idea script, no editor set
        self.assertIn('editor', cm.exception.message)
        out = W.open_in(wid, 'terminal')
        self.assertEqual(X.read(rec).splitlines(), ['-a', 'Terminal', run['worktree']])
        self.assertEqual(out['argv'][0], os.path.join(self.bin, 'open'))
        W.open_in(wid, 'finder')
        self.assertEqual(X.read(rec).splitlines(), ['-a', 'Finder', run['worktree']])
        idea = self.fake_cmd('idea')
        W.open_in(wid, 'editor')
        self.assertEqual(X.read(idea).splitlines(), [run['worktree']])
        S.patch({'editor': 'Visual Studio Code', 'terminal_app': 'iTerm'}, allow_locked=True)
        W.open_in(wid, 'editor')
        self.assertEqual(X.read(rec).splitlines(), ['-a', 'Visual Studio Code', run['worktree']])
        W.open_in(wid, 'terminal')
        self.assertEqual(X.read(rec).splitlines(), ['-a', 'iTerm', run['worktree']])
        with self.assertRaises(W.WorkspaceError):
            W.open_in(wid, 'rm -rf')


class MetaDuplicateTest(Base):
    def test_patch_hub_and_other(self):
        run = self.done_run()
        wid = R.workspace_id(run['id'])
        out = W.patch_workspace(wid, {'name': '  Home page redesign ', 'pinned': True})
        self.assertEqual(out['workspace'], {'id': wid, 'name': 'Home page redesign', 'pinned': True, 'archived': False})
        r = D.get(run['id'])['run']
        self.assertEqual((r['name'], r['pinned'], r['archived']), ('Home page redesign', True, False))
        W.patch_workspace(wid, {'archived': True, 'name': None})
        r = D.get(run['id'])['run']
        self.assertEqual((r['name'], r['archived']), (None, True))
        board = {'issues': [{'workspaces': [{'id': 'w_local_x', 'worktree': None}]}]}
        out = W.patch_workspace('w_local_x', {'pinned': True}, board=board)
        self.assertEqual(out['workspace']['pinned'], True)
        self.assertEqual(self.env.store.kv_get('workspace.meta')['w_local_x'], {'pinned': True})
        for body in ({'pinned': 'yes'}, {'color': 1}, {}):
            with self.assertRaises(W.WorkspaceError):
                W.patch_workspace(wid, body)

    def test_duplicate(self):
        run = self.done_run()
        out = W.duplicate(R.workspace_id(run['id']))
        new = out['run']
        self.assertNotEqual(new['id'], run['id'])
        self.assertEqual((new['issue_id'], new['profile'], new['budget_usd'], new['duplicate_of']),
                         (run['issue_id'], run['profile'], run['budget_usd'], run['id']))
        self.assertNotEqual(new['branch'] or 'x', run['branch'])
        board = {'issues': [{'workspaces': [{'id': 'w_local_x', 'worktree': None}]}]}
        with self.assertRaises(W.WorkspaceError):
            W.duplicate('w_local_x', board=board)


class DeleteTest(Base):
    def test_needs_confirm(self):
        run = self.done_run()
        with self.assertRaises(W.WorkspaceError) as cm:
            W.delete_workspace(R.workspace_id(run['id']))
        self.assertIn('confirm', cm.exception.message)

    def test_merged_branch_is_deleted(self):
        run = self.done_run()
        out = W.delete_workspace(R.workspace_id(run['id']), confirm=True)
        self.assertTrue(out['deleted'])
        self.assertEqual(out['repos'][0]['worktree_removed'], True)
        self.assertEqual(out['repos'][0]['branch_deleted'], True)
        self.assertFalse(os.path.exists(run['worktree']))
        self.assertEqual(X.git('branch', '--list', run['branch'], cwd=self.env.repo), '')
        self.assertTrue(R.get(self.env.store, run['id'])['deleted_at'])
        from agent_hub.discover import runs as DR
        recs, _ = DR.discover(D._load_cfg())
        self.assertNotIn(run['id'], [r.native_id for r in recs])
        with self.assertRaises(W.WorkspaceError) as cm:
            W.delete_workspace(R.workspace_id(run['id']), confirm=True)
        self.assertEqual(cm.exception.status, 404)

    def test_unmerged_branch_kept_unless_force(self):
        run = self.done_run()
        X.write(os.path.join(run['worktree'], 'new.txt'), 'x')
        X.git('add', '.', cwd=run['worktree'])
        X.git('commit', '-m', 'work', cwd=run['worktree'])
        out = W.delete_workspace(R.workspace_id(run['id']), confirm=True)
        self.assertTrue(out['repos'][0]['worktree_removed'])
        self.assertFalse(out['repos'][0]['branch_deleted'])
        self.assertIn('is not merged into', out['repos'][0]['note'])
        self.assertIn(run['branch'], X.git('branch', '--list', run['branch'], cwd=self.env.repo))
        # a second run whose unmerged branch goes with force=1
        self.env.add_issue('i_hand_2', 'HUB-8', 'Second')
        run2 = self.done_run('i_hand_2')
        X.write(os.path.join(run2['worktree'], 'b.txt'), 'y')
        X.git('add', '.', cwd=run2['worktree'])
        X.git('commit', '-m', 'work2', cwd=run2['worktree'])
        out = W.delete_workspace(R.workspace_id(run2['id']), confirm=True, force=True)
        self.assertTrue(out['repos'][0]['branch_deleted'])
        self.assertEqual(X.git('branch', '--list', run2['branch'], cwd=self.env.repo), '')

    def test_dirty_worktree_kept_without_force(self):
        run = self.done_run()
        X.write(os.path.join(run['worktree'], 'README.md'), 'changed\n')
        out = W.delete_workspace(R.workspace_id(run['id']), confirm=True)
        self.assertFalse(out['deleted'])
        self.assertFalse(out['repos'][0]['worktree_removed'])
        self.assertTrue(os.path.isdir(run['worktree']))
        self.assertIsNone(R.get(self.env.store, run['id'])['deleted_at'])

    def test_delete_stops_dev_and_running_run(self):
        self.env.set_ctl(wait_file=self.env.wait_path())
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        X.wait_for(lambda: D.get(run['id'])['run']['state'] == 'running')
        out = W.delete_workspace(R.workspace_id(run['id']), confirm=True, force=True)
        self.assertTrue(out['deleted'])
        self.assertEqual(R.get(self.env.store, run['id'])['state'], 'stopped')

    def test_multi_repo_delete(self):
        second = X.make_repo(self.env.repos_root, 'second')
        self.repo_conf('second', path=second)
        run = self.done_run(repos=['agent-hub', 'second'])
        out = W.delete_workspace(R.workspace_id(run['id']), confirm=True)
        self.assertTrue(out['deleted'])
        self.assertEqual([r['repo'] for r in out['repos']], ['agent-hub', 'second'])
        for e in run['repos']:
            self.assertFalse(os.path.exists(e['worktree']))
        self.assertFalse(os.path.exists(os.path.dirname(run['repos'][0]['worktree'])))


class WorktreesTest(Base):
    def test_list_and_cleanup_orphans(self):
        run = self.done_run()
        orphan = os.path.join(self.env.repo, '.claude', 'worktrees', 'hub-orphan')
        X.git('worktree', 'add', '-b', 'hub/orphan', orphan, cwd=self.env.repo)
        other = os.path.join(self.tmp.name, 'not-hub')
        X.git('worktree', 'add', '-b', 'mine', other, cwd=self.env.repo)
        rows = {os.path.realpath(w['path']): w for w in W.list_worktrees()['worktrees']}
        self.assertNotIn(os.path.realpath(other), rows)                 # only hub worktrees
        mine = rows[os.path.realpath(run['worktree'])]
        self.assertEqual((mine['run_id'], mine['issue_id'], mine['orphaned']), (run['id'], 'i_hand_1', False))
        self.assertGreater(mine['size_kb'], 0)
        o = rows[os.path.realpath(orphan)]
        self.assertEqual((o['run_id'], o['orphaned'], o['branch'], o['repo']), (None, True, 'hub/orphan', 'agent-hub'))
        dry = W.cleanup_worktrees(dry_run=True)
        self.assertEqual([os.path.realpath(w['path']) for w in dry['would_remove']], [os.path.realpath(orphan)])
        self.assertTrue(os.path.isdir(orphan))
        out = W.cleanup_worktrees(dry_run=False)
        self.assertEqual([os.path.realpath(w['path']) for w in out['removed']], [os.path.realpath(orphan)])
        self.assertFalse(os.path.exists(orphan))
        self.assertTrue(os.path.isdir(run['worktree']))
        self.assertTrue(os.path.isdir(other))
        self.assertIn('hub/orphan', X.git('branch', '--list', 'hub/orphan', cwd=self.env.repo))   # branches stay

    def test_worktree_being_created_is_not_an_orphan(self):
        # a run that is still preparing (queued / starting) owns hub-<its slug> even before it is recorded
        R.insert(self.env.store, {'id': 'r_race000001', 'issue_id': 'i_hand_1', 'profile': 'opus', 'runner': 'claude-print',
                                  'repo': 'agent-hub', 'repo_path': self.env.repo, 'slug': 'race-1', 'state': 'starting'})
        wt = os.path.join(self.env.repo, '.claude', 'worktrees', 'hub-race-1')
        X.git('worktree', 'add', '-b', 'hub/race-1', wt, cwd=self.env.repo)
        row = next(w for w in W.list_worktrees()['worktrees'] if os.path.realpath(w['path']) == os.path.realpath(wt))
        self.assertEqual((row['orphaned'], row['run_id']), (False, 'r_race000001'))
        out = W.cleanup_worktrees(dry_run=False)
        self.assertEqual(out['removed'], [])
        self.assertTrue(os.path.isdir(wt))

    def test_worktree_recorded_before_copy_files(self):
        X.write(os.path.join(self.env.repo, '.env.local'), 'x')
        self.repo_conf(copy_files=['.env.local'])
        seen = []
        real = W.copy_files

        def spy(src, dst, files, copied_files=None):
            rows = [r for r in R.all_runs(self.env.store) if r['state'] == 'starting']
            seen.append([(r.get('worktree'), r.get('branch')) for r in rows])
            return real(src, dst, files, copied_files=copied_files)
        W.copy_files = spy
        try:
            run = self.done_run()
        finally:
            W.copy_files = real
        self.assertEqual(seen, [[(run['worktree'], run['branch'])]])

    def test_dirty_orphan_kept(self):
        orphan = os.path.join(self.env.repo, '.claude', 'worktrees', 'hub-dirty')
        X.git('worktree', 'add', '-b', 'hub/dirty', orphan, cwd=self.env.repo)
        X.write(os.path.join(orphan, 'README.md'), 'dirty\n')
        out = W.cleanup_worktrees(dry_run=False)
        self.assertEqual(out['removed'], [])
        self.assertEqual(len(out['kept']), 1)
        self.assertTrue(os.path.isdir(orphan))


if __name__ == '__main__':
    unittest.main()
