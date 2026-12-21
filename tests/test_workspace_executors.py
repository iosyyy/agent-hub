"""Track I: executors (command templates, detection, extra_args allow-list) and slash commands."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import executors as E  # noqa: E402


def fake_bin(d, name):
    p = os.path.join(d, name)
    with open(p, 'w') as fh:
        fh.write('#!/bin/sh\necho fake\n')
    os.chmod(p, 0o755)
    return p


class DetectTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old_path = os.environ.get('PATH')
        self.old_env = {k: os.environ.get(k) for k in ('AGENT_HUB_CLAUDE_BIN', 'AGENT_HUB_CODEX_BIN')}
        self.bin = os.path.join(self.tmp.name, 'bin')
        os.makedirs(self.bin)
        os.environ['PATH'] = self.bin + ':/usr/bin:/bin'
        for k in self.old_env:
            os.environ.pop(k, None)

    def tearDown(self):
        os.environ['PATH'] = self.old_path
        for k, v in self.old_env.items():
            if v is not None:
                os.environ[k] = v
        self.tmp.cleanup()

    def test_all_eight_listed(self):
        names = [e['name'] for e in E.list_executors({}, fallbacks=False)]
        self.assertEqual(names, ['claude', 'codex', 'gemini', 'opencode', 'amp', 'cursor-agent', 'copilot', 'qwen'])

    def test_detection_by_path(self):
        fake_bin(self.bin, 'gemini')
        cfg = {'dispatch': {'claude_bin': os.path.join(self.bin, 'claude-missing')}}
        rows = {e['name']: e for e in E.list_executors(cfg, fallbacks=False)}
        self.assertTrue(rows['gemini']['installed'])
        self.assertEqual(rows['gemini']['path'], os.path.join(self.bin, 'gemini'))
        self.assertFalse(rows['qwen']['installed'])
        self.assertIsNone(rows['qwen']['path'])
        self.assertFalse(rows['claude']['installed'])
        for r in rows.values():
            self.assertIn('resume', r)
            self.assertIn('unverified', r)
            self.assertTrue(r['label'])
        # claude / codex were checked against their --help on this machine; the rest against their docs
        self.assertFalse(rows['claude']['unverified'])
        self.assertIn('docs', rows['gemini']['checked'])

    def test_codex_from_config(self):
        p = fake_bin(self.bin, 'my-codex')
        rows = {e['name']: e for e in E.list_executors({'dispatch': {'codex_bin': p}}, fallbacks=False)}
        self.assertTrue(rows['codex']['installed'])
        self.assertEqual(rows['codex']['path'], p)

    def test_generic_argv(self):
        a = E.build_argv('gemini', '/x/gemini', model='gemini-3-pro', prompt='Do things', add_dirs=['/w/b'])
        self.assertEqual(a[0], '/x/gemini')
        self.assertEqual(a[a.index('-p') + 1], 'Do things')
        self.assertEqual(a[a.index('--output-format') + 1], 'stream-json')
        self.assertEqual(a[a.index('-m') + 1], 'gemini-3-pro')
        self.assertEqual(a[a.index('--include-directories') + 1], '/w/b')
        r = E.build_argv('gemini', '/x/gemini', model='', prompt='again', session='s1', resume=True)
        self.assertNotIn('-m', r)
        self.assertEqual(r[r.index('--resume') + 1], 's1')
        for name in E.ORDER:
            if name in ('claude', 'codex'):
                continue
            argv = E.build_argv(name, '/b/' + name, model='m', prompt='p', session='s', resume=True)
            self.assertFalse(any(x in E.FORBIDDEN_TOKENS for x in argv), name)
            self.assertFalse(any('dangerously' in x or x in ('--yolo', '--force', '-f', 'yolo') for x in argv), name)

    def test_amp_and_opencode_resume(self):
        a = E.build_argv('amp', '/b/amp', prompt='p', session='T-1', resume=True)
        self.assertEqual(a[1:4], ['threads', 'continue', 'T-1'])
        o = E.build_argv('opencode', '/b/opencode', model='anthropic/x', prompt='p', session='ses_1', resume=True)
        self.assertEqual(o[1], 'run')
        self.assertEqual(o[o.index('--session') + 1], 'ses_1')
        self.assertEqual(o[-1], 'p')


class ExtraArgsTest(unittest.TestCase):
    def ok(self, ex, args):
        self.assertEqual(E.check_extra_args(ex, args), args)

    def bad(self, ex, args, word=''):
        with self.assertRaises(E.ExecutorError) as cm:
            E.check_extra_args(ex, args)
        self.assertIn(word, cm.exception.message)
        return cm.exception.message

    def test_allowed(self):
        self.ok('claude', ['--append-system-prompt', 'answer in English', '--max-turns', '30', '--effort=high'])
        self.ok('codex', ['-c', 'model_reasoning_effort="high"', '-c', 'service_tier="priority"', '--search'])
        self.ok('claude', ['--allowedTools', 'Read', '--effort', 'high'])
        self.ok('claude', [])

    def test_tightened(self):
        # bare Bash would allow any shell command without asking
        for v in ('Bash', 'Bash(*)', 'Read,Bash', 'Edit Bash(*)', 'Bash(:*)'):
            self.bad('claude', ['--allowedTools', v], 'Bash')
        self.ok('claude', ['--allowedTools', 'Bash(git status:*),Read'])
        self.bad('codex', ['--profile', 'x'], '--profile')
        self.bad('claude', ['--append-system-prompt', '-x'], '-x')
        self.bad('claude', ['--max-turns', '-3'], '-3')
        tmp = tempfile.mkdtemp()
        try:
            inside = os.path.join(tmp, 'repo', 'sub')
            os.makedirs(inside)
            roots = [os.path.join(tmp, 'repo')]
            self.assertEqual(E.check_extra_args('claude', ['--add-dir', inside], roots=roots), ['--add-dir', inside])
            self.assertEqual(E.check_extra_args('codex', ['--add-dir=' + inside], roots=roots), ['--add-dir=' + inside])
            for d in ('/', os.path.expanduser('~'), os.path.join(tmp, 'repo', 'missing'), tmp, 'relative'):
                with self.assertRaises(E.ExecutorError) as cm:
                    E.check_extra_args('claude', ['--add-dir', d], roots=roots)
                self.assertIn('--add-dir', cm.exception.message)
        finally:
            import shutil
            shutil.rmtree(tmp)

    def test_double_dash_before_positional_prompt(self):
        o = E.build_argv('opencode', '/b/opencode', model='m', prompt='-rf looks like an option')
        self.assertEqual(o[-2:], ['--', '-rf looks like an option'])
        c = E.build_argv('cursor-agent', '/b/cursor-agent', model='m', prompt='p', session='c1', resume=True)
        self.assertEqual(c[-2:], ['--', 'p'])
        self.assertLess(c.index('--resume'), c.index('--'))
        g = E.build_argv('gemini', '/b/gemini', prompt='-p')          # prompt is an option value there
        self.assertEqual(g[g.index('-p') + 1], '-p')
        self.assertNotIn('--', g)

    def test_refused(self):
        self.bad('claude', ['--dangerously-skip-permissions'], 'dangerously')
        self.bad('claude', ['--permission-mode', 'bypassPermissions'], 'bypassPermissions')
        self.bad('claude', ['--append-system-prompt', 'x bypassPermissions'], 'bypassPermissions')
        self.bad('codex', ['--dangerously-bypass-approvals-and-sandbox'], 'dangerously')
        self.bad('codex', ['-c', 'sandbox_mode="danger-full-access"'], 'danger-full-access')
        self.bad('codex', ['-c', 'approval_policy="never"'], 'approval_policy')
        self.bad('claude', ['--max-turns'], '--max-turns')
        self.bad('claude', ['stray'], 'stray')
        self.bad('claude', ['--mcp-config', '/x.json'], '--mcp-config')
        self.bad('gemini', ['--yolo'])
        self.bad('claude', 'not-a-list')
        self.bad('claude', [3])


class SlashCommandsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = self.tmp.name
        self.home = os.path.join(t, 'home')
        self.repo = os.path.join(t, 'repo')
        os.makedirs(os.path.join(self.home, '.claude', 'commands', 'git'))
        os.makedirs(os.path.join(self.home, '.claude', 'skills', 'deploy'))
        os.makedirs(os.path.join(self.home, '.codex', 'prompts'))
        os.makedirs(os.path.join(self.repo, '.claude', 'commands'))

        def w(p, text):
            with open(p, 'w') as fh:
                fh.write(text)
        w(os.path.join(self.home, '.claude', 'commands', 'review.md'),
          '---\ndescription: Review the current changes\n---\nReview $ARGUMENTS\n')
        w(os.path.join(self.home, '.claude', 'commands', 'git', 'sync.md'), 'Sync with main.\n')
        w(os.path.join(self.home, '.claude', 'skills', 'deploy', 'SKILL.md'),
          '---\nname: deploy\ndescription: Deploy the app\n---\nbody\n')
        w(os.path.join(self.repo, '.claude', 'commands', 'test.md'), '# Run the tests\nrun them\n')
        w(os.path.join(self.home, '.codex', 'prompts', 'plan.md'), '---\ndescription: Write a plan\n---\nplan\n')

    def tearDown(self):
        self.tmp.cleanup()

    def test_claude(self):
        rows = E.slash_commands('claude', home=self.home, repo_dirs=[self.repo])
        by = {r['name']: r for r in rows}
        self.assertEqual(by['/review']['description'], 'Review the current changes')
        self.assertEqual(by['/review']['scope'], 'user')
        self.assertEqual(by['/git:sync']['description'], 'Sync with main.')
        self.assertEqual(by['/test']['scope'], 'project')
        self.assertEqual(by['/test']['description'], 'Run the tests')
        self.assertEqual(by['/deploy']['scope'], 'skill')
        self.assertEqual(by['/deploy']['description'], 'Deploy the app')

    def test_codex(self):
        rows = E.slash_commands('codex', home=self.home)
        self.assertEqual(rows, [{'name': '/prompts:plan', 'description': 'Write a plan', 'scope': 'user'}])

    def test_other_and_unknown(self):
        self.assertEqual(E.slash_commands('gemini', home=self.home), [])
        with self.assertRaises(E.ExecutorError):
            E.slash_commands('nope', home=self.home)


if __name__ == '__main__':
    unittest.main()
