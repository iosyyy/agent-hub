"""Track I in dispatch: setup / cleanup processes, copy_files, local exclude, multi-repo, approve mode, executors,
extra_args and new sessions — with the fake runner (no model is ever called)."""
import json
import os
import sys
import tempfile
import types
import unittest
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dispatchfix as X  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import runs as R  # noqa: E402


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name)
        os.environ['AGENT_HUB_WORKSPACES'] = os.path.join(self.tmp.name, 'workspaces')

    def tearDown(self):
        self.env.close()
        self.tmp.cleanup()

    def repo_conf(self, name='agent-hub', **kw):
        self.env.config['repos'].setdefault(name, {}).update(kw)
        self.env.write_config()

    def state(self, rid):
        return D.get(rid)['run']

    def wait_state(self, rid, *states, timeout=15):
        return X.wait_for(lambda: self.state(rid) if self.state(rid)['state'] in states else None, timeout)

    def procs(self, rid, kind=None):
        return [p for p in R.processes(self.env.store, run_id=rid) if kind is None or p['kind'] == kind]


class SetupCleanupTest(Base):
    def test_setup_then_agent_then_cleanup(self):
        self.repo_conf(setup_script='echo setting-up; echo $AGENT_HUB_RUN_ID > setup-ran.txt; sleep 0.3',
                       cleanup_script='echo cleaning > cleanup-ran.txt; echo cleaned')
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        self.assertEqual(run['state'], 'starting')
        self.assertEqual(run['phase'], 'setup')
        self.assertEqual(self.env.calls(), [])                  # the agent waits for setup
        done = self.wait_state(run['id'], 'done')
        wt = done['worktree']
        self.assertEqual(X.read(os.path.join(wt, 'setup-ran.txt')).strip(), run['id'])
        setup = self.procs(run['id'], 'setup')
        self.assertEqual(len(setup), 1)
        self.assertEqual((setup[0]['state'], setup[0]['exit']), ('exited', 0))
        self.assertEqual(os.path.realpath(setup[0]['cwd']), os.path.realpath(wt))
        self.assertIn('setting-up', X.read(setup[0]['log']))
        agent = self.procs(run['id'], 'agent')
        self.assertEqual([(p['state'], p['exit']) for p in agent], [('exited', 0)])
        X.wait_for(lambda: [p for p in self.procs(run['id'], 'cleanup') if p['state'] == 'exited'])
        cl = self.procs(run['id'], 'cleanup')[0]
        self.assertEqual(cl['exit'], 0)
        self.assertIn('cleaned', X.read(cl['log']))
        self.assertTrue(os.path.exists(os.path.join(wt, 'cleanup-ran.txt')))
        # the order: setup ended before the agent started
        self.assertLessEqual(setup[0]['ended_at'], agent[0]['started_at'] + 0.5)
        # the run carries its processes
        kinds = [p['kind'] for p in D.get(run['id'])['run']['processes']]
        self.assertEqual(kinds[:2], ['setup', 'agent'])
        self.assertIn('cleanup', kinds)

    def test_setup_failure_fails_the_run_without_agent(self):
        self.repo_conf(setup_script='echo npm broke >&2; exit 3')
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        failed = self.wait_state(run['id'], 'failed')
        self.assertIn('Setup script failed', failed['error'])
        self.assertIn('exit code 3', failed['error'])
        self.assertIn('npm broke', failed['error'])
        self.assertEqual(self.env.calls(), [])

    def test_stop_during_setup_kills_it(self):
        self.repo_conf(setup_script='sleep 30')
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        X.wait_for(lambda: self.procs(run['id'], 'setup'))
        pid = self.procs(run['id'], 'setup')[0]['pid']
        stopped = D.stop(run['id'])
        self.assertEqual(stopped['state'], 'stopped')
        self.assertEqual(self.procs(run['id'], 'setup')[0]['state'], 'stopped')
        X.wait_for(lambda: not X.pid_alive(pid), tick=False)
        D.tick()
        self.assertEqual(self.env.calls(), [])


class PrepareTest(Base):
    def test_copy_files_and_exclude(self):
        X.write(os.path.join(self.env.repo, '.env.local'), 'SECRET=1\n')
        os.makedirs(os.path.join(self.env.repo, 'conf'))
        X.write(os.path.join(self.env.repo, 'conf', 'dev.json'), '{}')
        self.repo_conf(copy_files=['.env.local', 'conf/dev.json', 'missing.txt'])
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        done = self.wait_state(run['id'], 'done')
        wt = done['worktree']
        self.assertEqual(X.read(os.path.join(wt, '.env.local')), 'SECRET=1\n')
        self.assertTrue(os.path.isfile(os.path.join(wt, 'conf', 'dev.json')))
        log = ' '.join(e['text'] for e in D.get(run['id'])['log'])
        self.assertIn('.env.local', log)
        self.assertIn('missing.txt', log)
        # .live-progress/ is ignored by git through the local exclude file, once
        exclude = X.git('rev-parse', '--path-format=absolute', '--git-path', 'info/exclude', cwd=wt)
        self.assertEqual([x for x in X.read(exclude).splitlines() if x.strip() == '.live-progress/'], ['.live-progress/'])
        self.assertTrue(os.path.isdir(os.path.join(wt, '.live-progress')))
        self.assertNotIn('.live-progress', X.git('status', '--porcelain', '--untracked-files=all', cwd=wt))
        self.env.add_issue('i_hand_2', 'HUB-8', 'Second')
        run2 = D.start('i_hand_2', 'opus', budget_usd=1)
        self.wait_state(run2['id'], 'done')
        self.assertEqual([x for x in X.read(exclude).splitlines() if x.strip() == '.live-progress/'], ['.live-progress/'])
        self.assertNotIn('.live-progress', X.git('ls-files', '--others', '--exclude-standard', cwd=self.env.repo))
        # the worktrees under <repo>/.claude/worktrees/ do not show up in the user's own checkout either, once listed
        self.assertNotIn('.claude', X.git('status', '--porcelain', cwd=self.env.repo))
        self.assertEqual([x for x in X.read(exclude).splitlines() if x.strip() == '/.claude/worktrees/'],
                         ['/.claude/worktrees/'])


class CopyFilesSafetyTest(Base):
    def test_escapes_and_links_refused_and_copies_excluded(self):
        outside = os.path.join(self.tmp.name, 'outside-secret.txt')
        X.write(outside, 'TOP SECRET')
        X.write(os.path.join(self.env.repo, '.env.local'), 'A=1\n')
        os.symlink(outside, os.path.join(self.env.repo, 'link-out'))
        os.makedirs(os.path.join(self.env.repo, 'cfg'))
        X.write(os.path.join(self.env.repo, 'cfg', 'ok.json'), '{}')
        os.symlink(outside, os.path.join(self.env.repo, 'cfg', 'evil'))
        os.symlink('ok.json', os.path.join(self.env.repo, 'cfg', 'alias.json'))
        self.repo_conf(copy_files=['../outside-secret.txt', outside, 'link-out', 'cfg', '.env.local'])
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        done = self.wait_state(run['id'], 'done')
        wt = done['worktree']
        self.assertEqual(X.read(os.path.join(wt, '.env.local')), 'A=1\n')
        self.assertTrue(os.path.isfile(os.path.join(wt, 'cfg', 'ok.json')))
        self.assertTrue(os.path.islink(os.path.join(wt, 'cfg', 'alias.json')))        # an inside link stays a link
        self.assertFalse(os.path.lexists(os.path.join(wt, 'cfg', 'evil')))           # a link out is never copied
        self.assertFalse(os.path.lexists(os.path.join(wt, 'link-out')))
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, 'outside-secret.txt.copy')))
        for root, dirs, files in os.walk(wt):
            for f in files:
                p = os.path.join(root, f)
                if not os.path.islink(p) and '.git' not in p.split(os.sep):
                    self.assertNotEqual(X.read(p) if os.path.getsize(p) < 100 else '', 'TOP SECRET', p)
        log = ' '.join(e['text'] for e in D.get(run['id'])['log'])
        self.assertIn('../outside-secret.txt', log)
        self.assertIn('link-out', log)
        self.assertIn('cfg/evil', log)
        # copied files never show up for `git add -A`
        status = X.git('status', '--porcelain', '--untracked-files=all', cwd=wt)
        self.assertNotIn('.env.local', status)
        self.assertNotIn('cfg/', status)

    def test_copy_function_reports_failures(self):
        from agent_hub import workspace_ops as W
        src = os.path.join(self.tmp.name, 'src')
        dst = os.path.join(self.tmp.name, 'dst')
        os.makedirs(src)
        os.makedirs(dst)
        X.write(os.path.join(src, 'a.txt'), 'a')
        X.write(os.path.join(src, 'locked.txt'), 'b')
        os.makedirs(os.path.join(dst, 'locked.txt'))           # a dir in the way -> OSError for that entry only
        copied, missing, failed = W.copy_files(src, dst, ['a.txt', 'locked.txt', 'nope', '/etc/hosts', '../x'])
        self.assertEqual(copied, ['a.txt'])
        self.assertEqual(missing, ['nope'])
        self.assertEqual([f[0] for f in failed], ['locked.txt', '/etc/hosts', '../x'])


class MultiRepoTest(Base):
    def test_worktree_per_repo_and_add_dir(self):
        second = X.make_repo(self.env.repos_root, 'second')
        self.repo_conf('second', path=second)
        run = D.start('i_hand_1', 'opus', budget_usd=1, repos=['agent-hub', 'second'])
        done = self.wait_state(run['id'], 'done')
        base = os.path.join(self.tmp.name, 'workspaces')
        self.assertEqual([r['repo'] for r in done['repos']], ['agent-hub', 'second'])
        wt1, wt2 = done['repos'][0]['worktree'], done['repos'][1]['worktree']
        self.assertTrue(wt1.startswith(base) and wt1.endswith('/agent-hub'))
        self.assertTrue(wt2.startswith(base) and wt2.endswith('/second'))
        self.assertEqual(os.path.dirname(wt1), os.path.dirname(wt2))
        self.assertEqual(done['worktree'], wt1)
        self.assertEqual(X.git('rev-parse', '--abbrev-ref', 'HEAD', cwd=wt2), done['repos'][1]['branch'])
        call = self.env.calls()[-1]
        a = call['argv']
        self.assertEqual(os.path.realpath(call['cwd']), os.path.realpath(wt1))
        self.assertEqual(a[a.index('--add-dir') + 1], wt2)
        self.assertEqual(a.count('--add-dir'), 1)
        self.assertIn(wt2, call['stdin'])

    def test_codex_add_dir(self):
        second = X.make_repo(self.env.repos_root, 'second')
        self.repo_conf('second', path=second)
        run = D.start('i_hand_1', 'codex', budget_usd=1, repos=['agent-hub', 'second'])
        done = self.wait_state(run['id'], 'done')
        a = self.env.calls()[-1]['argv']
        self.assertEqual(a[a.index('--add-dir') + 1], done['repos'][1]['worktree'])
        self.assertEqual(a[-1], '-')

    def test_bad_repos(self):
        for repos, word in ((['agent-hub', 'agent-hub'], 'twice'), (['agent-hub', 'nope'], 'nope'), ([], 'repos')):
            with self.assertRaises(D.DispatchError) as cm:
                D.start('i_hand_1', 'opus', budget_usd=1, repos=repos)
            self.assertIn(word, cm.exception.message)


class ApproveTest(Base):
    def setUp(self):
        super().setUp()
        self.seen = []
        mod = types.ModuleType('agent_hub.approvals')

        def claude_args(run_id):
            self.seen.append(run_id)
            p = os.path.join(self.env.data, 'runs', run_id, 'mcp.json')
            os.makedirs(os.path.dirname(p), exist_ok=True)
            X.write(p, json.dumps({'mcpServers': {'agent_hub': {'command': 'hub', 'args': ['mcp'],
                                                                'env': {'AGENT_HUB_RUN_ID': run_id}}}}))
            return ['--permission-prompt-tool', 'mcp__agent_hub__approve', '--mcp-config', p]
        mod.claude_args = claude_args
        sys.modules['agent_hub.approvals'] = mod

    def tearDown(self):
        sys.modules.pop('agent_hub.approvals', None)
        import agent_hub
        if hasattr(agent_hub, 'approvals'):
            delattr(agent_hub, 'approvals')
        super().tearDown()

    def test_argv_and_env(self):
        self.assertIn('approve', D.capabilities()['permission_modes'])
        run = D.start('i_hand_1', 'opus', budget_usd=1, permission_mode='approve')
        self.wait_state(run['id'], 'done')
        call = self.env.calls()[-1]
        a = call['argv']
        self.assertEqual(self.seen, [run['id']])
        self.assertEqual(a[a.index('--permission-prompt-tool') + 1], 'mcp__agent_hub__approve')
        self.assertEqual(a[a.index('--mcp-config') + 1], os.path.join(self.env.data, 'runs', run['id'], 'mcp.json'))
        self.assertEqual(a[a.index('--permission-mode') + 1], 'manual')     # the CLI's prompt-asking mode
        # prompts go to the tool: "host" said explicitly
        self.assertEqual(a[a.index('--permission-prompts') + 1], 'host')
        self.assertEqual(call['run_id'], run['id'])                         # env AGENT_HUB_RUN_ID
        self.assertEqual(R.get(self.env.store, run['id'])['mcp_config'], a[a.index('--mcp-config') + 1])

    def test_approve_with_profile_mcp(self):
        mcp = os.path.join(self.tmp.name, 'mine.json')
        X.write(mcp, '{"mcpServers": {}}')
        self.env.config['dispatch']['profiles'] = {'opus': {'executor': 'claude', 'model': 'm', 'mcp_config': mcp}}
        self.env.write_config()
        run = D.start('i_hand_1', 'opus', budget_usd=1, permission_mode='approve')
        self.wait_state(run['id'], 'done')
        a = self.env.calls()[-1]['argv']
        i = a.index('--mcp-config')
        self.assertEqual(a[i + 1:i + 3], [os.path.join(self.env.data, 'runs', run['id'], 'mcp.json'), mcp])
        self.assertEqual(a.count('--mcp-config'), 1)
        self.assertFalse(any('dangerously' in x or x == 'bypassPermissions' for x in a))

    def test_codex_refused(self):
        with self.assertRaises(D.DispatchError) as cm:
            D.start('i_hand_1', 'codex', budget_usd=1, permission_mode='approve')
        self.assertIn('Claude', cm.exception.message)


class ApproveMissingTest(Base):
    def test_501_without_module(self):
        sys.modules['agent_hub.approvals'] = None          # import fails like an uninstalled module
        try:
            self.assertNotIn('approve', D.capabilities()['permission_modes'])
            with self.assertRaises(D.DispatchError) as cm:
                D.start('i_hand_1', 'opus', budget_usd=1, permission_mode='approve')
            self.assertEqual(cm.exception.status, 501)
        finally:
            sys.modules.pop('agent_hub.approvals', None)


class ExecutorTest(Base):
    def test_extra_args_and_profile_mcp(self):
        mcp = os.path.join(self.tmp.name, 'mine.json')
        X.write(mcp, '{"mcpServers": {}}')
        self.env.config['dispatch']['profiles'] = {
            'opus': {'executor': 'claude', 'model': 'claude-opus-5-5', 'label': 'Opus',
                     'extra_args': ['--append-system-prompt', 'answer in English'], 'mcp_config': mcp}}
        self.env.write_config()
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        self.wait_state(run['id'], 'done')
        a = self.env.calls()[-1]['argv']
        self.assertEqual(a[a.index('--append-system-prompt') + 1], 'answer in English')
        self.assertEqual(a[a.index('--mcp-config') + 1], mcp)
        self.assertEqual(a[a.index('--model') + 1], 'claude-opus-5-5')

    def test_forbidden_extra_args_in_config_refused(self):
        self.env.config['dispatch']['profiles'] = {
            'opus': {'executor': 'claude', 'model': 'm', 'extra_args': ['--dangerously-skip-permissions']}}
        self.env.write_config()
        with self.assertRaises(D.DispatchError) as cm:
            D.start('i_hand_1', 'opus', budget_usd=1)
        self.assertIn('dangerously', cm.exception.message)

    def test_generic_executor(self):
        os.environ['AGENT_HUB_GEMINI_BIN'] = X.FAKE
        self.env.config['dispatch']['profiles'] = {'gem': {'executor': 'gemini', 'model': 'gemini-3-pro', 'label': 'G'}}
        self.env.write_config()
        caps = D.capabilities()
        self.assertIn(('gem', 'gemini', True), [(p['name'], p['executor'], p['available']) for p in caps['profiles']])
        run = D.start('i_hand_1', 'gem', budget_usd=1)
        done = self.wait_state(run['id'], 'done')
        self.assertEqual(done['executor'], 'gemini')
        a = self.env.calls()[-1]['argv']
        self.assertEqual(a[0], '-p')
        self.assertIn('HUB-7', a[1])                     # the prompt goes as the -p argument
        self.assertEqual(a[a.index('-m') + 1], 'gemini-3-pro')
        self.assertEqual(a[a.index('--output-format') + 1], 'stream-json')

    def test_uninstalled_executor(self):
        os.environ['AGENT_HUB_GEMINI_BIN'] = os.path.join(self.tmp.name, 'no-gemini')
        self.env.config['dispatch']['profiles'] = {'gem': {'executor': 'gemini', 'model': 'x'}}
        self.env.write_config()
        with self.assertRaises(D.DispatchError) as cm:
            D.start('i_hand_1', 'gem', budget_usd=1)
        self.assertIn('gemini', cm.exception.message)

    def test_removed_profile_is_skipped(self):
        self.env.config['dispatch']['profiles'] = {'sonnet': None}
        self.env.write_config()
        names = [p['name'] for p in D.capabilities()['profiles']]
        self.assertNotIn('sonnet', names)
        self.assertIn('opus', names)
        with self.assertRaises(D.DispatchError):
            D.start('i_hand_1', 'sonnet', budget_usd=1)


class NewSessionTest(Base):
    def test_fresh_session_same_worktree(self):
        run = D.start('i_hand_1', 'opus', budget_usd=2)
        done = self.wait_state(run['id'], 'done')
        first = done['session_id']
        self.assertEqual([s['session_id'] for s in done['sessions']], [first])
        D.message(run['id'], 'add one more line')
        d2 = self.wait_state(run['id'], 'done')
        self.assertEqual(d2['session_id'], first)
        self.assertEqual(d2['sessions'][0]['turns'], 2)
        ns = D.new_session(run['id'], 'redo it another way')
        self.assertNotEqual(ns['session_id'], first)
        d3 = self.wait_state(run['id'], 'done')
        uuid.UUID(d3['session_id'])
        self.assertEqual([s['session_id'] for s in d3['sessions']], [first, d3['session_id']])
        self.assertEqual([s['turns'] for s in d3['sessions']], [2, 1])
        call = self.env.calls()[-1]
        a = call['argv']
        self.assertNotIn('--resume', a)
        self.assertEqual(a[a.index('--session-id') + 1], d3['session_id'])
        self.assertEqual(call['stdin'], 'redo it another way')
        self.assertEqual(os.path.realpath(call['cwd']), os.path.realpath(done['worktree']))
        self.assertEqual(a[a.index('--max-budget-usd') + 1], f"{2 - 0.42 * 2:.2f}")      # what is left
        self.assertEqual(d3['turn'], 3)

    def test_codex_new_session_gets_thread_id(self):
        run = D.start('i_hand_1', 'codex', budget_usd=1)
        self.wait_state(run['id'], 'done')
        D.new_session(run['id'], 'start over')
        d = self.wait_state(run['id'], 'done')
        a = self.env.calls()[-1]['argv']
        self.assertNotIn('resume', a)
        self.assertEqual(len(d['sessions']), 2)
        self.assertTrue(d['sessions'][1]['session_id'])

    def test_refused_while_running_or_empty(self):
        self.env.set_ctl(wait_file=self.env.wait_path())
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        with self.assertRaises(D.DispatchError) as cm:
            D.new_session(run['id'], 'x')
        self.assertEqual(cm.exception.status, 409)
        self.env.release()
        self.wait_state(run['id'], 'done')
        with self.assertRaises(D.DispatchError):
            D.new_session(run['id'], '  ')


if __name__ == '__main__':
    unittest.main()


class ImagesTest(Base):
    def upload(self, name='shot.png'):
        d = os.path.join(self.env.data, 'uploads')
        os.makedirs(d, exist_ok=True)
        p = os.path.join(d, name)
        with open(p, 'wb') as fh:
            fh.write(b'\x89PNG\r\n')
        return p

    def test_start_and_message_mention_images(self):
        a, b = self.upload('a.png'), self.upload('b.png')
        run = D.start('i_hand_1', 'opus', budget_usd=1, images=[a])
        self.wait_state(run['id'], 'done')
        self.assertIn('Attached image: ' + os.path.realpath(a), self.env.calls()[-1]['stdin'])
        D.message(run['id'], 'look at this', images=[b])
        self.wait_state(run['id'], 'done')
        self.assertEqual(self.env.calls()[-1]['stdin'], 'look at this\n\nAttached image: ' + os.path.realpath(b))

    def test_paths_outside_uploads_refused(self):
        outside = os.path.join(self.tmp.name, 'x.png')
        X.write(outside, 'x')
        sneaky = os.path.join(self.env.data, 'uploads', '..', 'config.json')
        os.makedirs(os.path.join(self.env.data, 'uploads'), exist_ok=True)
        for imgs in ([outside], [sneaky], ['relative.png']):
            with self.assertRaises(D.DispatchError) as cm:
                D.start('i_hand_1', 'opus', budget_usd=1, images=imgs)
            self.assertEqual(cm.exception.message, 'The image is not in the uploads directory')
            self.assertEqual(cm.exception.status, 400)
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        self.wait_state(run['id'], 'done')
        with self.assertRaises(D.DispatchError) as cm:
            D.message(run['id'], 'x', images=[outside])
        self.assertEqual(cm.exception.message, 'The image is not in the uploads directory')
        self.assertEqual(D.get(run['id'])['run']['state'], 'done')


class InheritTest(Base):
    def test_sub_issue_starts_from_parent_branch(self):
        cols = {r[1] for r in self.env.store.db.execute('PRAGMA table_info(issue)')}
        if 'parent_id' not in cols:
            self.env.store.db.execute('ALTER TABLE issue ADD COLUMN parent_id TEXT')
        parent = D.start('i_hand_1', 'opus', budget_usd=1)
        pd = self.wait_state(parent['id'], 'done')
        X.write(os.path.join(pd['worktree'], 'parent.txt'), 'from parent')
        X.git('add', '.', cwd=pd['worktree'])
        X.git('commit', '-m', 'parent work', cwd=pd['worktree'])
        self.env.add_issue('i_child', 'HUB-9', 'Subtask')
        self.env.store.db.execute("UPDATE issue SET parent_id='i_hand_1' WHERE id='i_child'")
        child = D.start('i_child', 'opus', budget_usd=1)
        cd = self.wait_state(child['id'], 'done')
        self.assertEqual(cd['base'], pd['branch'])
        self.assertEqual(X.read(os.path.join(cd['worktree'], 'parent.txt')), 'from parent')
        self.assertNotEqual(cd['branch'], pd['branch'])

    def test_no_parent_column_is_fine(self):
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        self.assertEqual(self.wait_state(run['id'], 'done')['base'], 'origin/main')
