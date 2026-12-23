"""Hand a task over (agent_hub.handover): the code, the brief, the run that is stopped, the agent that is told."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
import dispatchfix as X  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import handover as HO  # noqa: E402

SID = '11111111-2222-4333-8444-555555555555'
WID = 'w_claude-cli_' + SID


def status(d):
    out = subprocess.run(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=d, capture_output=True, text=True).stdout
    return sorted(x for x in out.splitlines() if '.live-progress' not in x)


class HandoverTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(self.env.close)

    def wait(self, rid, *states):
        return X.wait_for(lambda: D.get(rid)['run'] if D.get(rid)['run']['state'] in states else None)

    def elsewhere(self, live=False):
        """A Claude Code conversation of another app: two commits, one edit, one deletion, one new file, one ignored."""
        wt = os.path.join(self.tmp.name, 'desk')
        X.git('worktree', 'add', '-b', 'fix/cart', wt, 'origin/main', cwd=self.env.repo)
        for name, text in (('cart.py', 'one\n'), ('old.py', 'x\n'), ('.gitignore', '.env\n')):
            X.write(os.path.join(wt, name), text)
        X.git('add', '-A', cwd=wt)
        X.git('commit', '-m', 'Add the cart', cwd=wt)
        X.write(os.path.join(wt, 'cart.py'), 'two\n')
        X.git('commit', '-am', 'Fix the total', cwd=wt)
        X.write(os.path.join(wt, 'cart.py'), 'three\n')
        os.remove(os.path.join(wt, 'old.py'))
        X.write(os.path.join(wt, 'new file.py'), 'new\n')
        X.write(os.path.join(wt, '.env'), 'SECRET=1\n')
        os.makedirs(os.path.join(wt, '.live-progress'))
        X.write(os.path.join(wt, '.live-progress', 'progress.jsonl'), json.dumps({'step': 'Total', 'status': 'PASS', 'text': 'rounds up'}) + '\n')
        d = os.path.join(self.tmp.name, 'projects', 'p')
        os.makedirs(d)
        said = [('user', 'Fix the cart total'), ('assistant', 'Looking'), ('user', '<task-notification>\n<status>completed</status>\n</task-notification>'),
                ('queued', '<system-reminder>\nx\n</system-reminder>'), ('queued', 'Round it up, please'), ('assistant', 'The total rounds up now; the tests are left')]
        X.write(os.path.join(d, SID + '.jsonl'), ''.join(json.dumps(
            {'type': 'attachment', 'attachment': {'type': 'queued_command', 'commandMode': 'prompt', 'prompt': t}} if r == 'queued' else
            {'type': r, 'message': {'role': r, 'content': [{'type': 'text', 'text': t}]}, 'timestamp': '2026-12-23T00:00:00Z'}) + '\n' for r, t in said))
        w = {'id': WID, 'source': 'claude-cli', 'native_id': SID, 'model': 'Opus 5.5', 'live': live, 'branch': 'fix/cart', 'worktree': wt,
             'cwd': wt, 'repo': 'agent-hub', 'prs': [
                 {'repo': 'acme/agent-hub', 'number': 7, 'state': 'OPEN', 'url': 'https://example.invalid/7'},
                 {'repo': 'acme/agent-hub', 'number': 6, 'state': 'MERGED', 'url': 'https://example.invalid/6'}]}
        return wt, {'issues': [{'id': 'i_hand_1', 'title': 'Cart', 'repo': 'agent-hub', 'workspaces': [w]}]}

    def test_another_agent_starts_from_the_code_as_it_was_left(self):
        wt, board = self.elsewhere()
        before, head = status(wt), X.git('rev-parse', 'HEAD', cwd=wt)
        run = HO.hand_over(WID, 'codex', note='Finish the tests', board=board)['run']
        done = self.wait(run['id'], 'done')
        new = done['worktree']
        self.assertNotEqual(os.path.realpath(new), os.path.realpath(wt))
        self.assertTrue(done['branch'].startswith('hub/'))
        self.assertEqual((X.git('rev-parse', 'HEAD', cwd=new), done['base']), (head, 'origin/main'))
        self.assertEqual(X.read(os.path.join(new, '.live-progress', 'progress.jsonl')), '')      # a page of its own
        self.assertEqual([X.read(os.path.join(new, n)) for n in ('cart.py', 'new file.py')], ['three\n', 'new\n'])
        self.assertEqual([os.path.exists(os.path.join(new, n)) for n in ('old.py', '.env')], [False, False])
        self.assertEqual(status(new), [' D old.py', ' M cart.py', '?? "new file.py"'])
        # the previous worktree is as it was
        self.assertEqual((status(wt), X.git('rev-parse', 'HEAD', cwd=wt)), (before, head))
        prompt = self.env.calls()[-1]['stdin']
        for text in ('Handed over from Claude Code · Opus 5.5', 'Fix the total', 'cart.py', '> Fix the cart total', '> Round it up, please',
                     '> The total rounds up now; the tests are left', '[PASS] Total: rounds up', 'acme/agent-hub#7', SID + '.jsonl', 'Finish the tests'):
            self.assertIn(text, prompt)
        for text in ('SECRET', 'task-notification', 'system-reminder', 'acme/agent-hub#6'):
            self.assertNotIn(text, prompt)
        self.assertEqual(done['handover']['wid'], WID)
        self.assertEqual(HO.successor(self.env.store, 'i_hand_1', WID)['id'], run['id'])

    def test_only_what_the_user_typed_counts(self):
        self.assertEqual([HO.said(x) for x in ('<system-reminder>\na\n</system-reminder>\n\nFix it', '<task-notification>x</task-notification>',
                                               '[Request interrupted by user]', 'Use a <b> tag', '')], ['Fix it', '', '', 'Use a <b> tag', ''])

    def test_the_preview_changes_nothing(self):
        wt, board = self.elsewhere(live=True)
        before = status(wt)
        p = HO.preview(WID, board=board)
        self.assertEqual((p['live'], p['stops'], p['missing'], p['issue_id']), (True, False, [], 'i_hand_1'))
        code = p['code'][0]
        self.assertEqual((code['repo'], code['branch'], code['commit_count'], sorted(code['files'])),
                         ('agent-hub', 'fix/cart', 2, ['cart.py', 'new file.py', 'old.py']))
        self.assertIn('still open in its own app', p['brief'])
        self.assertEqual((status(wt), D.list_runs()), (before, []))

    def test_a_repo_the_config_does_not_know(self):
        other = X.make_repo(self.tmp.name, 'side-project', origin=False)
        X.write(os.path.join(other, 'idea.txt'), 'idea\n')
        w = {'id': WID, 'source': 'claude-cli', 'native_id': SID, 'model': 'Opus 5.5', 'cwd': other, 'worktree': '', 'branch': 'main'}
        board = {'issues': [{'id': 'i_hand_1', 'title': 'Side', 'repo': '', 'workspaces': [w]}]}
        done = self.wait(HO.hand_over(WID, 'opus', board=board)['run']['id'], 'done')
        self.assertEqual((done['repo'], X.read(os.path.join(done['worktree'], 'idea.txt'))), ('side-project', 'idea\n'))
        self.assertTrue(os.path.realpath(done['worktree']).startswith(os.path.realpath(other)))
        w['cwd'] = self.tmp.name
        with self.assertRaisesRegex(D.DispatchError, 'did not work in a git repo'):
            HO.preview(WID, board=board)

    def test_the_worktree_is_gone_but_the_branch_is_left(self):
        wt, board = self.elsewhere()
        X.git('worktree', 'remove', '--force', wt, cwd=self.env.repo)
        done = self.wait(HO.hand_over(WID, 'opus', board=board)['run']['id'], 'done')
        self.assertEqual(X.read(os.path.join(done['worktree'], 'cart.py')), 'two\n')

    def test_a_run_of_the_hub_is_stopped_and_its_requests_go_along_twice(self):
        self.env.set_ctl(wait_file=self.env.wait_path())
        a = D.start('i_hand_1', 'opus', note='Only the README')
        a = self.wait(a['id'], 'running')
        X.write(os.path.join(a['worktree'], 'half.txt'), 'half\n')
        self.env.set_ctl()
        none = {'issues': []}
        b = HO.hand_over(a['wid'], 'codex', board=none)['run']
        self.assertEqual(D.get(a['id'])['run']['state'], 'stopped')
        b = self.wait(b['id'], 'done')
        self.assertEqual(X.read(os.path.join(b['worktree'], 'half.txt')), 'half\n')
        c = self.wait(HO.hand_over(b['wid'], 'sonnet', board=none)['run']['id'], 'done')
        self.assertEqual(X.read(os.path.join(c['worktree'], 'half.txt')), 'half\n')
        self.assertEqual(self.env.calls()[-1]['stdin'].count('> Only the README'), 1)

    def test_a_profile_that_cannot_run_stops_nothing(self):
        self.env.set_ctl(wait_file=self.env.wait_path())
        a = self.wait(D.start('i_hand_1', 'opus')['id'], 'running')
        with self.assertRaises(D.DispatchError):
            HO.hand_over(a['wid'], 'nobody', board={'issues': []})
        self.assertEqual(D.get(a['id'])['run']['state'], 'running')

    def test_the_agent_that_was_replaced_is_told_once(self):
        from agent_hub.server.routes_collab import _left_note
        _, board = self.elsewhere(live=True)
        entry = {'issue_id': 'i_hand_1'}
        self.assertEqual(_left_note(self.env.store, board, entry, SID), '')
        HO.hand_over(WID, 'codex', board=board)
        self.assertIn('handed this task over to Codex', _left_note(self.env.store, board, entry, SID))
        self.assertEqual(_left_note(self.env.store, board, entry, SID), '')


if __name__ == '__main__':
    unittest.main()
