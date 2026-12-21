"""Track E: hub runs on the board (runs adapter, CLI / Codex skipping, grouping), restart recovery, log summary."""
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dispatchfix as X  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import runs as R  # noqa: E402
from agent_hub.discover import claude_cli, discover_all  # noqa: E402
from agent_hub.discover import runs as hub_runs  # noqa: E402
from agent_hub.model import SessionRecord, SourceHealth  # noqa: E402


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name)
        self.cfg = D._load_cfg()

    def tearDown(self):
        self.env.close()
        self.tmp.cleanup()

    def done_run(self, **ctl):
        self.env.set_ctl(**ctl)
        run = D.start('i_hand_1', 'opus')
        return X.wait_for(lambda: D.get(run['id'])['run'] if D.get(run['id'])['run']['state'] == 'done' else None)


class AdapterTest(Base):
    def test_record_for_a_run_waiting_on_the_user(self):
        run = self.done_run(mode='needs')
        recs, h = hub_runs.discover(self.cfg)
        self.assertEqual(len(recs), 1)
        r = recs[0]
        self.assertEqual((r.source, r.native_id, r.title), ('hub-run', run['id'], 'Add a sentence to the README'))
        self.assertEqual(r.model, 'Opus 5.5')
        self.assertEqual((r.cwd, r.worktree, r.branch), (run['worktree'], run['worktree'], run['branch']))
        self.assertEqual(r.state, 'waiting')
        self.assertEqual(r.needs, 'Please confirm whether to change the public API')
        self.assertTrue(r.report.startswith('Needs you'))
        self.assertEqual(r.open_url, '')
        self.assertEqual(r.progress_dirs, [os.path.join(run['worktree'], '.live-progress')])
        self.assertEqual(r.extra['run']['id'], run['id'])
        self.assertEqual(r.extra['run']['state'], 'done')
        self.assertTrue(h.ok)
        self.assertIn('1 dispatched tasks', h.note)

    def test_states(self):
        base = {'id': 'r_x', 'title': 't', 'model': 'gpt-6.3-astra', 'created_at': time.time()}
        st = lambda **kw: hub_runs.to_record(dict(base, **kw)).state  # noqa: E731
        self.assertEqual(st(state='queued'), 'idle')
        self.assertEqual(st(state='running'), 'running')
        self.assertEqual(st(state='running', needs='x'), 'waiting')
        self.assertEqual(st(state='done'), 'done')
        self.assertEqual(st(state='failed'), 'failed')
        self.assertEqual(st(state='stopped'), 'idle')
        self.assertEqual(hub_runs.to_record(dict(base, state='done')).model, 'gpt-6.3-astra')

    def test_old_finished_runs_leave_the_window(self):
        run = self.done_run()
        R.update(self.env.store, run['id'], ended_at=time.time() - 30 * 86400, updated_at=time.time() - 30 * 86400)
        self.env.store.db.execute('UPDATE run SET updated_at=? WHERE id=?', (time.time() - 30 * 86400, run['id']))
        self.assertEqual(hub_runs.discover(self.cfg)[0], [])

    def test_no_db_no_records(self):
        cfg = dict(self.cfg, data_dir=os.path.join(self.tmp.name, 'empty'))
        os.environ['AGENT_HUB_DATA'] = cfg['data_dir']
        try:
            self.assertEqual(hub_runs.discover(cfg)[0], [])
            self.assertFalse(os.path.exists(os.path.join(cfg['data_dir'], 'hub.db')))
            self.assertEqual(hub_runs.run_session_ids(cfg), set())
        finally:
            os.environ['AGENT_HUB_DATA'] = self.env.data


class SkipTest(Base):
    def transcript(self, sid, cwd):
        d = os.path.join(self.tmp.name, 'projects', '-x')
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, sid + '.jsonl'), 'w') as fh:
            fh.write(json.dumps({'type': 'user', 'entrypoint': 'cli', 'cwd': cwd, 'sessionId': sid,
                                 'message': {'role': 'user', 'content': 'x'}}) + '\n')

    def test_claude_cli_skips_run_sessions_and_codex_is_filtered(self):
        run = self.done_run()
        self.transcript(run['session_id'], run['worktree'])
        other = '12345678-1234-4234-8234-123456789abc'
        self.transcript(other, '/tmp')
        recs, _ = claude_cli.discover(self.cfg, desktop_cli_ids=set())
        ids = {r.native_id for r in recs}
        self.assertNotIn(run['session_id'], ids)
        self.assertIn(other, ids)
        # discover_all: the run shows once (as hub-run), a Codex record with a run's thread id is dropped,
        # progress dirs are not doubled
        fake_codex = SessionRecord(source='codex', native_id=run['session_id'], title='dup')
        cfg = dict(self.cfg)
        cfg['discovery'] = {'sources': {'desktop': False, 'manual': False, 'codex': True}}
        with mock.patch('agent_hub.discover.codex.discover', return_value=([fake_codex], SourceHealth('codex', True, 1, ''))):
            allr, health = discover_all(cfg)
        keys = [(r.source, r.native_id) for r in allr]
        self.assertIn(('hub-run', run['id']), keys)
        self.assertNotIn(('codex', run['session_id']), keys)
        self.assertNotIn(('claude-cli', run['session_id']), keys)
        hr = next(r for r in allr if r.source == 'hub-run')
        self.assertEqual(len(hr.progress_dirs), 1)
        self.assertEqual(len(hr.extra.get('progress') or []), 1)
        self.assertIn('hub-run', [h.source for h in health])

    def test_board_places_the_run_in_its_issue(self):
        from agent_hub import board
        run = self.done_run()
        recs, health = discover_all(self.cfg)
        b = board.build(self.cfg, store=self.env.store, records=recs, health=health)
        issue = next(i for i in b['issues'] if i['id'] == 'i_hand_1')
        self.assertEqual([w['source'] for w in issue['workspaces']], ['hub-run'])
        self.assertEqual(issue['workspaces'][0]['native_id'], run['id'])
        self.assertTrue(issue['membership']['locked'])


class RecoveryTest(Base):
    def row(self, rid, pid, stream_lines, state='running'):
        rd = os.path.join(self.env.data, 'runs', rid)
        os.makedirs(rd)
        with open(os.path.join(rd, 'stream.jsonl'), 'w') as fh:
            for j in stream_lines:
                fh.write(json.dumps(j) + '\n')
        R.insert(self.env.store, {'id': rid, 'issue_id': 'i_hand_1', 'title': 't', 'profile': 'opus',
                                  'runner': 'claude-print', 'model': 'claude-opus-5-5', 'repo': 'agent-hub',
                                  'permission_mode': 'acceptEdits', 'budget_usd': 3, 'state': state, 'pid': pid,
                                  'pgid': pid, 'session_id': 's-' + rid, 'run_dir': rd, 'started_at': time.time() - 60})

    def dead_pid(self):
        p = subprocess.Popen(['true'])
        p.wait()
        return p.pid

    def test_restart_recovery(self):
        self.row('r_dead', self.dead_pid(), [{'type': 'system', 'subtype': 'init', 'session_id': 's-r_dead'}])
        self.row('r_finished', self.dead_pid(), [{'type': 'result', 'subtype': 'success', 'is_error': False,
                                                  'total_cost_usd': 1.25, 'session_id': 's-r_finished', 'result': 'ok'}])
        live = subprocess.Popen(['sleep', '30'], start_new_session=True)
        try:
            self.row('r_live', live.pid, [])
            self.env.store.db.execute("UPDATE run SET updated_at=? WHERE id='r_live'", (time.time(),))
            self.row('r_half', None, [], state='starting')
            self.env.store.db.execute("UPDATE run SET updated_at=? WHERE id='r_half'", (time.time() - 600,))
            D.tick()
            get = lambda rid: R.get(self.env.store, rid)  # noqa: E731
            self.assertEqual(get('r_dead')['state'], 'failed')
            self.assertEqual(get('r_dead')['error'], 'The process was gone when the server restarted')
            self.assertEqual(get('r_finished')['state'], 'done')
            self.assertAlmostEqual(get('r_finished')['cost_usd'], 1.25)
            self.assertEqual(get('r_live')['state'], 'running')
            self.assertEqual(get('r_half')['state'], 'failed')
            # the live one is reaped when it exits, though this process never started it
            os.killpg(live.pid, 15)
            live.wait()
            D.tick()
            self.assertEqual(get('r_live')['state'], 'failed')
            self.assertEqual(get('r_live')['error'], 'The process exited without leaving a result')
        finally:
            if live.poll() is None:
                live.kill()
                live.wait()

    def test_tick_reads_the_config_under_the_lock(self):
        # a pass that read the config before waiting for the lock could start a run created meanwhile with a config
        # from before an edit (a setup_script written just before the dispatch: a flaky test showed it)
        real = D._load_cfg
        held = []

        def spy():
            held.append(D._lock._is_owned())
            return real()

        D._load_cfg = spy
        try:
            D.tick()
        finally:
            D._load_cfg = real
        self.assertTrue(held and held[0], held)

    def test_scheduler_thread_is_one_per_process(self):
        t1 = D.ensure_scheduler()
        t2 = D.ensure_scheduler()
        self.assertIs(t1, t2)
        self.assertTrue(t1.daemon and t1.is_alive())
        D.stop_scheduler()
        self.assertFalse(t1.is_alive())


class LogTest(Base):
    def test_get_summarises_the_stream(self):
        run = self.done_run()
        out = D.get(run['id'])
        kinds = [e['kind'] for e in out['log']]
        self.assertEqual(kinds, ['system', 'system', 'text', 'tool', 'text', 'result'])
        tool = out['log'][3]['text']
        self.assertTrue(tool.startswith('Bash · git status && yyy'))
        self.assertLessEqual(max(len(e['text']) for e in out['log']), 400)
        self.assertFalse(any('secret tool output' in e['text'] for e in out['log']))
        self.assertIn('cost $0.42', out['log'][-1]['text'])
        self.assertTrue(out['log'][0]['text'].startswith('Dispatch · Claude Opus 5.5'))
        self.assertTrue(all(e['ts'] for e in out['log']))
        self.assertEqual(len(D.get(run['id'], tail=2)['log']), 2)
        self.assertEqual(out['run']['id'], run['id'])
        with self.assertRaises(D.DispatchError) as cm:
            D.get('r_nope')
        self.assertEqual(cm.exception.status, 404)

    def test_summarize_line_codex_and_errors(self):
        s = D.summarize_line
        self.assertEqual(s({'type': 'item.completed', 'item': {'type': 'file_change', 'changes': [{'path': 'a.py'}]}})[0]['text'],
                         'Edit files · a.py')
        self.assertEqual(s({'type': 'turn.failed', 'error': {'message': 'nope'}})[0]['kind'], 'error')
        e = s({'type': 'user', 'message': {'content': [{'type': 'tool_result', 'is_error': True, 'content': 'z' * 900}]}})[0]
        self.assertEqual(e['kind'], 'error')
        self.assertLessEqual(len(e['text']), 300)
        self.assertEqual(s({'type': 'stream_event'}), [])


if __name__ == '__main__':
    unittest.main()
