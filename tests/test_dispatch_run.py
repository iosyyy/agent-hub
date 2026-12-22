"""Track E: a run's life with the fake runner — start, finish, queue, caps, stop, message, codex."""
import json
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dispatchfix as X  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import runs as R  # noqa: E402


class RunBase(unittest.TestCase):
    env_kw = {}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name, **self.env_kw)

    def tearDown(self):
        self.env.close()
        self.tmp.cleanup()

    def state(self, rid):
        return D.get(rid)['run']

    def wait_state(self, rid, *states, timeout=15):
        return X.wait_for(lambda: self.state(rid) if self.state(rid)['state'] in states else None, timeout)


class LifecycleTest(RunBase):
    def test_start_runs_to_done_with_cost(self):
        run = D.start('i_hand_1', 'opus', budget_usd=2.5)
        self.assertIn(run['state'], ('running', 'done'))
        self.assertTrue(run['session_id'])
        done = self.wait_state(run['id'], 'done')
        self.assertAlmostEqual(done['cost_usd'], 0.42)
        self.assertEqual(done['last_text'], 'Fixed; tests 3/3 pass')
        self.assertIsNone(done['error'])
        self.assertTrue(done['ended_at'] >= done['started_at'])
        # the command line
        call = self.env.calls()[-1]
        a = call['argv']
        self.assertEqual(a[0], '-p')
        self.assertEqual(a[a.index('--session-id') + 1], run['session_id'])
        self.assertEqual(a[a.index('--output-format') + 1], 'stream-json')
        self.assertIn('--verbose', a)
        self.assertEqual(a[a.index('--model') + 1], 'claude-opus-5-5')
        self.assertEqual(a[a.index('--permission-mode') + 1], 'auto')        # the default since 2026-12-20
        self.assertEqual(a[a.index('--max-budget-usd') + 1], '2.50')
        self.assertEqual(a[a.index('--permission-prompts') + 1], 'none')
        self.assertFalse(any('dangerously' in x for x in a))
        self.assertIsNone(call['env_claudecode'])
        self.assertEqual(call['run_id'], run['id'])
        # worktree on hub/<slug> from origin/main, cwd = worktree
        wt = done['worktree']
        self.assertTrue(wt.startswith(os.path.join(self.env.repo, '.claude', 'worktrees', 'hub-hub-7-')))
        self.assertEqual(os.path.realpath(call['cwd']), os.path.realpath(wt))
        self.assertTrue(done['branch'].startswith('hub/hub-7-'))
        self.assertEqual(done['base'], 'origin/main')
        self.assertEqual(X.git('rev-parse', '--abbrev-ref', 'HEAD', cwd=wt), done['branch'])
        # progress dir
        pd = os.path.join(wt, '.live-progress')
        self.assertTrue(os.path.isfile(os.path.join(pd, 'index.html')))
        self.assertEqual(X.read(os.path.join(pd, 'progress.jsonl')), '')
        cj = json.loads(X.read(os.path.join(pd, 'config.json')))
        self.assertEqual(cj['kind'], 'backend')
        self.assertIn('Add a sentence to the README', cj['title'])
        # prompt on stdin with every placeholder filled; the JSON example in the template stays
        p = call['stdin']
        for ph in D.PLACEHOLDERS:
            self.assertNotIn('{' + ph + '}', p)
        self.assertIn('HUB-7', p)
        self.assertIn(wt, p)
        self.assertIn('{"ts":"<UTC ISO>"', p)
        self.assertIn('Budget: cap $2.5.', p)
        self.assertNotIn('<!--', p)
        # run dir files
        rd = os.path.join(self.env.data, 'runs', run['id'])
        for f in ('stream.jsonl', 'stderr.log', 'prompt.md', 'meta.json'):
            self.assertTrue(os.path.isfile(os.path.join(rd, f)), f)
        meta = json.loads(X.read(os.path.join(rd, 'meta.json')))
        self.assertEqual(meta['argv'][0], 'fake_agent.py')
        # membership lock + events
        self.assertEqual(self.env.store.memberships()[f"hub-run:{run['id']}"]['target'], 'issue:i_hand_1')
        kinds = [e['kind'] for e in self.env.store.events()]
        self.assertIn('run_done', kinds)
        self.assertIn('major', kinds)
        ev = next(e for e in self.env.store.events() if e['kind'] == 'run_done')
        self.assertEqual(ev['ref'], 'issue:i_hand_1')
        self.assertTrue(ev['text'].startswith('Finished · '), ev['text'])     # a run that finished, not a turn
        self.assertEqual(D.runs_for_issue('i_hand_1')[0]['id'], run['id'])
        self.assertEqual(len(D.list_runs()), 1)

    def test_body_and_note_reach_the_prompt(self):
        if 'body' not in {r[1] for r in self.env.store.db.execute('PRAGMA table_info(issue)')}:
            self.env.store.db.execute('ALTER TABLE issue ADD COLUMN body TEXT')
        self.env.store.db.execute("UPDATE issue SET body='Add an install note to the second README paragraph' WHERE id='i_hand_1'")
        run = D.start('i_hand_1', 'sonnet', note='Do not touch other files', permission_mode='default')
        self.wait_state(run['id'], 'done')
        call = self.env.calls()[-1]
        self.assertIn('Add an install note to the second README paragraph', call['stdin'])
        self.assertIn('More details:Do not touch other files', call['stdin'])
        a = call['argv']
        self.assertEqual(a[a.index('--model') + 1], 'claude-sonnet-5-5')
        self.assertEqual(a[a.index('--permission-mode') + 1], 'manual')     # CLI has no "default" choice
        self.assertNotIn('--max-budget-usd', a)          # no budget given and none configured = no limit
        self.assertIn('Budget: no cap.', call['stdin'])

    def test_no_permission_prompts_flag_when_cli_lacks_it(self):
        self.env.set_ctl(no_prompts_flag=True)
        D._help_cache.clear()
        run = D.start('i_hand_1', 'opus')
        self.wait_state(run['id'], 'done')
        self.assertNotIn('--permission-prompts', self.env.calls()[-1]['argv'])
        D._help_cache.clear()

    def test_failure_and_crash(self):
        self.env.set_ctl(mode='fail')
        r1 = D.start('i_hand_1', 'opus')
        f = self.wait_state(r1['id'], 'failed')
        self.assertIn('error_during_execution', f['error'])
        self.assertAlmostEqual(f['cost_usd'], 0.1)
        self.env.set_ctl(mode='crash')
        r2 = D.start('i_hand_1', 'opus')
        f2 = self.wait_state(r2['id'], 'failed')
        self.assertIn('Process exit code 2', f2['error'])
        self.assertIn('panic', f2['error'])
        self.assertIn('run_failed', [e['kind'] for e in self.env.store.events()])
        log = D.get(r2['id'])['log']
        self.assertTrue(any(e['kind'] == 'error' and 'panic' in e['text'] for e in log))

    def test_account_failure_marks_the_tier_until_a_success(self):
        self.env.set_ctl(mode='spend-cap')
        r = D.start('i_hand_1', 'codex')
        f = self.wait_state(r['id'], 'failed')
        self.assertIn('spend cap', f['error'])
        caps = {p['name']: p for p in D.capabilities()['profiles']}
        self.assertIn('spend cap', caps['codex']['blocked']['reason'])
        self.assertIsNone(caps['opus']['blocked'])
        self.env.set_ctl(mode='ok')
        r2 = D.start('i_hand_1', 'codex')
        self.wait_state(r2['id'], 'done')
        self.assertIsNone({p['name']: p for p in D.capabilities()['profiles']}['codex']['blocked'])

    def test_budget_hit(self):
        self.env.set_ctl(mode='budget', cost=3.01)
        run = D.start('i_hand_1', 'opus', budget_usd=3)
        f = self.wait_state(run['id'], 'failed')
        self.assertIn('The budget ran out', f['error'])
        self.assertTrue(any(e['text'].startswith('Budget used up') for e in self.env.store.events()))

    def test_needs_you_marks_waiting(self):
        self.env.set_ctl(mode='needs')
        run = D.start('i_hand_1', 'opus')
        d = self.wait_state(run['id'], 'done')
        self.assertEqual(d['needs'], 'Please confirm whether to change the public API')
        self.assertTrue(d['waiting'])
        kinds = [e['kind'] for e in self.env.store.events()]
        self.assertIn('needs_attention', kinds)
        self.assertNotIn('run_done', kinds)


class QueueTest(RunBase):
    env_kw = {'caps': {'global': 1, 'per_repo_writer': 1}}

    def test_queue_when_global_cap_full_then_auto_start(self):
        self.env.set_ctl(wait_file=self.env.wait_path('go'))
        a = D.start('i_hand_1', 'opus')
        self.assertEqual(a['state'], 'running')
        self.env.add_issue('i_hand_2', '', 'Second task')
        b = D.start('i_hand_2', 'opus')
        self.assertEqual(b['state'], 'queued')
        caps = D.capabilities()
        opus = next(p for p in caps['profiles'] if p['name'] == 'opus')
        self.assertEqual((opus['running'], opus['queued']), (1, 1))
        D.ensure_scheduler()             # the thread alone must finish A and start B
        self.env.release('go')
        X.wait_for(lambda: self.state(a['id'])['state'] == 'done', tick=False)
        X.wait_for(lambda: self.state(b['id'])['state'] == 'done', tick=False)
        self.assertEqual(len(self.env.calls()), 2)
        self.assertTrue(self.state(b['id'])['branch'].startswith('hub/task-') or self.state(b['id'])['branch'].startswith('hub/'))


class RepoCapTest(RunBase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        h5 = X.make_repo(os.path.join(self.tmp.name), 'acme-h5')
        self.env = X.Env(self.tmp.name, caps={'global': 5, 'per_repo_writer': 1},
                         repos={'acme-h5': {'path': h5}})
        self.h5 = h5

    def test_one_writer_per_repo(self):
        self.env.set_ctl(wait_file=self.env.wait_path('go'))
        self.env.add_issue('i_2', '', 'second')
        self.env.add_issue('i_3', '', 'third')
        self.env.add_issue('i_4', '', 'plan only')
        a = D.start('i_hand_1', 'opus', repo='agent-hub')
        b = D.start('i_2', 'opus', repo='agent-hub')
        c = D.start('i_3', 'sonnet', repo='h5')
        p = D.start('i_4', 'sonnet', repo='agent-hub', permission_mode='plan')
        self.assertEqual(a['state'], 'running')
        self.assertEqual(b['state'], 'queued')          # same repo, writer slot taken
        self.assertEqual(c['state'], 'running')         # other repo
        self.assertEqual(p['state'], 'running')         # plan mode does not write
        cw = self.state(c['id'])['worktree']
        self.assertTrue(cw.startswith(self.h5))
        self.assertEqual(json.loads(X.read(os.path.join(cw, '.live-progress', 'config.json')))['kind'], 'ui')
        self.env.release('go')
        self.wait_state(a['id'], 'done')
        self.wait_state(b['id'], 'running', 'done')


class StopTest(RunBase):
    def test_stop_kills_the_process_group(self):
        self.env.set_ctl(sleep=60, child=True)
        run = D.start('i_hand_1', 'opus')
        child_file = os.path.join(self.env.ctl_dir, 'child.pid')
        X.wait_for(lambda: os.path.exists(child_file) and X.read(child_file).strip())
        child = int(X.read(child_file))
        pid = R.get(self.env.store, run['id'])['pid']
        self.assertTrue(X.pid_alive(pid) and X.pid_alive(child))
        t0 = time.time()
        s = D.stop(run['id'])
        self.assertEqual(s['state'], 'stopped')
        self.assertLess(time.time() - t0, 5)
        X.wait_for(lambda: not X.pid_alive(pid) and not X.pid_alive(child), timeout=5, tick=False)
        D.tick()
        self.assertEqual(self.state(run['id'])['state'], 'stopped')
        self.assertEqual(D.stop(run['id'])['state'], 'stopped')      # idempotent

    def test_stop_queued(self):
        self.env.config['dispatch']['caps'] = {'global': 1, 'per_repo_writer': 1}
        self.env.write_config()
        self.env.set_ctl(wait_file=self.env.wait_path('go'))
        D.start('i_hand_1', 'opus')
        q = D.start('i_hand_1', 'opus')
        self.assertEqual(q['state'], 'queued')
        self.assertEqual(D.stop(q['id'])['state'], 'stopped')
        self.env.release('go')


class MessageTest(RunBase):
    def test_message_resumes_same_session_and_worktree(self):
        run = D.start('i_hand_1', 'opus', budget_usd=2)
        first = self.wait_state(run['id'], 'done')
        r2 = D.message(run['id'], 'Add a line to the CHANGELOG too')
        self.assertIn(r2['state'], ('running', 'done'))
        self.assertEqual(r2['turn'], 2)
        second = self.wait_state(run['id'], 'done')
        calls = self.env.calls()
        self.assertEqual(len(calls), 2)
        a = calls[-1]['argv']
        self.assertEqual(a[a.index('--resume') + 1], first['session_id'])
        self.assertNotIn('--session-id', a)
        self.assertEqual(a[a.index('--max-budget-usd') + 1], '1.58')        # 2 - 0.42 spent
        self.assertEqual(calls[-1]['stdin'], 'Add a line to the CHANGELOG too')
        self.assertEqual(os.path.realpath(calls[-1]['cwd']), os.path.realpath(first['worktree']))
        self.assertEqual(second['worktree'], first['worktree'])
        self.assertEqual(second['id'], first['id'])
        self.assertAlmostEqual(second['cost_usd'], 0.84)
        log = D.get(run['id'])['log']
        self.assertTrue(any('Turn 2' in e['text'] for e in log))

    def test_message_while_running_is_queued_then_sent_as_the_next_turn(self):
        self.env.set_ctl(wait_file=self.env.wait_path('go'))
        run = D.start('i_hand_1', 'opus')
        X.wait_for(lambda: self.state(run['id'])['state'] == 'running' or None, 10)
        r = D.message(run['id'], 'urgent')                 # into the same run, not refused
        self.assertEqual(r['turn'], 1)
        D.message(run['id'], 'and this')
        row = R.get(self.env.store, run['id'])
        self.assertEqual([x['text'] for x in D.pending_of(row)], ['urgent', 'and this'])
        with self.assertRaises(D.DispatchError) as cm:     # a fresh session still waits for the end
            D.new_session(run['id'], 'new')
        self.assertEqual(cm.exception.status, 409)
        self.env.release('go')
        X.wait_for(lambda: self.state(run['id'])['turn'] == 2 and self.state(run['id'])['state'] == 'done' or None, 20)
        calls = self.env.calls()
        self.assertEqual(len(calls), 2)
        a = calls[-1]['argv']
        self.assertEqual(a[a.index('--resume') + 1], self.state(run['id'])['session_id'])   # the same session
        self.assertEqual(calls[-1]['stdin'], 'urgent\n\nand this')
        self.assertEqual(D.pending_of(R.get(self.env.store, run['id'])), [])
        stream = X.read(os.path.join(self.env.data, 'runs', run['id'], 'stream.jsonl'))
        self.assertIn('Queued · sent when this turn ends: urgent', stream)
        self.assertIn('"message": "urgent\\n\\nand this"', stream)

    def test_stop_drops_queued_messages(self):
        self.env.set_ctl(wait_file=self.env.wait_path('go'))
        run = D.start('i_hand_1', 'opus')
        X.wait_for(lambda: self.state(run['id'])['state'] == 'running' or None, 10)
        D.message(run['id'], 'queued')
        D.stop(run['id'])
        self.env.release('go')
        self.assertEqual(D.pending_of(R.get(self.env.store, run['id'])), [])
        self.assertEqual(self.state(run['id'])['state'], 'stopped')

    def test_message_refused_when_empty_or_unknown(self):
        run = D.start('i_hand_1', 'opus')
        self.wait_state(run['id'], 'done')
        with self.assertRaises(D.DispatchError):
            D.message(run['id'], '   ')
        with self.assertRaises(D.DispatchError) as cm:
            D.message('r_nope', 'x')
        self.assertEqual(cm.exception.status, 404)


class CodexTest(RunBase):
    def test_codex_run_and_resume(self):
        run = D.start('i_hand_1', 'codex', budget_usd=1)
        done = self.wait_state(run['id'], 'done')
        self.assertEqual(done['session_id'], '019b0000-0000-7000-8000-00000000c0de')
        self.assertEqual(done['last_text'], 'Fixed; tests 3/3 pass')
        self.assertEqual(done['tokens']['output_tokens'], 90)
        a = self.env.calls()[-1]['argv']
        rd = os.path.join(self.env.data, 'runs', run['id'])
        self.assertEqual(a, ['exec', '--json', '-m', 'gpt-6.3-astra', '-C', done['worktree'], '-s', 'workspace-write',
                             '-o', os.path.join(rd, 'last.md'), '-'])
        log = D.get(run['id'])['log']
        self.assertTrue(any(e['kind'] == 'tool' and e['text'].startswith('Command · git status') for e in log))
        self.assertTrue(all(len(e['text']) <= 400 for e in log))
        D.message(run['id'], 'Look at the tests again')
        self.wait_state(run['id'], 'done')
        a2 = self.env.calls()[-1]['argv']
        self.assertEqual(a2, ['exec', 'resume', '--json', '-m', 'gpt-6.3-astra', '-o', os.path.join(rd, 'last.md'),
                              done['session_id'], '-'])

    def test_codex_plan_is_read_only_and_resume_unsupported(self):
        run = D.start('i_hand_1', 'codex', permission_mode='plan')
        self.wait_state(run['id'], 'done')
        a = self.env.calls()[-1]['argv']
        self.assertEqual(a[a.index('-s') + 1], 'read-only')
        self.env.set_ctl(no_resume=True)
        D._help_cache.clear()
        with self.assertRaises(D.DispatchError) as cm:
            D.message(run['id'], 'x')
        self.assertEqual(cm.exception.status, 501)
        D._help_cache.clear()


if __name__ == '__main__':
    unittest.main()
