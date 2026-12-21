"""Review fixes for agent_hub.gitops: literal pathspecs, read failures / timeouts raise instead of looking clean,
push rejection classes, size checks before reading, and timeouts kill the whole process group."""
import os
import shutil
import tempfile
import textwrap
import time

from agent_hub import gitops as G

from .test_git_ops import GitCase, sh, write

FAKE_GIT = textwrap.dedent('''\
    #!/bin/sh
    case "$FAKE_GIT_MODE" in
      sleep) sleep 5 & echo $! > "$FAKE_GIT_PIDFILE"; sleep 5 ;;
      fail) echo "fatal: index file corrupt" >&2; exit 128 ;;
      *) exec "$REAL_GIT" "$@" ;;
    esac
''')


class LiteralPathspecs(GitCase):
    def test_magic_names_are_literal(self):
        for name, text in (('*', 'star\n'), ('[a].txt', 'bracket\n'), (':x', 'colon\n')):
            write(os.path.join(self.r.work, name), text)
        sh(self.r.work, 'add', '-A')
        sh(self.r.work, 'commit', '-qm', 'odd names')
        write(os.path.join(self.r.work, 'a.txt'), 'changed\n')
        paths = [f['path'] for f in G.diff_files(self.r.work, 'origin/main')]
        self.assertEqual(sorted(paths), sorted(['*', '[a].txt', ':x', 'a.txt']))
        for name, text in (('*', 'star'), ('[a].txt', 'bracket'), (':x', 'colon')):
            d = G.diff_file(self.r.work, 'origin/main', name)
            self.assertEqual([ln['text'] for h in d['hunks'] for ln in h['lines']], [text], name)

    def test_magic_names_untracked(self):
        write(os.path.join(self.r.work, '*'), 'star\n')
        write(os.path.join(self.r.work, 'u.txt'), 'u\n')
        d = G.diff_file(self.r.work, 'origin/main', '*')
        self.assertEqual([ln['text'] for h in d['hunks'] for ln in h['lines']], ['star'])


class FakeGit(GitCase):
    def setUp(self):
        super().setUp()
        self.bin = tempfile.mkdtemp()
        p = os.path.join(self.bin, 'git')
        with open(p, 'w') as fh:
            fh.write(FAKE_GIT)
        os.chmod(p, 0o755)
        self.pidfile = os.path.join(self.bin, 'pid')
        self._saved = {k: os.environ.get(k) for k in ('PATH', 'REAL_GIT', 'FAKE_GIT_MODE', 'FAKE_GIT_PIDFILE')}
        os.environ.update(REAL_GIT=shutil.which('git'), FAKE_GIT_PIDFILE=self.pidfile,
                          PATH=self.bin + os.pathsep + os.environ['PATH'])
        self._timeout = G.READ_TIMEOUT

    def tearDown(self):
        G.READ_TIMEOUT = self._timeout
        for k, v in self._saved.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        shutil.rmtree(self.bin, ignore_errors=True)
        super().tearDown()

    def mode(self, m):
        os.environ['FAKE_GIT_MODE'] = m

    def test_failures_raise_502(self):
        self.mode('fail')
        for fn in (lambda: G.dirty(self.r.work), lambda: G.conflicts(self.r.work),
                   lambda: G.ahead_behind(self.r.work, 'origin/main'), lambda: G.rebase_in_progress(self.r.work),
                   lambda: G.status(self.r.work, pr_lookup=lambda d, b: None)):
            with self.assertRaises(G.GitOpError) as cm:
                fn()
            self.assertEqual(cm.exception.status, 502)
            self.assertIn('index file corrupt', cm.exception.msg)

    def test_timeout_raises_504_and_kills_the_group(self):
        G.READ_TIMEOUT = 0.5
        self.mode('sleep')
        t = time.time()
        with self.assertRaises(G.GitOpError) as cm:
            G.dirty(self.r.work)
        self.assertEqual(cm.exception.status, 504)
        self.assertIn('timed out', cm.exception.msg)
        self.assertLess(time.time() - t, 3)
        with open(self.pidfile) as fh:
            pid = int(fh.read())
        for _ in range(40):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        else:
            self.fail('grandchild of the timed-out git is still alive')

    def test_rebase_dirty_check_does_not_pass_on_timeout(self):
        G.READ_TIMEOUT = 0.5
        self.mode('sleep')
        with self.assertRaises(G.GitOpError) as cm:
            G.rebase(self.r.work, 'main', 'origin/main')
        self.assertEqual(cm.exception.status, 504)


class PushRejections(GitCase):
    def test_protected_branch_is_502_with_remote_message(self):
        hook = os.path.join(self.r.origin, 'hooks', 'pre-receive')
        with open(hook, 'w') as fh:
            fh.write('#!/bin/sh\necho "protected branch: feature is locked" >&2\nexit 1\n')
        os.chmod(hook, 0o755)
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'work')
        with self.assertRaises(G.GitOpError) as cm:
            G.push(self.r.work, 'main')
        self.assertEqual(cm.exception.status, 502)
        self.assertIn('protected branch', cm.exception.msg)


class Sizes(GitCase):
    def test_big_untracked_file_is_not_counted(self):
        write(os.path.join(self.r.work, 'big.txt'), 'x\n' * (G.COUNT_MAX_BYTES // 2 + 10))
        read = []
        orig = G._read_worktree
        G._read_worktree = lambda d, p: read.append(p) or orig(d, p)
        try:
            by = {f['path']: f for f in G.diff_files(self.r.work, 'origin/main')}
        finally:
            G._read_worktree = orig
        self.assertIsNone(by['big.txt']['adds'])
        self.assertFalse(by['big.txt']['binary'])
        self.assertNotIn('big.txt', read)

    def test_big_file_diff_is_refused_before_running_it(self):
        self.r.commit(self.r.work, 'huge.txt', 'a\n', 'small first')
        write(os.path.join(self.r.work, 'huge.txt'), 'y' * (G.MAX_DIFF_BYTES + 10))
        calls = []
        orig = G.git
        G.git = lambda d, *a, **kw: calls.append(a) or orig(d, *a, **kw)
        try:
            d = G.diff_file(self.r.work, 'origin/main', 'huge.txt')
        finally:
            G.git = orig
        self.assertTrue(d['too_large'])
        self.assertFalse([a for a in calls if a[:1] == ('diff',) and any(str(x).startswith('-U') for x in a)])
        write(os.path.join(self.r.work, 'u.big'), 'z' * (G.MAX_DIFF_BYTES + 10))
        self.assertTrue(G.diff_file(self.r.work, 'origin/main', 'u.big')['too_large'])
