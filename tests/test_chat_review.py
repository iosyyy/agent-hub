"""Track K review fixes: codex argv, first-turn crash, cfg in reader threads, subscriber overflow, no blocking under the
chat lock, safe dirs, and the smaller items (id patterns, fork cost baseline, coalesced ring, dead lives, mcp.json)."""
import json
import os
import stat
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_chat'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import chatfix as X  # noqa: E402
from agent_hub import chat as C  # noqa: E402
from fake_chat import parse_codex  # noqa: E402
from tests.test_chat_manager import Base, is_result, turn_end  # noqa: E402


def upload(env, name, size):
    d = os.path.join(env.data, 'uploads')
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, name)
    with open(p, 'wb') as fh:
        fh.write(b'\x89PNG' + b'\0' * (size - 4))
    return p


class CodexArgv(Base):
    def row(self, **kw):
        r = {'id': 'c_x', 'executor': 'codex', 'model': 'gpt-6.3-astra', 'dir': self.env.work, 'session_id': None,
             'forked_from': None, 'permission_mode': 'acceptEdits'}
        r.update(kw)
        return r

    def test_images_never_swallow_the_session_id_or_dash(self):
        imgs = ['/u/a.png', '/u/b.png']
        a = self.m.codex_argv(self.row(), 'codex', imgs)
        self.assertEqual(parse_codex(a[2:]), (['-'], imgs))
        a = self.m.codex_argv(self.row(session_id='tid-1'), 'codex', imgs)
        self.assertEqual(parse_codex(a[2:]), (['resume', 'tid-1', '-'], imgs))
        a = self.m.codex_argv(self.row(forked_from='tid-0'), 'codex', imgs)
        self.assertEqual(parse_codex(a[2:]), (['fork', 'tid-0', '-'], imgs))

    def test_sandbox_kept_on_resume_and_fork(self):
        for kw in ({'session_id': 'tid-1'}, {'forked_from': 'tid-0'}):
            a = self.m.codex_argv(self.row(permission_mode='plan', **kw), 'codex')
            self.assertEqual(a[a.index('-c') + 1], 'sandbox_mode="read-only"', kw)
            a = self.m.codex_argv(self.row(**kw), 'codex')
            self.assertEqual(a[a.index('-c') + 1], 'sandbox_mode="workspace-write"', kw)

    def test_codex_turn_with_image_end_to_end(self):
        img = upload(self.env, 'u1.png', 100)
        chat = self.m.create(executor='codex', dir=self.env.work, permission_mode='plan')
        self.turn(chat['id'], 'one', images=[img])
        self.turn(chat['id'], 'two', images=[img])
        calls = [c for c in self.env.calls() if c['argv'][:1] == ['exec']]
        self.assertEqual([c['images'] for c in calls], [[img], [img]])
        self.assertEqual(calls[1]['positional'], ['resume', calls[0]['thread'], '-'])
        self.assertIn('sandbox_mode="read-only"', calls[1]['argv'])


class FirstTurnCrash(Base):
    def claude_calls(self):
        return [c for c in self.env.calls() if c['argv'][:1] != ['exec']]

    def test_crash_before_the_session_exists_retries_with_session_id(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        evs = self.turn(chat['id'], 'crash-early')
        self.assertEqual(evs[-1]['data']['state'], 'failed')
        evs = self.turn(chat['id'], 'try again')
        self.assertTrue(any(is_result(e) for e in evs), evs)
        a = self.claude_calls()[-1]['argv']
        self.assertEqual(a[a.index('--session-id') + 1], chat['session_id'])
        self.assertNotIn('--resume', a)
        self.m.close(chat['id'])
        evs = self.turn(chat['id'], 'third line')            # now the session file exists: a reopen resumes
        self.assertTrue(any(is_result(e) for e in evs))
        self.assertIn('--resume', self.claude_calls()[-1]['argv'])


class CustomDataDir(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name)
        os.environ.pop('AGENT_HUB_DATA', None)
        self.other = os.path.join(self.env.tmp, 'other-data')
        os.makedirs(self.other)
        self.cfg = json.loads(json.dumps(self.env.config))
        self.cfg['data_dir'] = self.other
        self.default_db = os.path.join(self.env.home, '.claude', 'live-hub', 'hub.db')

    def tearDown(self):
        self.env.close()
        self.tmp.cleanup()

    def test_reader_threads_use_the_callers_cfg(self):
        m = C.manager()
        chat = m.create(executor='claude', dir=self.env.work, cfg=self.cfg)
        sub = m.subscribe(chat['id'], replay=False, cfg=self.cfg)
        try:
            m.message(chat['id'], 'hello', cfg=self.cfg)
            X.drain(sub, turn_end())
        finally:
            sub.close()
        self.assertAlmostEqual(m.get(chat['id'], cfg=self.cfg)['chat']['cost_usd'], 0.01)
        self.assertTrue(os.path.exists(os.path.join(self.other, 'hub.db')))
        self.assertFalse(os.path.exists(self.default_db))

    def test_reset_does_not_bring_stores_back(self):
        m = C.manager()
        chat = m.create(executor='claude', dir=self.env.work, cfg=self.cfg)
        m.message(chat['id'], 'slow', cfg=self.cfg)
        time.sleep(0.3)
        C.reset()
        time.sleep(1.0)                      # the reader thread sees EOF and ends
        self.assertEqual(C._stores, {})
        self.assertFalse(os.path.exists(self.default_db))


class Overflow(Base):
    def test_full_queue_closes_the_stream(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        sub = self.m.subscribe(chat['id'], maxsize=5)
        live = self.m.lives[chat['id']]
        for i in range(20):
            live.emit('delta', {'text': str(i)})
        got = []
        while True:
            ev = sub.get(timeout=1)
            got.append(ev)
            if ev is C.END or ev is None:
                break
        self.assertIs(got[-1], C.END)
        self.assertEqual(self.m.subscriber_count(chat['id']), 0)


class NoBlockingUnderLock(Base):
    def test_reader_keeps_consuming_during_a_big_write(self):
        self.env.set_ctl(ticks_before_read=30)
        img = upload(self.env, 'big.png', 3 * 1024 * 1024)
        chat = self.m.create(executor='claude', dir=self.env.work)
        sub = self.m.subscribe(chat['id'], replay=False)
        done = threading.Event()
        err = []

        def send():
            try:
                self.m.message(chat['id'], 'big image', images=[img])
            except Exception as e:          # pragma: no cover - reported below
                err.append(e)
            done.set()
        t = threading.Thread(target=send)
        t.start()
        try:
            ticks = []
            while len(ticks) < 5:
                ev = sub.get(timeout=5)
                self.assertIsNotNone(ev)
                if ev['event'] == 'delta' and ev['data']['text'].startswith('tick'):
                    ticks.append(ev)
            self.assertFalse(done.is_set(), 'the write should still be in flight')
            t0 = time.time()
            self.m.get(chat['id'])                      # the chat lock is free
            self.assertLess(time.time() - t0, 1.0)
            t.join(15)
            self.assertFalse(err, err)
            X.drain(sub, lambda e: e['event'] == 'state' and e['data']['state'] == 'idle')
        finally:
            sub.close()
        content = self.env.stdin_lines()[-1]['line']['message']['content']
        self.assertEqual([b['type'] for b in content], ['text', 'image'])

    def test_total_image_bytes_capped(self):
        imgs = [upload(self.env, f'i{i}.png', 8 * 1024 * 1024) for i in range(3)]
        chat = self.m.create(executor='claude', dir=self.env.work)
        with self.assertRaises(C.ChatError) as e:
            self.m.message(chat['id'], 'three big images', images=imgs)
        self.assertEqual(e.exception.status, 400)
        self.assertIn('20 MB', e.exception.msg)


class SafeDirs(Base):
    def refused(self, d):
        with self.assertRaises(C.ChatError, msg=d) as e:
            self.m.create(executor='claude', dir=d)
        self.assertEqual(e.exception.status, 400, d)

    def test_system_home_and_unknown_dirs_refused(self):
        self.refused('/')
        self.refused(os.path.expanduser('~'))
        self.refused('/usr/bin')
        self.refused('/etc')
        other = os.path.join(self.env.tmp, 'random')
        os.makedirs(other)
        self.refused(other)

    def test_repo_path_and_inside_allowed(self):
        sub = os.path.join(self.env.work, '.claude', 'worktrees', 'hub-x')
        os.makedirs(sub)
        self.assertEqual(self.m.create(executor='claude', dir=sub)['dir'], sub)

    def test_discovered_session_cwd_allowed(self):
        other = os.path.join(self.env.tmp, 'session-cwd')
        os.makedirs(other)
        self.env.config['discovery']['sources']['claude_cli'] = True
        self.env.config['_claude_agents'] = [{'sessionId': 's-1', 'cwd': other, 'status': 'idle', 'name': 'x'}]
        self.env.write_config()
        self.assertEqual(self.m.create(executor='claude', dir=other)['dir'], other)


class Minor(Base):
    def test_ids_and_models_start_with_a_letter_or_digit(self):
        for kw in ({'resume_session': '-rf'}, {'model': '-x'}, {'model': '--help'}):
            with self.assertRaises(C.ChatError, msg=kw):
                self.m.create(executor='claude', dir=self.env.work, **kw)
        self.assertFalse(C.SID_RX.match('-abc'))
        self.assertFalse(C.MODEL_RX.match('-abc'))

    def test_fork_first_result_is_a_baseline(self):
        sid = '11111111-2222-4333-8444-555555555555'
        d = os.path.join(self.env.projects, '-desktop-cwd')
        os.makedirs(d)
        with open(os.path.join(d, sid + '.jsonl'), 'w') as fh:
            fh.write(json.dumps({'type': 'user', 'cwd': self.env.work, 'message': {'role': 'user', 'content': 'orig'}}) + '\n')
        with open(os.path.join(d, sid + '.total'), 'w') as fh:
            fh.write('0.5')                              # what the original session already spent
        chat = self.m.create(executor='claude', resume_session=sid)
        evs = self.turn(chat['id'], 'one')
        res = next(e for e in evs if is_result(e))
        self.assertIsNone(res['data']['cost_usd'])        # unknown: the inherited total is not counted
        self.assertAlmostEqual(self.m.get(chat['id'])['chat']['cost_usd'], 0.0)
        evs = self.turn(chat['id'], 'two')
        self.assertAlmostEqual(next(e for e in evs if is_result(e))['data']['cost_usd'], 0.01)
        self.assertAlmostEqual(self.m.get(chat['id'])['chat']['cost_usd'], 0.01)

    def test_ring_keeps_the_whole_turn_text(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        live = self.m._live(chat['id'])
        live.emit('state', {'state': 'running'})
        n = C.RING * 3
        for i in range(n):
            live.emit('delta', {'text': 'x'})
        live.emit('tool', {'id': 't', 'name': 'Bash', 'input_summary': 'ls'})
        live.emit('delta', {'text': 'end'})
        sub = self.m.subscribe(chat['id'])
        evs = []
        while True:
            ev = sub.get(timeout=0.2)
            if ev is None:
                break
            evs.append(ev)
        sub.close()
        self.assertEqual(''.join(e['data']['text'] for e in evs if e['event'] == 'delta'), 'x' * n + 'end')
        # Last-Event-ID in the middle of a coalesced run replays only the rest
        mid = 1 + n // 2 + 1                  # ids: 1 = state, then the deltas
        sub = self.m.subscribe(chat['id'], last_id=mid)
        evs = []
        while True:
            ev = sub.get(timeout=0.2)
            if ev is None:
                break
            evs.append(ev)
        sub.close()
        self.assertEqual(''.join(e['data']['text'] for e in evs if e['event'] == 'delta'),
                         'x' * (n - (mid - 1)) + 'end')

    def test_dead_lives_are_dropped(self):
        self.env.config['chat']['idle_close_s'] = 0.2
        self.env.write_config()
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.turn(chat['id'], 'one')
        X.wait_for(lambda: chat['id'] not in self.m.lives, timeout=10)

    def test_mcp_json_is_private_and_inner_type_errors_surface(self):
        import types
        mod = types.ModuleType('agent_hub.approvals')
        calls = []

        def run_mcp_config(run_id, cfg):
            calls.append(run_id)
            return {'mcpServers': {'agent_hub': {'command': 'x'}}}
        mod.run_mcp_config = run_mcp_config
        sys.modules['agent_hub.approvals'] = mod
        try:
            chat = self.m.create(executor='claude', dir=self.env.work, permission_mode='approve')
            self.turn(chat['id'], 'hello')
            p = os.path.join(self.env.data, 'chats', chat['id'], 'mcp.json')
            self.assertEqual(stat.S_IMODE(os.stat(p).st_mode), 0o600)

            def broken(run_id, cfg):
                calls.append(run_id)
                raise TypeError('inside')
            mod.run_mcp_config = broken
            chat2 = self.m.create(executor='claude', dir=self.env.work, permission_mode='approve')
            with self.assertRaises(C.ChatError) as e:
                self.m.message(chat2['id'], 'hello')
            self.assertEqual(e.exception.status, 500)
            self.assertEqual(calls.count('chat:' + chat2['id']), 1)
            self.assertFalse(self.m.get(chat2['id'])['chat']['running'])
        finally:
            sys.modules.pop('agent_hub.approvals', None)


if __name__ == '__main__':
    unittest.main()
