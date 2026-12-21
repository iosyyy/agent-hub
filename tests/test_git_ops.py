"""agent_hub.gitops against throw-away repos with a bare "origin": status, diff, commit, push, rebase, targets."""
import os
import subprocess
import tempfile
import unittest

from agent_hub import gitops as G

ISOLATE = {'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1'}


def sh(cwd, *args):
    r = subprocess.run(['git', '-C', cwd, *args], capture_output=True, text=True)
    if r.returncode != 0:
        raise AssertionError(f'git {args}: {r.stderr}')
    return r.stdout.strip()


def write(path, text, mode='w'):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, mode) as fh:
        fh.write(text)


def configure(d):
    sh(d, 'config', 'user.name', 'Test')
    sh(d, 'config', 'user.email', 't@example.com')
    sh(d, 'config', 'commit.gpgsign', 'false')


class Repos:
    """root/origin.git (bare), root/work (clone on branch feature), root/other (second clone to move main)."""

    def __init__(self, root):
        self.root = root
        self.origin = os.path.join(root, 'origin.git')
        subprocess.run(['git', 'init', '-q', '--bare', '-b', 'main', self.origin], check=True)
        seed = os.path.join(root, 'seed')
        subprocess.run(['git', 'init', '-q', '-b', 'main', seed], check=True)
        configure(seed)
        write(os.path.join(seed, 'a.txt'), 'one\ntwo\nthree\n')
        write(os.path.join(seed, 'old.txt'), ''.join(f'line {i}\n' for i in range(20)))
        sh(seed, 'add', '-A')
        sh(seed, 'commit', '-qm', 'init')
        sh(seed, 'remote', 'add', 'origin', self.origin)
        sh(seed, 'push', '-q', 'origin', 'main')
        self.work = self.clone('work')
        sh(self.work, 'checkout', '-qb', 'feature')
        self.other = self.clone('other')

    def clone(self, name):
        d = os.path.join(self.root, name)
        subprocess.run(['git', 'clone', '-q', self.origin, d], check=True, capture_output=True)
        configure(d)
        return d

    def commit(self, d, path, text, msg):
        write(os.path.join(d, path), text)
        sh(d, 'add', '-A')
        sh(d, 'commit', '-qm', msg)

    def advance_main(self, path='b.txt', text='from main\n', msg='main moves'):
        sh(self.other, 'checkout', '-q', 'main')
        sh(self.other, 'pull', '-q', 'origin', 'main')
        self.commit(self.other, path, text, msg)
        sh(self.other, 'push', '-q', 'origin', 'main')


class GitCase(unittest.TestCase):
    def setUp(self):
        self._env = {k: os.environ.get(k) for k in ISOLATE}
        os.environ.update(ISOLATE)
        self.tmp = tempfile.TemporaryDirectory()
        self.r = Repos(os.path.realpath(self.tmp.name))
        G.reset_caches()

    def tearDown(self):
        for k, v in self._env.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        self.tmp.cleanup()


class RootAndBase(GitCase):
    def test_repo_root_of_subdir(self):
        sub = os.path.join(self.r.work, 'pkg')
        os.makedirs(sub)
        self.assertEqual(G.repo_root(sub), self.r.work)

    def test_outside_checkout_is_400(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(G.GitOpError) as cm:
                G.repo_root(d)
            self.assertEqual(cm.exception.status, 400)
            self.assertIn('git', cm.exception.msg)
        with self.assertRaises(G.GitOpError):
            G.repo_root('/no/such/dir/at/all')

    def test_base_defaults_to_origin_default_branch(self):
        self.assertEqual(G.resolve_base(self.r.work), ('main', 'origin/main'))

    def test_stored_target_wins_and_accepts_origin_prefix(self):
        sh(self.r.other, 'checkout', '-qb', 'release')
        sh(self.r.other, 'push', '-q', 'origin', 'release')
        sh(self.r.work, 'fetch', '-q', 'origin')
        self.assertEqual(G.resolve_base(self.r.work, 'release'), ('release', 'origin/release'))
        self.assertEqual(G.resolve_base(self.r.work, 'origin/release'), ('release', 'origin/release'))

    def test_check_target_rejects_unknown_and_bad_names(self):
        with self.assertRaises(G.GitOpError) as cm:
            G.check_target(self.r.work, 'nope')
        self.assertEqual(cm.exception.status, 400)
        for bad in ('-x', 'a..b', 'a b', ''):
            with self.assertRaises(G.GitOpError):
                G.check_target(self.r.work, bad)
        self.assertEqual(G.check_target(self.r.work, 'main'), ('main', 'origin/main'))


class Status(GitCase):
    def test_clean_branch(self):
        s = G.status(self.r.work, pr_lookup=lambda d, b: None)
        self.assertEqual((s['branch'], s['base'], s['ahead'], s['behind']), ('feature', 'main', 0, 0))
        self.assertEqual(s['dirty'], [])
        self.assertFalse(s['rebase_in_progress'])
        self.assertEqual(s['conflicts'], [])
        self.assertTrue(s['remote'])
        self.assertIsNone(s['pr'])
        self.assertEqual(s['dir'], self.r.work)

    def test_ahead_behind_dirty(self):
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'feature work')
        self.r.commit(self.r.work, 'd.txt', 'd\n', 'more work')
        self.r.advance_main()
        sh(self.r.work, 'fetch', '-q', 'origin')
        write(os.path.join(self.r.work, 'a.txt'), 'changed\n')
        write(os.path.join(self.r.work, 'new.txt'), 'n\n')
        s = G.status(self.r.work, pr_lookup=lambda d, b: None)
        self.assertEqual((s['ahead'], s['behind']), (2, 1))
        self.assertIn({'path': 'a.txt', 'status': 'M'}, s['dirty'])
        self.assertIn({'path': 'new.txt', 'status': '??'}, s['dirty'])
        self.assertFalse(s['can']['rebase'])      # tracked change in the way
        self.assertFalse(s['can']['merge'])

    def test_no_remote(self):
        sh(self.r.work, 'remote', 'remove', 'origin')
        s = G.status(self.r.work, pr_lookup=lambda d, b: None)
        self.assertFalse(s['remote'])
        self.assertFalse(s['can']['push'])
        self.assertEqual(s['base'], 'main')

    def test_pr_lookup_is_used(self):
        pr = {'url': 'https://github.com/o/r/pull/7', 'number': 7, 'state': 'OPEN', 'draft': True, 'ci': {}, 'review': ''}
        s = G.status(self.r.work, pr_lookup=lambda d, b: pr if b == 'feature' else None)
        self.assertEqual(s['pr']['number'], 7)
        self.assertTrue(s['can']['pr_update'])
        self.assertFalse(s['can']['pr_create'])


class Diff(GitCase):
    def test_files_incl_untracked_rename_binary(self):
        self.r.commit(self.r.work, 'a.txt', 'one\nTWO\nthree\nfour\n', 'edit a')
        sh(self.r.work, 'mv', 'old.txt', 'renamed.txt')
        write(os.path.join(self.r.work, 'untracked.txt'), 'x\ny\n')
        write(os.path.join(self.r.work, 'img.bin'), '\x00\x01\x02binary', 'w')
        sh(self.r.work, 'add', 'img.bin')
        out = G.diff_files(self.r.work, 'origin/main')
        by = {f['path']: f for f in out}
        self.assertEqual(by['a.txt']['status'], 'M')
        self.assertEqual((by['a.txt']['adds'], by['a.txt']['dels']), (2, 1))
        self.assertEqual(by['renamed.txt']['status'], 'R')
        self.assertEqual(by['renamed.txt']['old_path'], 'old.txt')
        self.assertEqual(by['untracked.txt']['status'], 'A')
        self.assertEqual(by['untracked.txt']['adds'], 2)
        self.assertTrue(by['img.bin']['binary'])
        self.assertFalse(by['a.txt']['binary'])

    def test_non_utf8_content(self):
        with open(os.path.join(self.r.work, 'a.txt'), 'wb') as fh:
            fh.write(b'one\ncaf\xe9\nthree\n')
        by = {f['path']: f for f in G.diff_files(self.r.work, 'origin/main')}
        self.assertEqual((by['a.txt']['adds'], by['a.txt']['dels']), (1, 1))
        lines = G.diff_file(self.r.work, 'origin/main', 'a.txt')['hunks'][0]['lines']
        self.assertIn({'t': '+', 'a': None, 'b': 2, 'text': 'caf\ufffd'}, lines)
        self.assertEqual(G.line_text(self.r.work, 'origin/main', 'a.txt', 2), 'caf\ufffd')

    def test_deleted_file(self):
        os.remove(os.path.join(self.r.work, 'a.txt'))
        by = {f['path']: f for f in G.diff_files(self.r.work, 'origin/main')}
        self.assertEqual((by['a.txt']['status'], by['a.txt']['dels']), ('D', 3))

    def test_hunks_with_line_numbers(self):
        write(os.path.join(self.r.work, 'a.txt'), 'one\nTWO\nthree\n')
        d = G.diff_file(self.r.work, 'origin/main', 'a.txt', context=3)
        self.assertFalse(d['binary'])
        self.assertFalse(d['too_large'])
        lines = d['hunks'][0]['lines']
        self.assertIn({'t': '-', 'a': 2, 'b': None, 'text': 'two'}, lines)
        self.assertIn({'t': '+', 'a': None, 'b': 2, 'text': 'TWO'}, lines)
        self.assertIn({'t': ' ', 'a': 3, 'b': 3, 'text': 'three'}, lines)
        self.assertTrue(d['hunks'][0]['header'].startswith('@@ -1,3 +1,3 @@'))

    def test_hunks_untracked_and_binary(self):
        write(os.path.join(self.r.work, 'u.txt'), 'p\nq\n')
        d = G.diff_file(self.r.work, 'origin/main', 'u.txt')
        self.assertEqual([(x['t'], x['b'], x['text']) for x in d['hunks'][0]['lines']], [('+', 1, 'p'), ('+', 2, 'q')])
        write(os.path.join(self.r.work, 'z.bin'), '\x00\x00zz')
        self.assertTrue(G.diff_file(self.r.work, 'origin/main', 'z.bin')['binary'])

    def test_hunks_too_large(self):
        write(os.path.join(self.r.work, 'big.txt'), ''.join(f'{i}\n' for i in range(G.MAX_DIFF_LINES + 10)))
        d = G.diff_file(self.r.work, 'origin/main', 'big.txt')
        self.assertTrue(d['too_large'])
        self.assertEqual(d['hunks'], [])

    def test_file_path_safety(self):
        for bad in ('../x', '/etc/passwd', 'a/../../x', '', 'a\x00b'):
            with self.assertRaises(G.GitOpError) as cm:
                G.diff_file(self.r.work, 'origin/main', bad)
            self.assertEqual(cm.exception.status, 400)

    def test_ignored_file_is_not_read(self):
        write(os.path.join(self.r.work, '.gitignore'), 'secret.env\n')
        write(os.path.join(self.r.work, 'secret.env'), 'TOKEN=1\n')
        d = G.diff_file(self.r.work, 'origin/main', 'secret.env')
        self.assertEqual(d['hunks'], [])
        self.assertNotIn('secret.env', [f['path'] for f in G.diff_files(self.r.work, 'origin/main')])


class Actions(GitCase):
    def test_commit_everything(self):
        write(os.path.join(self.r.work, 'a.txt'), 'changed\n')
        write(os.path.join(self.r.work, 'n.txt'), 'n\n')
        res = G.commit(self.r.work, 'change a')
        self.assertEqual(len(res['commit']), 40)
        self.assertEqual(sh(self.r.work, 'status', '--porcelain'), '')
        self.assertEqual(sh(self.r.work, 'log', '-1', '--format=%s'), 'change a')

    def test_commit_nothing_is_400(self):
        with self.assertRaises(G.GitOpError) as cm:
            G.commit(self.r.work, 'x')
        self.assertEqual(cm.exception.status, 400)
        with self.assertRaises(G.GitOpError):
            G.commit(self.r.work, '   ')

    def test_push_to_bare_remote(self):
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'work')
        res = G.push(self.r.work, 'main')
        self.assertEqual(res['branch'], 'feature')
        self.assertEqual(sh(self.r.origin, 'rev-parse', 'feature'), sh(self.r.work, 'rev-parse', 'HEAD'))
        self.assertEqual(sh(self.r.work, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/feature')

    def test_push_refuses_base_branch_and_never_forces(self):
        sh(self.r.work, 'checkout', '-q', 'main')
        with self.assertRaises(G.GitOpError) as cm:
            G.push(self.r.work, 'main')
        self.assertEqual(cm.exception.status, 400)
        # diverged remote branch: rejected, not forced
        sh(self.r.work, 'checkout', '-q', 'feature')
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'work')
        G.push(self.r.work, 'main')
        sh(self.r.work, 'reset', '-q', '--hard', 'HEAD~1')
        self.r.commit(self.r.work, 'c.txt', 'other\n', 'rewrite')
        with self.assertRaises(G.GitOpError) as cm:
            G.push(self.r.work, 'main')
        self.assertEqual(cm.exception.status, 409)
        self.assertNotEqual(sh(self.r.origin, 'rev-parse', 'feature'), sh(self.r.work, 'rev-parse', 'HEAD'))

    def test_rebase_clean(self):
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'work')
        self.r.advance_main()
        res = G.rebase(self.r.work, 'main', 'origin/main')
        self.assertTrue(res['ok'])
        s = G.status(self.r.work, pr_lookup=lambda d, b: None)
        self.assertEqual((s['ahead'], s['behind']), (1, 0))

    def test_rebase_conflict_then_abort(self):
        self.r.commit(self.r.work, 'a.txt', 'mine\n', 'mine')
        self.r.advance_main('a.txt', 'theirs\n', 'theirs')
        head = sh(self.r.work, 'rev-parse', 'HEAD')
        res = G.rebase(self.r.work, 'main', 'origin/main')
        self.assertFalse(res['ok'])
        self.assertEqual(res['conflicts'], ['a.txt'])
        self.assertIn('conflict', res['error'])
        s = G.status(self.r.work, pr_lookup=lambda d, b: None)
        self.assertTrue(s['rebase_in_progress'])
        self.assertEqual(s['conflicts'], ['a.txt'])
        self.assertEqual(G.conflicts(self.r.work), ['a.txt'])
        G.rebase_abort(self.r.work)
        self.assertEqual(sh(self.r.work, 'rev-parse', 'HEAD'), head)
        self.assertFalse(G.status(self.r.work, pr_lookup=lambda d, b: None)['rebase_in_progress'])
        with self.assertRaises(G.GitOpError) as cm:
            G.rebase_abort(self.r.work)
        self.assertEqual(cm.exception.status, 409)

    def test_rebase_refuses_dirty_tree(self):
        write(os.path.join(self.r.work, 'a.txt'), 'dirty\n')
        with self.assertRaises(G.GitOpError) as cm:
            G.rebase(self.r.work, 'main', 'origin/main')
        self.assertEqual(cm.exception.status, 409)

    def test_log_oneline(self):
        self.r.commit(self.r.work, 'c.txt', 'c\n', 'first change')
        self.assertIn('first change', G.log_oneline(self.r.work, 'origin/main'))


if __name__ == '__main__':
    unittest.main()
