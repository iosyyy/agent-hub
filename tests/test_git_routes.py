"""§ G git routes over HTTP (in-process server, temp data dir, temp repos with a bare origin, a fake `gh` on PATH,
a stub agent_hub.dispatch): workspace -> dir resolution and path safety, status, diff, commit, push, rebase,
abort, resolve-with-agent, target, PR create / update / comments, merge refused."""
import http.client
import json
import os
import sys
import tempfile
import textwrap
import threading
import types
import unittest

from agent_hub import config, gitops
from agent_hub.server import plugins as P
from agent_hub.server import routes_git as RG
from tests import restore_dispatch  # noqa: E402

from .test_git_ops import ISOLATE, Repos, sh, write
from .test_legacy_fixture import free_ports

ENV_KEYS = ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT', 'PATH', 'FAKE_GH_DIR', 'FAKE_GH_SLOW') + tuple(ISOLATE)

FAKE_GH = textwrap.dedent('''\
    #!/usr/bin/env python3
    import json, os, sys
    d = os.environ['FAKE_GH_DIR']
    args = sys.argv[1:]
    stdin = sys.stdin.read() if '--body-file' in args else ''
    with open(os.path.join(d, 'calls.jsonl'), 'a') as fh:
        fh.write(json.dumps({'argv': args, 'stdin': stdin, 'cwd': os.getcwd()}) + '\\n')
    pr_file = os.path.join(d, 'pr.json')
    if args[:2] == ['pr', 'list']:
        print(json.dumps([json.load(open(pr_file))] if os.path.exists(pr_file) else []))
    elif args[:2] == ['pr', 'create']:
        if os.environ.get('FAKE_GH_SLOW'):
            import time; time.sleep(1)
        pr = {'number': 12, 'url': 'https://github.com/o/r/pull/12', 'state': 'OPEN', 'isDraft': True,
              'reviewDecision': '', 'statusCheckRollup': [], 'title': args[args.index('--title') + 1]}
        json.dump(pr, open(pr_file, 'w'))
        print('https://github.com/o/r/pull/12')
    elif args[:2] == ['pr', 'edit']:
        print('https://github.com/o/r/pull/12')
    elif args[:1] == ['api']:
        if '/pulls/' in args[-1]:
            print(json.dumps([{'user': {'login': 'rev'}, 'body': 'check for null here', 'path': 'a.txt', 'line': 2,
                               'html_url': 'https://github.com/o/r/pull/12#r1', 'created_at': '2026-12-19T02:00:00Z'}]))
        else:
            print(json.dumps([{'user': {'login': 'me'}, 'body': 'take a look', 'html_url': 'https://github.com/o/r/pull/12#c1',
                               'created_at': '2026-12-19T01:00:00Z'}]))
    else:
        sys.exit(2)
''')


class Stub(types.ModuleType):
    """agent_hub.dispatch stand-in that records message() calls."""

    def __init__(self):
        super().__init__('agent_hub.dispatch')
        self.calls = []
        self.delay = 0

    def message(self, run_id, text):
        if self.delay:
            import time
            time.sleep(self.delay)
        if run_id == 'r_busy':
            e = RuntimeError('It is still running; wait until it stops to send a message')
            e.status = 409
            raise e
        self.calls.append((run_id, text))
        return {'id': run_id, 'state': 'queued'}


class RouteCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._env = {k: os.environ.get(k) for k in ENV_KEYS}
        cls.data = tempfile.TemporaryDirectory()
        cls.app, cls.content = free_ports(2)
        os.environ.update({'AGENT_HUB_DATA': cls.data.name, 'AGENT_HUB_PORT': str(cls.app),
                           'AGENT_HUB_CONTENT_PORT': str(cls.content), **ISOLATE})
        config.reset()
        P.reset()
        from agent_hub.server.run import make_servers
        cls.a, cls.c = make_servers()
        threading.Thread(target=cls.a.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.a.shutdown()
        cls.a.server_close()
        cls.c.server_close()
        P.reset()
        for k, v in cls._env.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        config.reset()
        cls.data.cleanup()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = os.path.realpath(self.tmp.name)
        self.r = Repos(root)
        self.ghdir = os.path.join(root, 'gh')
        os.makedirs(os.path.join(self.ghdir, 'bin'))
        gh = os.path.join(self.ghdir, 'bin', 'gh')
        with open(gh, 'w') as fh:
            fh.write(FAKE_GH)
        os.chmod(gh, 0o755)
        os.environ['PATH'] = os.path.join(self.ghdir, 'bin') + os.pathsep + self._env['PATH']
        os.environ['FAKE_GH_DIR'] = self.ghdir
        self.outside = os.path.join(root, 'not-a-repo')
        os.makedirs(self.outside)
        self.sub = os.path.join(self.r.work, 'pkg')
        os.makedirs(self.sub)
        self.board = {'issues': [{'id': 'i_1', 'title': 'Fix the login button', 'workspaces': [
            {'id': 'w_run1', 'source': 'hub-run', 'title': 'run 1', 'worktree': self.r.work, 'branch': 'feature',
             'report': 'Fixed the login button', 'run': {'id': 'r_1', 'worktree': self.r.work, 'base': 'origin/main',
                                               'last_text': 'Fixed the login button, all tests pass'}},
            {'id': 'w_busy', 'source': 'hub-run', 'title': 'busy', 'worktree': self.r.work,
             'run': {'id': 'r_busy', 'worktree': self.r.work}},
            {'id': 'w_cli1', 'source': 'claude-cli', 'title': 'cli', 'cwd': self.sub, 'worktree': ''},
            {'id': 'w_out', 'source': 'codex', 'title': 'out', 'cwd': self.outside, 'worktree': ''},
            {'id': 'w_disc', 'source': 'desktop', 'title': 'desk', 'worktree': ''},
        ]}]}
        self._board, self._disc = RG.board, RG.discover_cwd
        RG.board = lambda: self.board
        RG.discover_cwd = lambda wid: self.r.work if wid == 'w_disc' else None
        self.stub = Stub()
        self._disp = sys.modules.get('agent_hub.dispatch')
        sys.modules['agent_hub.dispatch'] = self.stub
        gitops.reset_caches()

    def tearDown(self):
        RG.board, RG.discover_cwd = self._board, self._disc
        if self._disp is None:
            restore_dispatch()
        else:
            sys.modules['agent_hub.dispatch'] = self._disp
        os.environ['PATH'] = self._env['PATH']
        os.environ.pop('FAKE_GH_SLOW', None)
        self.tmp.cleanup()

    def req(self, method, path, body=None, headers=None, raw=False):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=60)
        h = {'Host': f'127.0.0.1:{self.app}', 'X-Agent-Hub': '1', 'Content-Type': 'application/json'}
        h.update(headers or {})
        data = json.dumps(body if body is not None else {}).encode() if method != 'GET' else None
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        b = r.read()
        if raw:
            return r.status, b, dict(r.getheaders())
        return r.status, json.loads(b)

    def parallel(self, n, method, path, body=None):
        out = []
        ts = [threading.Thread(target=lambda: out.append(self.req(method, path, body))) for _ in range(n)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        return out

    def gh_calls(self):
        p = os.path.join(self.ghdir, 'calls.jsonl')
        if not os.path.exists(p):
            return []
        with open(p) as fh:
            return [json.loads(x) for x in fh]


class Resolve(RouteCase):
    def test_hub_run_worktree(self):
        st, j = self.req('GET', '/api/v2/workspaces/w_run1/git')
        self.assertEqual(st, 200, j)
        self.assertEqual((j['dir'], j['branch'], j['base']), (self.r.work, 'feature', 'main'))
        self.assertIn('can', j)

    def test_session_cwd_inside_checkout(self):
        st, j = self.req('GET', '/api/v2/workspaces/w_cli1/git')
        self.assertEqual((st, j['dir']), (200, self.r.work))

    def test_discovered_cwd_fallback(self):
        st, j = self.req('GET', '/api/v2/workspaces/w_disc/git')
        self.assertEqual((st, j['dir']), (200, self.r.work))

    def test_dir_outside_any_repo_is_400(self):
        st, j = self.req('GET', '/api/v2/workspaces/w_out/git')
        self.assertEqual(st, 400)
        self.assertIn('git', j['error'])
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_out/git/commit', {'message': 'x'})[0], 400)

    def test_unknown_workspace_is_404(self):
        st, j = self.req('GET', '/api/v2/workspaces/w_nope/git')
        self.assertEqual(st, 404)
        self.assertIn('w_nope', j['error'])

    def test_writes_need_header(self):
        st, _ = self.req('POST', '/api/v2/workspaces/w_run1/git/commit', {'message': 'x'}, headers={'X-Agent-Hub': ''})
        self.assertEqual(st, 403)


class StatusAndDiff(RouteCase):
    def test_status_counts_and_pr(self):
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'work')
        self.r.advance_main()
        sh(self.r.work, 'fetch', '-q', 'origin')
        st, j = self.req('GET', '/api/v2/workspaces/w_run1/git')
        self.assertEqual((j['ahead'], j['behind'], j['pr']), (1, 1, None))
        self.assertTrue(j['remote'])
        self.assertFalse(j['can']['merge'])
        self.assertEqual(j['merge_blocked'], 'By your rules, PRs are not merged')

    def test_diff_list_and_file(self):
        write(os.path.join(self.r.work, 'a.txt'), 'one\nTWO\nthree\n')
        write(os.path.join(self.r.work, 'u.txt'), 'u\n')
        st, j = self.req('GET', '/api/v2/workspaces/w_run1/diff')
        self.assertEqual(st, 200)
        self.assertEqual(j['base'], 'main')
        self.assertEqual({f['path']: f['status'] for f in j['files']}, {'a.txt': 'M', 'u.txt': 'A'})
        st, j = self.req('GET', '/api/v2/workspaces/w_run1/diff?file=a.txt&context=1')
        self.assertEqual(st, 200)
        self.assertIn({'t': '+', 'a': None, 'b': 2, 'text': 'TWO'}, j['hunks'][0]['lines'])
        st, j = self.req('GET', '/api/v2/workspaces/w_run1/diff?file=../../etc/passwd')
        self.assertEqual(st, 400)


class Actions(RouteCase):
    def test_commit_and_push(self):
        write(os.path.join(self.r.work, 'a.txt'), 'changed\n')
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/commit', {'message': 'change a'})
        self.assertEqual((st, j['ok']), (200, True), j)
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/commit', {'message': 'change a'})
        self.assertEqual(st, 400)
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/push')
        self.assertEqual((st, j['branch']), (200, 'feature'), j)
        self.assertEqual(sh(self.r.origin, 'rev-parse', 'feature'), sh(self.r.work, 'rev-parse', 'HEAD'))

    def test_rebase_conflict_resolve_with_agent_and_abort(self):
        self.r.commit(self.r.work, 'a.txt', 'mine\n', 'mine')
        self.r.advance_main('a.txt', 'theirs\n', 'theirs')
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/rebase')
        self.assertEqual(st, 200)
        self.assertEqual((j['ok'], j['conflicts']), (False, ['a.txt']))
        self.assertIn('conflict', j['error'])
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/resolve-with-agent')
        self.assertEqual((st, j['via']), (200, 'run'), j)
        run_id, text = self.stub.calls[-1]
        self.assertEqual(run_id, 'r_1')
        self.assertIn('Resolve the rebase conflicts', text)
        self.assertIn('a.txt', text)
        st, j = self.req('POST', '/api/v2/workspaces/w_cli1/git/resolve-with-agent')
        self.assertEqual((st, j['via']), (200, 'copy'))
        self.assertIn('a.txt', j['text'])
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/rebase/abort')
        self.assertEqual(st, 200, j)
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_run1/git/rebase/abort')[0], 409)
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_run1/git/resolve-with-agent')[0], 409)

    def test_rebase_clean_with_onto(self):
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'work')
        self.r.advance_main()
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/rebase', {'onto': 'main'})
        self.assertEqual((st, j['ok']), (200, True), j)
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_run1/git/rebase', {'onto': 'nope'})[0], 400)

    def test_target_change_is_stored(self):
        sh(self.r.other, 'checkout', '-qb', 'release')
        sh(self.r.other, 'push', '-q', 'origin', 'release')
        sh(self.r.work, 'fetch', '-q', 'origin')
        st, j = self.req('POST', '/api/v2/workspaces/w_cli1/git/target', {'base': 'release'})
        self.assertEqual((st, j['base']), (200, 'release'), j)
        self.assertEqual(self.req('GET', '/api/v2/workspaces/w_cli1/git')[1]['base'], 'release')
        self.assertEqual(self.req('GET', '/api/v2/workspaces/w_run1/git')[1]['base'], 'main')
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_cli1/git/target', {'base': 'nope'})[0], 400)
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_cli1/git/target', {})[0], 400)

    def test_merge_refused(self):
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/merge')
        self.assertEqual((st, j['error']), (403, 'By your rules, PRs are not merged'))


class PullRequests(RouteCase):
    def test_create_builds_draft_from_issue_report_and_log(self):
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'fix login button')
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/pr', {'draft': True})
        self.assertEqual(st, 200, j)
        self.assertEqual((j['pr']['number'], j['pr']['url']), (12, 'https://github.com/o/r/pull/12'))
        self.assertEqual(sh(self.r.origin, 'rev-parse', 'feature'), sh(self.r.work, 'rev-parse', 'HEAD'))
        create = [c for c in self.gh_calls() if c['argv'][:2] == ['pr', 'create']][0]
        argv = create['argv']
        self.assertIn('--draft', argv)
        self.assertEqual(argv[argv.index('--base') + 1], 'main')
        self.assertEqual(argv[argv.index('--head') + 1], 'feature')
        self.assertEqual(argv[argv.index('--title') + 1], 'Fix the login button')
        self.assertIn('Fixed the login button, all tests pass', create['stdin'])
        self.assertIn('fix login button', create['stdin'])
        self.assertEqual(os.path.realpath(create['cwd']), self.r.work)
        # second create: the branch already has a PR
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/pr', {})
        self.assertEqual(st, 409)
        st, j = self.req('GET', '/api/v2/workspaces/w_run1/git')
        self.assertEqual(j['pr']['number'], 12)
        self.assertTrue(j['can']['pr_update'])

    def test_create_with_given_title_body_and_non_draft_refused(self):
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'x')
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_run1/git/pr', {'draft': False})[0], 400)
        st, j = self.req('POST', '/api/v2/workspaces/w_cli1/git/pr', {'title': 'My title', 'body': 'My description'})
        self.assertEqual(st, 200, j)
        create = [c for c in self.gh_calls() if c['argv'][:2] == ['pr', 'create']][0]
        self.assertEqual(create['argv'][create['argv'].index('--title') + 1], 'My title')
        self.assertEqual(create['stdin'], 'My description')

    def test_update_and_comments(self):
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_run1/git/pr/update', {'title': 't'})[0], 404)
        self.assertEqual(self.req('GET', '/api/v2/workspaces/w_run1/git/pr/comments')[0], 404)
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'x')
        self.req('POST', '/api/v2/workspaces/w_run1/git/pr', {})
        self.r.commit(self.r.work, 'd.txt', 'd\n', 'more')
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/pr/update', {'title': 'New title', 'body': 'New description'})
        self.assertEqual(st, 200, j)
        self.assertEqual(sh(self.r.origin, 'rev-parse', 'feature'), sh(self.r.work, 'rev-parse', 'HEAD'))
        edit = [c for c in self.gh_calls() if c['argv'][:2] == ['pr', 'edit']][0]
        self.assertEqual(edit['argv'][:3], ['pr', 'edit', '12'])
        self.assertIn('New title', edit['argv'])
        self.assertEqual(edit['stdin'], 'New description')
        st, j = self.req('GET', '/api/v2/workspaces/w_run1/git/pr/comments')
        self.assertEqual(st, 200, j)
        self.assertEqual([c['author'] for c in j['comments']], ['me', 'rev'])
        self.assertEqual((j['comments'][1]['path'], j['comments'][1]['line']), ('a.txt', 2))

    def test_double_click_creates_one_pr(self):
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'x')
        os.environ['FAKE_GH_SLOW'] = '1'
        res = self.parallel(2, 'POST', '/api/v2/workspaces/w_run1/git/pr', {})
        self.assertEqual(sorted(st for st, _ in res), [200, 409], res)
        self.assertEqual(len([c for c in self.gh_calls() if c['argv'][:2] == ['pr', 'create']]), 1)

    def test_no_gh_is_501_before_push(self):
        os.environ['PATH'] = '/usr/bin:/bin'
        orig = gitops.gh_bin
        gitops.gh_bin = lambda: None
        try:
            self.r.commit(self.r.work, 'c.txt', 'c\n', 'x')
            st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/pr', {})
            self.assertEqual(st, 501)
            self.assertEqual(sh(self.r.work, 'ls-remote', 'origin', 'refs/heads/feature'), '')
        finally:
            gitops.gh_bin = orig


class MergeSwitchOff(RouteCase):
    def test_merge_without_rule_is_not_offered(self):
        p = os.path.join(self.data.name, 'config.json')
        with open(p, 'w') as fh:
            json.dump({'dispatch': {'never_merge': False}}, fh)
        try:
            st, j = self.req('POST', '/api/v2/workspaces/w_run1/git/merge')
            self.assertEqual(st, 501)
        finally:
            os.remove(p)


if __name__ == '__main__':
    unittest.main()
