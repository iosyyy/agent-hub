"""Track E: what start() refuses, worktrees with and without origin, repo paths, capabilities, the prompt."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dispatchfix as X  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub.model import SessionRecord  # noqa: E402


class Base(unittest.TestCase):
    env_kw = {}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name, **self.env_kw)

    def tearDown(self):
        self.env.close()
        self.tmp.cleanup()

    def refused(self, *a, status=400, **kw):
        with self.assertRaises(D.DispatchError) as cm:
            D.start(*a, **kw)
        self.assertEqual(cm.exception.status, status)
        self.assertEqual(D.list_runs(), [])
        return cm.exception.message


class RefuseTest(Base):
    def test_bypass_permissions_refused(self):
        self.assertIn('bypassPermissions', self.refused('i_hand_1', 'opus', permission_mode='bypassPermissions'))
        self.assertIn('Unsupported', self.refused('i_hand_1', 'opus', permission_mode='dontAsk'))

    def test_unknown_profile(self):
        self.assertIn('No such agent profile', self.refused('i_hand_1', 'gpt-9'))

    def test_budget_checks(self):
        self.assertIn('greater than 0', self.refused('i_hand_1', 'opus', budget_usd=0))
        self.assertIn('greater than 0', self.refused('i_hand_1', 'opus', budget_usd=-1))
        self.assertIn('number', self.refused('i_hand_1', 'opus', budget_usd='lots'))
        self.assertIn('$20', self.refused('i_hand_1', 'opus', budget_usd=20.01))
        self.env.config['dispatch']['max_budget_usd'] = 5
        self.env.write_config()
        self.assertIn('$5', self.refused('i_hand_1', 'opus', budget_usd=6))

    def test_budget_missing_without_default_means_no_limit(self):
        self.env.config['dispatch']['budget_usd'] = None
        self.env.write_config()
        self.assertIsNone(D._budget(self.env.config, None))
        self.assertIsNone(D._budget(self.env.config, ''))
        self.assertIn('number', self.refused('i_hand_1', 'opus', budget_usd=True))
        self.env.config['dispatch']['budget_usd'] = 4
        self.env.write_config()
        self.assertEqual(D._budget(self.env.config, None), 4)      # a configured default still applies

    def test_no_repo_path(self):
        self.env.add_issue('i_x', '', 'backend thing', repo='backend')      # in config, no local path anywhere
        self.assertIn('No local checkout of backend found', self.refused('i_x', 'opus'))
        self.assertIn('No local checkout of nowhere found', self.refused('i_hand_1', 'opus', repo='nowhere'))

    def test_no_repo_on_issue(self):
        self.env.add_issue('i_y', '', 'no repo', repo=None)
        self.assertIn('has no repo', self.refused('i_y', 'opus', repo=''))

    def test_unknown_issue(self):
        self.refused('i_missing', 'opus', repo='agent-hub', status=404)

    def test_no_runner_binary(self):
        self.env.config['dispatch']['claude_bin'] = os.path.join(self.tmp.name, 'no-such-claude')
        self.env.write_config()
        self.assertIn('Cannot find the claude command', self.refused('i_hand_1', 'opus'))
        caps = D.capabilities()
        self.assertFalse(next(p for p in caps['profiles'] if p['name'] == 'opus')['available'])
        self.assertTrue(caps['dispatch'])           # codex is still there


class NoOriginTest(Base):
    env_kw = {'origin': False}

    def test_worktree_from_local_default_branch(self):
        run = D.start('i_hand_1', 'opus')
        X.wait_for(lambda: D.get(run['id'])['run']['state'] == 'done')
        r = D.get(run['id'])['run']
        self.assertEqual(r['base'], 'main')
        self.assertTrue(os.path.isdir(r['worktree']))
        self.assertEqual(X.git('rev-parse', 'HEAD', cwd=r['worktree']), X.git('rev-parse', 'main', cwd=self.env.repo))


class WorktreeTest(Base):
    def test_origin_head_missing_falls_back_to_main_and_fetches(self):
        X.git('remote', 'set-head', 'origin', '-d', cwd=self.env.repo)
        # a new commit on the remote must be in the worktree (fetch before branching)
        seed = os.path.join(self.env.repos_root, 'agent-hub-seed')
        X.write(os.path.join(seed, 'NEW.md'), 'new\n')
        X.git('add', '.', cwd=seed)
        X.git('commit', '-m', 'new', cwd=seed)
        X.git('push', 'origin', 'main', cwd=seed)
        wt, branch, base, note = D.prepare_worktree(self.env.repo, 'abc')
        self.assertEqual((base, branch, note), ('origin/main', 'hub/abc', ''))
        self.assertTrue(os.path.isfile(os.path.join(wt, 'NEW.md')))
        # no upstream: a push could never go to origin/main by accident
        r = subprocess.run(['git', '-C', wt, 'rev-parse', '--abbrev-ref', '@{u}'], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)

    def test_fetch_failure_uses_local_ref(self):
        X.git('remote', 'set-url', 'origin', os.path.join(self.tmp.name, 'gone.git'), cwd=self.env.repo)
        wt, _, base, note = D.prepare_worktree(self.env.repo, 'off')
        self.assertEqual(base, 'origin/main')
        self.assertIn('Could not fetch origin/main', note)

    def test_worktree_error_fails_the_run(self):
        X.git('branch', 'hub/dup', cwd=self.env.repo)
        with self.assertRaises(D.DispatchError) as cm:
            D.prepare_worktree(self.env.repo, 'dup')
        self.assertIn('Could not create the worktree', cm.exception.message)


class RepoPathTest(Base):
    def test_infer_from_session_cwd_with_matching_origin_and_cache(self):
        h5 = X.make_repo(self.tmp.name, 'h5-checkout')
        X.git('remote', 'set-url', 'origin', 'git@github.com:acme/acme-h5.git', cwd=h5)
        X.git('worktree', 'add', '-b', 'side', os.path.join(h5, '.claude', 'worktrees', 'side'), cwd=h5)
        recs = [SessionRecord(source='desktop', native_id='local_1', title='t',
                              cwd=os.path.join(h5, '.claude', 'worktrees', 'side')),
                SessionRecord(source='desktop', native_id='local_2', title='t', cwd='/nonexistent/dir')]
        caps = D.capabilities(records=recs)
        by = {r['name']: r for r in caps['repos']}
        self.assertEqual(os.path.realpath(by['acme-h5']['path']), os.path.realpath(h5))     # main checkout
        self.assertEqual(by['agent-hub']['path'], self.env.repo)                                     # config path
        self.assertIsNone(by['acme-backend']['path'])
        # cached: found again without records
        by2 = {r['name']: r for r in D.capabilities()['repos']}
        self.assertEqual(by2['acme-h5']['path'], by['acme-h5']['path'])
        self.assertEqual(D.repo_key(D._load_cfg(), 'h5'), 'acme-h5')
        self.assertEqual(D.repo_key(D._load_cfg(), 'acme/acme-h5'), 'acme-h5')

    def test_gh_slug(self):
        for u in ('git@github.com:Org/Repo.git', 'https://github.com/Org/Repo', 'https://github.com/Org/Repo.git/',
                  'ssh://git@github.com/Org/Repo.git'):
            self.assertEqual(D._gh_slug(u), 'org/repo', u)


class CapabilitiesTest(Base):
    def test_shape(self):
        caps = D.capabilities()
        self.assertTrue(caps['write'])
        self.assertTrue(caps['dispatch'])
        self.assertEqual(caps['permission_modes'],
                         ['default', 'acceptEdits', 'plan', 'auto'] + (['approve'] if D.approvals_module() else []))
        self.assertEqual(caps['default_profile'], 'opus')
        self.assertIsNone(caps['default_budget_usd'])      # no default budget = no limit
        self.assertEqual(caps['default_permission_mode'], 'auto')
        self.assertEqual(caps['caps'], {'global': 2, 'per_repo_writer': 1})
        p = caps['profiles'][0]
        self.assertEqual(set(p) >= {'name', 'label', 'model', 'cap', 'running', 'queued'}, True)
        self.assertEqual({r['name'] for r in caps['repos']} >= {'agent-hub', 'acme-h5'}, True)
        self.assertEqual(set(caps['switches']), {'browser_notifications', 'sound', 'auto_dispatch_new_issues',
                                                 'publish_docs_to_claude_ai'})

    def test_no_dispatch_without_repo_paths(self):
        self.env.config['repos'] = {}
        self.env.write_config()
        cfg = dict(D._load_cfg())
        cfg['repos'] = {'x': {'short': 'x', 'github': 'o/x'}}
        caps = D.capabilities(cfg)
        self.assertFalse(caps['dispatch'])
        self.assertEqual(caps['dispatch_note'], 'No local path found for any repo')

    def test_no_dispatch_without_binaries(self):
        os.environ['AGENT_HUB_CLAUDE_BIN'] = os.path.join(self.tmp.name, 'none')
        os.environ['AGENT_HUB_CODEX_BIN'] = os.path.join(self.tmp.name, 'none')
        caps = D.capabilities()
        self.assertFalse(caps['dispatch'])
        self.assertEqual(caps['dispatch_note'], 'No claude / codex command found')

    def test_env_binary_wins(self):
        os.environ['AGENT_HUB_CLAUDE_BIN'] = X.FAKE
        self.env.config['dispatch']['claude_bin'] = '/nope'
        self.env.write_config()
        self.assertEqual(D.runner_bin(D._load_cfg(), 'claude-print'), X.FAKE)


class PromptTest(unittest.TestCase):
    def test_every_placeholder_in_the_template_is_known(self):
        import re
        tpl = D._template_text({})          # the leading HTML comment is dropped
        names = set(re.findall(r'\{([a-z_]+)\}', tpl))
        self.assertEqual(names - set(D.PLACEHOLDERS), set())
        self.assertEqual(set(D.PLACEHOLDERS) - names, set())

    def test_untitled_task_asks_the_agent_to_name_it(self):
        run = {'issue_id': 'i_u_1', 'issue_key': 'HUB-3', 'title': '', 'budget_usd': None}
        p = D.build_prompt({}, run, 'fix it')
        self.assertIn('This task has no title yet', p)
        self.assertIn('task=HUB-3', p)
        self.assertIn('meta --task HUB-3 --title', p)
        self.assertIn('Budget: no cap.', p)
        self.assertNotIn('has no title yet', D.build_prompt({}, dict(run, title='Has a title'), 'fix it'))

    def test_fill_leaves_other_braces(self):
        out = D.fill_prompt('{title} {"ts":"x"} {unknown}', {'title': 'T'})
        self.assertEqual(out, 'T {"ts":"x"} {unknown}')

    def test_child_env_drops_session_links_only(self):
        keys = ('CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_USE_BEDROCK', 'ANTHROPIC_API_KEY_TEST_MARK')
        saved = {k: os.environ.get(k) for k in keys}
        os.environ['CLAUDECODE'] = '1'
        os.environ['CLAUDE_CODE_SESSION_ID'] = 'abc'
        os.environ['CLAUDE_CODE_USE_BEDROCK'] = '1'
        os.environ['ANTHROPIC_API_KEY_TEST_MARK'] = 'k'
        try:
            env = D._child_env({'id': 'r_1', 'turn': 2})
            self.assertNotIn('CLAUDECODE', env)
            self.assertNotIn('CLAUDE_CODE_SESSION_ID', env)
            self.assertEqual(env['CLAUDE_CODE_USE_BEDROCK'], '1')
            self.assertEqual(env['ANTHROPIC_API_KEY_TEST_MARK'], 'k')
            self.assertEqual((env['AGENT_HUB_RUN_ID'], env['AGENT_HUB_RUN_TURN']), ('r_1', '2'))
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v


if __name__ == '__main__':
    unittest.main()


class CliTest(Base):
    def cli(self, *args):
        return subprocess.run([sys.executable, '-m', 'agent_hub.dispatch_cli'] + list(args), cwd=D.REPO_DIR,
                              capture_output=True, text=True, timeout=60)

    def test_start_watch_get_and_error(self):
        r = self.cli('start', 'i_hand_1', '--profile', 'sonnet', '--budget', '1')
        self.assertEqual(r.returncode, 0, r.stderr)
        run = json.loads(r.stdout)
        self.assertIn(run['state'], ('running', 'done'))
        w = self.cli('watch')
        self.assertEqual(w.returncode, 0, w.stderr)
        self.assertEqual(D.get(run['id'])['run']['state'], 'done')
        g = json.loads(self.cli('get', run['id'], '--tail', '3').stdout)
        self.assertEqual(len(g['log']), 3)
        bad = self.cli('start', 'i_hand_1', '--profile', 'opus', '--mode', 'bypassPermissions')
        self.assertEqual(bad.returncode, 2)
        self.assertIn('bypassPermissions', bad.stderr)
