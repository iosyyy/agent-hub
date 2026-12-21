"""Track K: chats with the fake claude / codex — create, stream, reuse, idle close + resume, fork, interrupt, codex."""
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_chat'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import chatfix as X  # noqa: E402
from agent_hub import chat as C  # noqa: E402


def is_result(ev):
    return ev['event'] == 'result'


def is_idle(ev):
    return ev['event'] == 'state' and ev['data']['state'] in ('idle', 'failed')


def turn_end():
    """A predicate: the idle / failed state that follows this turn's running state (not the snapshot state)."""
    seen = {'running': False}

    def until(ev):
        if ev['event'] == 'state' and ev['data']['state'] == 'running':
            seen['running'] = True
            return False
        return seen['running'] and is_idle(ev)
    return until


class Base(unittest.TestCase):
    chat_cfg = {}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name, chat=self.chat_cfg)
        self.m = C.manager()

    def tearDown(self):
        self.env.close()
        self.tmp.cleanup()

    def turn(self, cid, text, **kw):
        sub = self.m.subscribe(cid, replay=False)
        try:
            self.m.message(cid, text, **kw)
            return X.drain(sub, turn_end())
        finally:
            sub.close()

    def claude_calls(self):
        return [c for c in self.env.calls() if c['argv'][:1] != ['exec']]


class ClaudeChat(Base):
    def test_create_message_streams_deltas_and_cost(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.assertEqual(chat['state'], 'idle')
        self.assertEqual(chat['executor'], 'claude')
        self.assertEqual(chat['model'], 'claude-opus-5-5')
        self.assertEqual(chat['budget_usd'], 3.0)
        self.assertTrue(chat['session_id'])
        evs = self.turn(chat['id'], 'hello')
        names = [e['event'] for e in evs]
        self.assertIn('delta', names)
        self.assertEqual(''.join(e['data']['text'] for e in evs if e['event'] == 'delta'), 'got it: hello')
        res = next(e for e in evs if is_result(e))
        self.assertAlmostEqual(res['data']['cost_usd'], 0.01)
        self.assertIsInstance(res['data']['duration'], float)
        self.assertEqual(names[-1], 'state')
        self.assertEqual(evs[0]['event'], 'state')          # the snapshot state first
        got = self.m.get(chat['id'])['chat']
        self.assertAlmostEqual(got['cost_usd'], 0.01)
        self.assertEqual(got['state'], 'idle')
        self.assertTrue(got['open'])
        # argv, cwd and env
        call = self.claude_calls()[-1]
        a = call['argv']
        self.assertEqual(a[0], '-p')
        for flag, val in (('--input-format', 'stream-json'), ('--output-format', 'stream-json'),
                          ('--model', 'claude-opus-5-5'), ('--permission-mode', 'acceptEdits'),
                          ('--max-budget-usd', '3.00'), ('--session-id', chat['session_id']),
                          ('--permission-prompts', 'none')):
            self.assertEqual(a[a.index(flag) + 1], val, flag)
        self.assertIn('--verbose', a)
        self.assertIn('--include-partial-messages', a)
        self.assertNotIn('--resume', a)
        self.assertFalse(any('dangerously' in x or 'bypass' in x for x in a))
        self.assertEqual(call['cwd'], self.env.work)
        self.assertIsNone(call['claudecode'])
        # the stdin line is a stream-json user message
        line = self.env.stdin_lines()[-1]['line']
        self.assertEqual(line['type'], 'user')
        self.assertEqual(line['message']['role'], 'user')
        self.assertEqual(line['message']['content'], [{'type': 'text', 'text': 'hello'}])

    def test_no_budget_means_no_cap(self):
        self.env.config['dispatch']['budget_usd'] = None
        self.env.write_config()
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.assertIsNone(chat['budget_usd'])
        evs = self.turn(chat['id'], 'hello')
        self.assertTrue(any(is_result(e) for e in evs))
        self.assertNotIn('--max-budget-usd', self.claude_calls()[-1]['argv'])
        self.assertEqual(self.turn(chat['id'], 'again')[-1]['data']['state'], 'idle')   # never "budget used up"
        with self.assertRaises(C.ChatError) as cm:
            self.m.create(executor='claude', dir=self.env.work, budget_usd=-1)
        self.assertEqual(cm.exception.status, 400)

    def test_deltas_arrive_before_the_turn_ends(self):
        """A hub chat streams: text deltas are published as the CLI writes them, before the result."""
        chat = self.m.create(executor='claude', dir=self.env.work)
        evs = self.turn(chat['id'], 'hello')
        names = [e['event'] for e in evs]
        self.assertLess(names.index('delta'), names.index('result'))

    def test_second_message_reuses_the_process(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.turn(chat['id'], 'one')
        evs = self.turn(chat['id'], 'two')
        self.assertEqual(len(self.claude_calls()), 1)
        res = next(e for e in evs if is_result(e))
        self.assertAlmostEqual(res['data']['cost_usd'], 0.01)      # this turn's cost
        self.assertAlmostEqual(self.m.get(chat['id'])['chat']['cost_usd'], 0.02)
        self.assertEqual(len({x['pid'] for x in self.env.stdin_lines()}), 1)

    def test_tool_events(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        evs = self.turn(chat['id'], 'tool')
        tool = next(e for e in evs if e['event'] == 'tool')
        self.assertEqual(tool['data']['name'], 'Bash')
        self.assertEqual(tool['data']['input_summary'], 'ls -la')
        tr = next(e for e in evs if e['event'] == 'tool_result')
        self.assertLessEqual(len(tr['data']['summary']), 400)
        self.assertEqual(tr['data']['tool_use_id'], tool['data']['id'])

    def test_message_while_running_is_refused(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.m.message(chat['id'], 'slow')
        with self.assertRaises(C.ChatError) as e:
            self.m.message(chat['id'], 'again')
        self.assertEqual(e.exception.status, 409)
        self.m.interrupt(chat['id'])

    def test_process_crash_reports_error_and_reopens(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.turn(chat['id'], 'say something first')
        evs = self.turn(chat['id'], 'boom')
        err = next(e for e in evs if e['event'] == 'error')
        self.assertIn('3', err['data']['message'])
        self.assertEqual(evs[-1]['data']['state'], 'failed')
        evs = self.turn(chat['id'], 'still there?')
        self.assertTrue(any(is_result(e) for e in evs))
        a = self.claude_calls()[-1]['argv']
        self.assertEqual(a[a.index('--resume') + 1], chat['session_id'])

    def test_images_are_attached_as_base64_blocks(self):
        up = os.path.join(self.env.data, 'uploads')
        os.makedirs(up)
        img = os.path.join(up, 'u1.png')
        with open(img, 'wb') as fh:
            fh.write(b'\x89PNG\r\n\x1a\nfake')
        chat = self.m.create(executor='claude', dir=self.env.work)
        evs = self.turn(chat['id'], 'look at the image', images=[img])
        self.assertIn('(1 image)', ''.join(e['data']['text'] for e in evs if e['event'] == 'delta'))
        content = self.env.stdin_lines()[-1]['line']['message']['content']
        self.assertEqual(content[1]['type'], 'image')
        self.assertEqual(content[1]['source']['type'], 'base64')
        self.assertEqual(content[1]['source']['media_type'], 'image/png')
        outside = os.path.join(self.env.tmp, 'x.png')
        with open(outside, 'wb') as fh:
            fh.write(b'x')
        with self.assertRaises(C.ChatError) as e:
            self.m.message(chat['id'], 'look at the image', images=[outside])
        self.assertEqual(e.exception.status, 400)

    def test_budget_used_up_is_refused(self):
        chat = self.m.create(executor='claude', dir=self.env.work, budget_usd=0.01)
        self.turn(chat['id'], 'one')
        with self.assertRaises(C.ChatError) as e:
            self.m.message(chat['id'], 'two')
        self.assertEqual(e.exception.status, 409)

    def test_bad_create_args(self):
        for kw in ({'executor': 'gemini', 'dir': self.env.work}, {'executor': 'claude', 'dir': '/no/such/dir'},
                   {'executor': 'claude'}, {'executor': 'claude', 'dir': self.env.work, 'permission_mode': 'bypassPermissions'},
                   {'executor': 'claude', 'dir': self.env.work, 'issue_id': 'i_nope'},
                   {'executor': 'claude', 'dir': self.env.work, 'repo': 'agent-hub'},
                   {'executor': 'codex', 'dir': self.env.work, 'permission_mode': 'approve'}):
            with self.assertRaises(C.ChatError, msg=kw):
                self.m.create(**kw)

    def test_repo_resolves_to_its_path(self):
        chat = self.m.create(executor='claude', repo='agent-hub')
        self.assertEqual(chat['dir'], self.env.work)

    def test_approve_mode_without_track_h_is_501(self):
        import builtins
        real = builtins.__import__

        def fake(name, *a, **kw):
            if name.endswith('approvals'):
                raise ImportError(name)
            return real(name, *a, **kw)
        sys.modules.pop('agent_hub.approvals', None)
        builtins.__import__ = fake
        try:
            chat = self.m.create(executor='claude', dir=self.env.work, permission_mode='approve')
            with self.assertRaises(C.ChatError) as e:
                self.m.message(chat['id'], 'hello')
            self.assertEqual(e.exception.status, 501)
        finally:
            builtins.__import__ = real

    def _errors_for(self, mode, prompt):
        import types
        mod = types.ModuleType('agent_hub.approvals')

        def run_mcp_config(run_id, cfg=None):
            p = os.path.join(self.env.tmp, 'mcp.json')
            with open(p, 'w') as fh:
                fh.write('{"mcpServers": {}}')
            return p
        mod.run_mcp_config = run_mcp_config
        sys.modules['agent_hub.approvals'] = mod
        try:
            chat = self.m.create(executor='claude', dir=self.env.work, permission_mode=mode)
            sub = self.m.subscribe(chat['id'])
            try:
                end = turn_end()
                self.m.message(chat['id'], prompt)
                evs = X.drain(sub, end)
            finally:
                sub.close()
        finally:
            sys.modules.pop('agent_hub.approvals', None)
        return [e['data']['message'] for e in evs if e['event'] == 'error']

    def test_hook_deny_in_approve_mode_says_where_it_came_from(self):
        errs = self._errors_for('approve', 'hook-deny')
        self.assertEqual(len(errs), 1, errs)
        self.assertIn('PermissionRequest hook', errs[0])
        self.assertEqual(self._errors_for('auto', 'hook-deny'), [])     # other modes: the tool result says enough

    def test_approve_mode_uses_run_mcp_config(self):
        import types
        mod = types.ModuleType('agent_hub.approvals')
        seen = {}

        def run_mcp_config(run_id, cfg=None):
            seen['run_id'] = run_id
            p = os.path.join(self.env.tmp, 'mcp.json')
            with open(p, 'w') as fh:
                fh.write('{"mcpServers": {}}')
            return p
        mod.run_mcp_config = run_mcp_config
        sys.modules['agent_hub.approvals'] = mod
        try:
            chat = self.m.create(executor='claude', dir=self.env.work, permission_mode='approve')
            self.turn(chat['id'], 'hello')
        finally:
            sys.modules.pop('agent_hub.approvals', None)
        call = self.claude_calls()[-1]
        a = call['argv']
        self.assertEqual(seen['run_id'], 'chat:' + chat['id'])
        self.assertEqual(call['run_id'], 'chat:' + chat['id'])
        self.assertEqual(a[a.index('--permission-prompt-tool') + 1], 'mcp__agent_hub__approve')
        self.assertEqual(a[a.index('--mcp-config') + 1], os.path.join(self.env.tmp, 'mcp.json'))
        self.assertEqual(a[a.index('--permission-mode') + 1], 'manual')
        self.assertEqual(a[a.index('--permission-prompts') + 1], 'host')     # prompts go to the approve tool


class TwoAnswers(Base):
    def test_each_assistant_message_starts_a_new_bubble_live_and_in_replay(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        sub = self.m.subscribe(chat['id'])
        try:
            end = turn_end()
            self.m.message(chat['id'], 'two-answers')
            evs = X.drain(sub, end)
        finally:
            sub.close()
        deltas = [e['data'] for e in evs if e['event'] == 'delta']
        self.assertEqual([d['text'] for d in deltas], ['first', ' part', 'second', ' part'])
        self.assertEqual([bool(d.get('new')) for d in deltas], [True, False, True, False])
        late = self.m.subscribe(chat['id'])
        try:
            got = []
            while True:
                ev = late.get(timeout=0.3)
                if ev is None:
                    break
                got.append(ev)
        finally:
            late.close()
        rep = [e['data'] for e in got if e['event'] == 'delta']
        self.assertEqual([(d['text'], bool(d.get('new'))) for d in rep], [('first part', True), ('second part', True)])


class LateSubscriber(Base):
    def test_late_subscriber_gets_the_buffered_turn(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.turn(chat['id'], 'hello')
        sub = self.m.subscribe(chat['id'])
        try:
            evs = []
            while True:
                ev = sub.get(timeout=0.3)
                if ev is None:
                    break
                evs.append(ev)
        finally:
            sub.close()
        self.assertEqual(evs[0]['event'], 'state')
        self.assertEqual(''.join(e['data']['text'] for e in evs if e['event'] == 'delta'), 'got it: hello')
        self.assertTrue(any(is_result(e) for e in evs))
        # Last-Event-ID skips what the client already has
        last = max(e['id'] for e in evs if 'id' in e)
        sub = self.m.subscribe(chat['id'], last_id=last)
        try:
            self.assertEqual(sub.get(timeout=0.2)['event'], 'state')
            self.assertIsNone(sub.get(timeout=0.2))
        finally:
            sub.close()

    def test_new_turn_resets_the_buffer(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.turn(chat['id'], 'first line')
        self.turn(chat['id'], 'second line')
        sub = self.m.subscribe(chat['id'])
        try:
            evs = []
            while True:
                ev = sub.get(timeout=0.3)
                if ev is None:
                    break
                evs.append(ev)
        finally:
            sub.close()
        self.assertEqual(''.join(e['data']['text'] for e in evs if e['event'] == 'delta'), 'got it: second line')


class IdleClose(Base):
    chat_cfg = {'idle_close_s': 0.3}

    def test_idle_close_then_reopen_with_resume(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.turn(chat['id'], 'one')
        X.wait_for(lambda: not self.m.get(chat['id'])['chat']['open'], timeout=10)
        self.assertEqual(self.m.get(chat['id'])['chat']['state'], 'idle')
        pid = self.claude_calls()[0]['pid']
        X.wait_for(lambda: not _alive(pid), timeout=5)
        evs = self.turn(chat['id'], 'two')
        self.assertTrue(any(is_result(e) for e in evs))
        calls = self.claude_calls()
        self.assertEqual(len(calls), 2)
        a = calls[1]['argv']
        self.assertEqual(a[a.index('--resume') + 1], chat['session_id'])
        self.assertNotIn('--session-id', a)
        self.assertNotIn('--fork-session', a)
        self.assertEqual(a[a.index('--max-budget-usd') + 1], '2.99')      # budget minus what was spent
        # the resumed CLI reports the restored session total (0.01) plus this turn: only the turn is added
        res = next(e for e in evs if is_result(e))
        self.assertAlmostEqual(res['data']['cost_usd'], 0.01)
        self.assertAlmostEqual(self.m.get(chat['id'])['chat']['cost_usd'], 0.02)

    def test_close_route_closes_and_next_message_reopens(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.turn(chat['id'], 'one')
        self.m.close(chat['id'])
        got = self.m.get(chat['id'])['chat']
        self.assertEqual(got['state'], 'closed')
        self.assertFalse(got['open'])
        self.turn(chat['id'], 'two')
        self.assertIn('--resume', self.claude_calls()[-1]['argv'])


class Fork(Base):
    def make_session(self, sid='11111111-2222-4333-8444-555555555555'):
        import json
        d = os.path.join(self.env.projects, '-desktop-cwd')
        os.makedirs(d, exist_ok=True)
        p = os.path.join(d, sid + '.jsonl')
        with open(p, 'w') as fh:
            fh.write(json.dumps({'type': 'user', 'sessionId': sid, 'cwd': self.env.work, 'entrypoint': 'claude-desktop',
                                 'message': {'role': 'user', 'content': 'the original question'}}) + '\n')
            fh.write(json.dumps({'type': 'assistant', 'sessionId': sid, 'cwd': self.env.work,
                                 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'the original answer'}]}}) + '\n')
        return sid, p

    def test_continue_existing_session_forks(self):
        sid, p = self.make_session()
        before = open(p).read()
        chat = self.m.create(executor='claude', resume_session=sid)
        self.assertEqual(chat['forked_from'], sid)
        self.assertEqual(chat['dir'], self.env.work)         # cwd read from the transcript
        self.assertIsNone(chat['session_id'])
        self.turn(chat['id'], 'keep talking')
        a = self.claude_calls()[-1]['argv']
        self.assertEqual(a[a.index('--resume') + 1], sid)
        self.assertIn('--fork-session', a)
        self.assertNotIn('--session-id', a)
        got = self.m.get(chat['id'])
        new_sid = got['chat']['session_id']
        self.assertTrue(new_sid and new_sid != sid)
        self.assertEqual(open(p).read(), before)            # the original is never written to
        texts = [m['text'] for m in got['messages']]
        self.assertEqual(texts[:2], ['the original question', 'the original answer'])
        self.assertIn('keep talking', texts)

    def test_fork_false_continues_a_cli_session_in_place_but_never_a_desktop_one(self):
        sid, _ = self.make_session()
        chat = self.m.create(executor='claude', resume_session=sid, fork=False)
        self.assertEqual((chat['session_id'], chat['forked_from']), (sid, None))
        with self.assertRaises(C.ChatError) as e:
            self.m.create(executor='claude', resume_session='local_0f0f', fork=False)
        self.assertEqual(e.exception.status, 400)

    def test_unknown_session_is_404(self):
        with self.assertRaises(C.ChatError) as e:
            self.m.create(executor='claude', resume_session='99999999-2222-4333-8444-555555555555')
        self.assertEqual(e.exception.status, 404)


class Interrupt(Base):
    def test_interrupt_sends_control_request(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        sub = self.m.subscribe(chat['id'])
        try:
            self.m.message(chat['id'], 'slow')
            X.drain(sub, lambda e: e['event'] == 'delta')
            self.m.interrupt(chat['id'])
            evs = X.drain(sub, is_idle)
        finally:
            sub.close()
        self.assertTrue(any(is_result(e) for e in evs))
        self.assertEqual(evs[-1]['data']['state'], 'idle')
        ctl = [x['line'] for x in self.env.stdin_lines() if x['line'].get('type') == 'control_request']
        self.assertEqual(ctl[-1]['request']['subtype'], 'interrupt')
        self.assertTrue(ctl[-1]['request_id'])
        self.assertTrue(self.m.get(chat['id'])['chat']['open'])          # the process lives on

    def test_interrupt_falls_back_to_sigint(self):
        self.env.set_ctl(ignore_interrupt=True)
        chat = self.m.create(executor='claude', dir=self.env.work)
        sub = self.m.subscribe(chat['id'])
        try:
            self.m.message(chat['id'], 'slow')
            X.drain(sub, lambda e: e['event'] == 'delta')
            t0 = time.time()
            self.m.interrupt(chat['id'], grace_s=0.3)
            evs = X.drain(sub, is_idle)
        finally:
            sub.close()
        self.assertLess(time.time() - t0, 8)
        self.assertEqual(evs[-1]['data']['state'], 'idle')
        self.assertFalse(any(e['event'] == 'error' for e in evs))
        self.assertFalse(self.m.get(chat['id'])['chat']['open'])
        self.turn(chat['id'], 'continue')
        self.assertIn('--resume', self.claude_calls()[-1]['argv'])

    def test_interrupt_when_idle_is_a_noop(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        self.assertEqual(self.m.interrupt(chat['id'])['state'], 'idle')


class Codex(Base):
    def codex_calls(self):
        return [c for c in self.env.calls() if c['argv'][:1] == ['exec'] and '--help' not in c['argv']]

    def test_per_turn_exec_then_resume(self):
        chat = self.m.create(executor='codex', dir=self.env.work)
        self.assertEqual(chat['model'], 'gpt-6.3-astra')
        evs = self.turn(chat['id'], 'look it up')
        self.assertEqual(''.join(e['data']['text'] for e in evs if e['event'] == 'delta'), 'codex got it: look it up')
        tool = next(e for e in evs if e['event'] == 'tool')
        self.assertEqual(tool['data']['input_summary'], 'git status')
        self.assertTrue(any(e['event'] == 'tool_result' for e in evs))
        res = next(e for e in evs if is_result(e))
        self.assertIsNone(res['data']['cost_usd'])
        first = self.codex_calls()[0]
        a = first['argv']
        self.assertEqual(a[:2], ['exec', '--json'])
        self.assertEqual(a[a.index('-C') + 1], self.env.work)
        self.assertEqual(a[a.index('-m') + 1], 'gpt-6.3-astra')
        self.assertEqual(a[a.index('-s') + 1], 'workspace-write')
        self.assertEqual(a[-1], '-')
        self.assertEqual(first['stdin'], 'look it up')
        tid = first['thread']
        self.assertEqual(self.m.get(chat['id'])['chat']['session_id'], tid)
        self.turn(chat['id'], 'look again')
        a = self.codex_calls()[1]['argv']
        self.assertEqual(a[:3], ['exec', 'resume', '--json'])
        self.assertEqual(a[-2:], [tid, '-'])
        self.assertEqual(self.codex_calls()[1]['cwd'], self.env.work)
        msgs = self.m.get(chat['id'])['messages']
        self.assertEqual([m['role'] for m in msgs],
                         ['user', 'tool', 'tool_result', 'assistant', 'user', 'tool', 'tool_result', 'assistant'])
        self.assertEqual(msgs[0]['text'], 'look it up')

    def test_plan_mode_is_read_only(self):
        chat = self.m.create(executor='codex', dir=self.env.work, permission_mode='plan')
        self.turn(chat['id'], 'take a look')
        a = self.codex_calls()[0]['argv']
        self.assertEqual(a[a.index('-s') + 1], 'read-only')

    def test_continue_codex_session_forks(self):
        chat = self.m.create(executor='codex', dir=self.env.work)
        self.turn(chat['id'], 'one')
        tid = self.m.get(chat['id'])['chat']['session_id']
        fork = self.m.create(executor='codex', resume_session=tid, dir=self.env.work)
        self.turn(fork['id'], 'two')
        a = self.codex_calls()[-1]['argv']
        self.assertEqual(a[:3], ['exec', 'fork', tid])
        self.assertNotEqual(self.m.get(fork['id'])['chat']['session_id'], tid)

    def test_codex_failure_keeps_the_cli_reason(self):
        chat = self.m.create(executor='codex', dir=self.env.work)
        sub = self.m.subscribe(chat['id'])
        try:
            end = turn_end()
            self.m.message(chat['id'], 'spend-cap')
            evs = X.drain(sub, end)
        finally:
            sub.close()
        errors = [e['data']['message'] for e in evs if e['event'] == 'error']
        self.assertFalse(any('clamping' in m for m in errors), errors)   # warnings are not errors
        self.assertEqual(sum('spend cap' in m for m in errors), 1, errors)        # said once
        X.wait_for(lambda: self.m.get(chat['id'])['chat']['state'] == 'failed')
        err = self.m.get(chat['id'])['chat']['error']
        self.assertIn('spend cap', err)
        self.assertNotIn('WARN', err)
        from agent_hub import health as H
        self.assertIn('codex', H.blocked(C.store()))                         # the tier is marked on the board
        self.turn(chat['id'], 'done yet?')                                       # a later success clears it
        self.assertNotIn('codex', H.blocked(C.store()))

    def test_codex_interrupt(self):
        chat = self.m.create(executor='codex', dir=self.env.work)
        sub = self.m.subscribe(chat['id'])
        try:
            end = turn_end()
            self.m.message(chat['id'], 'slow')
            X.wait_for(lambda: self.codex_calls())
            time.sleep(0.2)
            self.m.interrupt(chat['id'])
            evs = X.drain(sub, end)
        finally:
            sub.close()
        self.assertEqual(evs[-1]['data']['state'], 'idle')


class Index(Base):
    def test_list_and_issue_binding(self):
        a = self.m.create(executor='claude', dir=self.env.work, issue_id='i_chat_1')
        self.m.create(executor='codex', dir=self.env.work)
        rows = self.m.list()
        self.assertEqual(len(rows), 2)
        self.assertEqual(self.m.list(issue_id='i_chat_1')[0]['id'], a['id'])
        self.assertEqual(self.env.store.memberships()['hub-chat:' + a['id']]['target'], 'issue:i_chat_1')

    def test_restart_marks_running_rows_idle(self):
        chat = self.m.create(executor='claude', dir=self.env.work)
        st = C.store()
        st.db.execute("UPDATE chat SET state='running' WHERE id=?", (chat['id'],))
        C.reset()
        self.assertEqual(C.manager().get(chat['id'])['chat']['state'], 'idle')

    def test_get_unknown_is_404(self):
        with self.assertRaises(C.ChatError) as e:
            self.m.get('c_nope')
        self.assertEqual(e.exception.status, 404)


def _alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    import subprocess
    r = subprocess.run(['ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True)
    return bool(r.stdout.strip()) and not r.stdout.strip().startswith('Z')


if __name__ == '__main__':
    unittest.main()
