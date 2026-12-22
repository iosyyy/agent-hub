"""Approvals and run requests at the store level: allow / deny / remember / timeout, the exact Claude Code reply,
and run-request approval calling a stubbed dispatch.start."""
import json
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import approvals as A  # noqa: E402
from agent_hub.issue_meta import Conflict  # noqa: E402
from agent_hub.store import Missing, Store  # noqa: E402

CFG = {'dispatch': {'budget_usd': 3, 'max_budget_usd': 20, 'approval_timeout_s': 900,
                    'profiles': {'opus': {'label': 'Claude Opus 5.5'}, 'codex': {'label': 'Codex'}}}}


class FakeDispatch:
    def __init__(self, fail=None):
        self.calls, self.fail = [], fail

    def start(self, issue_id, profile, budget_usd=None, permission_mode=None, repo=None, note=None):
        self.calls.append((issue_id, profile, budget_usd, permission_mode, note))
        if self.fail:
            raise ValueError(self.fail)
        return {'id': 'r_new', 'state': 'queued', 'issue_id': issue_id}


class Approvals(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.iid = self.st.create_issue('Change the login page')
        self.st.db.execute('CREATE TABLE IF NOT EXISTS run (id TEXT PRIMARY KEY, issue_id TEXT)')
        self.st.db.execute("INSERT INTO run(id, issue_id) VALUES ('r_1', ?)", (self.iid,))

    def tearDown(self):
        self.st.close()
        self.tmp.cleanup()

    def test_allow_reply_is_exact(self):
        inp = {'command': 'git status', 'description': 'x'}
        a = A.create(self.st, 'r_1', 'Bash', inp, tool_use_id='tu_1')
        self.assertEqual((a['state'], a['summary'], a['issue_id']), ('pending', 'git status', self.iid))
        ev = self.st.events()[0]
        self.assertEqual((ev['kind'], ev['ref'], ev['text']), ('needs_attention', 'issue:' + self.iid, 'Waiting for your approval · Bash git status'))
        self.assertEqual([x['id'] for x in A.pending(self.st)], [a['id']])
        A.decide(self.st, a['id'], 'allow')
        got = A.wait(self.st, a['id'], 1, 900)
        self.assertEqual(A.reply_text(got, inp), json.dumps({'behavior': 'allow', 'updatedInput': inp}, ensure_ascii=False))
        self.assertEqual(A.pending(self.st), [])
        with self.assertRaises(Conflict):
            A.decide(self.st, a['id'], 'deny')

    def test_deny_reply(self):
        a = A.create(self.st, 'r_1', 'Write', {'file_path': '/x/y.py', 'content': '...'})
        A.decide(self.st, a['id'], 'deny')
        r = A.reply(A.get(self.st, a['id']), {})
        self.assertEqual(r, {'behavior': 'deny', 'message': 'The user denied Write'})
        b = A.create(self.st, 'r_1', 'Write', {'file_path': '/x/z.py'})
        A.decide(self.st, b['id'], 'deny', message='do not change this file')
        self.assertEqual(A.reply(A.get(self.st, b['id']), {})['message'], 'The user denied Write: do not change this file')
        with self.assertRaises(ValueError):
            A.decide(self.st, b['id'], 'maybe')
        with self.assertRaises(Missing):
            A.decide(self.st, 'ap_nope', 'allow')

    def test_remember_allows_same_tool_for_that_run_only(self):
        a = A.create(self.st, 'r_1', 'Bash', {'command': 'ls'})
        A.decide(self.st, a['id'], 'allow', remember=True)
        b = A.create(self.st, 'r_1', 'Bash', {'command': 'pwd'})
        self.assertEqual(b['state'], 'allowed')
        self.assertEqual(A.reply(b, {'command': 'pwd'}), {'behavior': 'allow', 'updatedInput': {'command': 'pwd'}})
        self.assertEqual(A.create(self.st, 'r_1', 'Edit', {})['state'], 'pending')     # another tool
        self.assertEqual(A.create(self.st, 'r_2', 'Bash', {})['state'], 'pending')     # another run
        c = A.create(self.st, 'r_1', 'Write', {})
        A.decide(self.st, c['id'], 'deny', remember=True)                              # remember only for allow
        self.assertFalse(A.get(self.st, c['id'])['remember'])

    def test_timeout_expires_and_denies(self):
        a = A.create(self.st, 'r_1', 'Bash', {'command': 'rm -rf build'}, now=time.time() - 1000)
        t0 = time.time()
        got = A.wait(self.st, a['id'], 5, 900)
        self.assertLess(time.time() - t0, 1)
        self.assertEqual(got['state'], 'expired')
        self.assertEqual(A.reply(got, {}), {'behavior': 'deny', 'message': 'nobody approved within 15 minutes; denied Bash'})
        b = A.create(self.st, 'r_1', 'Bash', {})
        t0 = time.time()
        self.assertEqual(A.wait(self.st, b['id'], 0.5, 900)['state'], 'pending')     # wait window, no decision
        self.assertGreaterEqual(time.time() - t0, 0.4)

    def test_timeout_from_config(self):
        self.assertEqual(A.timeout_s({}), 900)
        self.assertEqual(A.timeout_s({'dispatch': {'approval_timeout_s': 60}}), 60)


class RunRequests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.iid = self.st.create_issue('Change the login page')

    def tearDown(self):
        self.st.close()
        self.tmp.cleanup()

    def test_approve_calls_dispatch_start(self):
        rq = A.request_run(self.st, CFG, self.iid, 'opus', 4, note='look at the tests first', requested_by='claude-cli:abc')
        self.assertEqual((rq['state'], rq['budget_usd']), ('pending', 4.0))
        self.assertEqual(self.st.events()[0]['text'], 'Waiting for you to approve a dispatch · Claude Opus 5.5 · cap $4')
        d = FakeDispatch()
        rq2, run = A.approve_request(self.st, CFG, rq['id'], d)
        self.assertEqual(d.calls, [(self.iid, 'opus', 4.0, None, 'look at the tests first')])
        self.assertEqual((rq2['state'], rq2['run_id'], run['id']), ('approved', 'r_new', 'r_new'))
        self.assertEqual(A.pending_requests(self.st), [])
        with self.assertRaises(Conflict):
            A.approve_request(self.st, CFG, rq['id'], d)

    def test_failed_start_stays_pending_and_reject(self):
        rq = A.request_run(self.st, CFG, self.iid, 'codex', None)
        self.assertEqual(rq['budget_usd'], 3.0)
        with self.assertRaises(ValueError):
            A.approve_request(self.st, CFG, rq['id'], FakeDispatch(fail='No local checkout of h5 found'))
        got = A.get_request(self.st, rq['id'])
        self.assertEqual((got['state'], got['error']), ('pending', 'No local checkout of h5 found'))
        self.assertEqual(A.reject_request(self.st, rq['id'])['state'], 'rejected')

    def test_validation(self):
        with self.assertRaises(ValueError):
            A.request_run(self.st, CFG, self.iid, 'gpt', 1)
        with self.assertRaises(ValueError):
            A.request_run(self.st, CFG, self.iid, 'opus', 50)
        with self.assertRaises(Missing):
            A.request_run(self.st, CFG, 'i_nope', 'opus', 1)


class ReviewFixes(unittest.TestCase):
    """Review of w3/issues (2026-12-20): atomic approve, finite budgets, expiry outside wait(), cancel, token, caps."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'hub.db')
        self.st = Store(self.path)
        self.iid = self.st.create_issue('Change the login page')

    def tearDown(self):
        self.st.close()
        self.tmp.cleanup()

    def _approve_in_thread(self, rqid, dispatch, results):
        st = Store(self.path)               # each request thread has its own connection
        try:
            A.approve_request(st, CFG, rqid, dispatch)
            results.append('ok')
        except Conflict as e:
            results.append(str(e))
        finally:
            st.close()

    def test_two_concurrent_approves_start_one_run(self):
        """Two approves let loose at the same moment: whatever the interleaving, one run starts."""
        import threading
        rq = A.request_run(self.st, CFG, self.iid, 'opus', 2)
        calls, results = [], []

        class Slow(FakeDispatch):
            def start(self, *a, **kw):
                calls.append(a)
                time.sleep(0.3)
                return {'id': 'r_one', 'state': 'queued'}
        d = Slow()
        ts = [threading.Thread(target=self._approve_in_thread, args=(rq['id'], d, results)) for _ in range(2)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        self.assertEqual(len(calls), 1)
        self.assertEqual(results.count('ok'), 1)
        # The loser is refused either way; which sentence it gets depends only on when it arrived: while the
        # winner was still starting the run ("being handled") or after it had finished ("already handled").
        # The two tests below pin each case.
        loser = next(r for r in results if r != 'ok')
        self.assertIn(loser, ('This dispatch request is already being handled', 'This dispatch request was already handled'))
        self.assertEqual(A.get_request(self.st, rq['id'])['state'], 'approved')

    def test_approve_while_another_is_starting_the_run(self):
        """The second approve arrives while the first is inside dispatch.start: refused as "being handled", and the
        request is still the first one's to finish."""
        import threading
        rq = A.request_run(self.st, CFG, self.iid, 'opus', 2)
        inside, release = threading.Event(), threading.Event()
        calls, results = [], []

        class Gated(FakeDispatch):
            def start(self, *a, **kw):
                calls.append(a)
                inside.set()
                release.wait(30)
                return {'id': 'r_one', 'state': 'queued'}
        d = Gated()
        winner = threading.Thread(target=self._approve_in_thread, args=(rq['id'], d, results))
        winner.start()
        try:
            self.assertTrue(inside.wait(30))
            self.assertEqual(A.get_request(self.st, rq['id'])['state'], 'approving')
            with self.assertRaises(Conflict) as cm:
                A.approve_request(self.st, CFG, rq['id'], d)
            self.assertEqual(str(cm.exception), 'This dispatch request is already being handled')
            with self.assertRaises(Conflict) as cm:
                A.reject_request(self.st, rq['id'])           # it cannot be rejected from under the approve either
            self.assertEqual(str(cm.exception), 'This dispatch request is already being handled')
        finally:
            release.set()
            winner.join()
        self.assertEqual((len(calls), results), (1, ['ok']))
        got = A.get_request(self.st, rq['id'])
        self.assertEqual((got['state'], got['run_id']), ('approved', 'r_one'))

    def test_approve_after_another_finished(self):
        rq = A.request_run(self.st, CFG, self.iid, 'opus', 2)
        d = FakeDispatch()
        A.approve_request(self.st, CFG, rq['id'], d)
        with self.assertRaises(Conflict) as cm:
            A.approve_request(self.st, CFG, rq['id'], d)
        self.assertEqual(str(cm.exception), 'This dispatch request was already handled')
        self.assertEqual(len(d.calls), 1)

    def test_claim_is_one_conditional_update(self):
        """Both callers read the row as pending (the narrowest race): the claim itself lets only one through."""
        rq = A.request_run(self.st, CFG, self.iid, 'opus', 2)
        real = A._need_pending
        d = FakeDispatch()
        other = Store(self.path)

        def stale_read(st, rqid):
            row = real(st, rqid)                  # this caller saw "pending" ...
            A._need_pending = real
            A.approve_request(other, CFG, rqid, d)                    # ... and another approve got in before its UPDATE
            return row
        A._need_pending = stale_read
        try:
            with self.assertRaises(Conflict) as cm:
                A.approve_request(self.st, CFG, rq['id'], d)
        finally:
            A._need_pending = real
            other.close()
        self.assertEqual(str(cm.exception), 'This dispatch request is already being handled')
        self.assertEqual(len(d.calls), 1)
        self.assertEqual(A.get_request(self.st, rq['id'])['state'], 'approved')

    def test_failed_start_goes_back_to_pending(self):
        rq = A.request_run(self.st, CFG, self.iid, 'opus', 2)
        with self.assertRaises(ValueError):
            A.approve_request(self.st, CFG, rq['id'], FakeDispatch(fail='broken'))
        got = A.get_request(self.st, rq['id'])
        self.assertEqual((got['state'], got['error']), ('pending', 'broken'))

    def test_non_finite_budgets_are_refused(self):
        for bad in (float('nan'), float('inf'), float('-inf')):
            with self.assertRaises(ValueError):
                A.request_run(self.st, CFG, self.iid, 'opus', bad)
        rq = A.request_run(self.st, CFG, self.iid, 'opus', 2)
        with self.assertRaises(ValueError):
            A.approve_request(self.st, CFG, rq['id'], FakeDispatch(), budget_usd=float('nan'))
        self.assertEqual(A.get_request(self.st, rq['id'])['state'], 'pending')

    def test_pending_expires_old_approvals_without_wait(self):
        old = A.create(self.st, 'r_1', 'Bash', {'command': 'ls'}, now=time.time() - 1000)
        new = A.create(self.st, 'r_1', 'Edit', {})
        self.assertEqual([a['id'] for a in A.pending(self.st, limit_s=900)], [new['id']])
        self.assertEqual(A.get(self.st, old['id'])['state'], 'expired')

    def test_cancel_marks_expired_and_only_pending(self):
        a = A.create(self.st, 'r_1', 'Bash', {'command': 'ls'})
        got = A.cancel(self.st, a['id'])
        self.assertEqual((got['state'], got['message']), ('expired', 'request cancelled'))
        self.assertEqual(A.reply(got, {})['behavior'], 'deny')
        b = A.create(self.st, 'r_1', 'Bash', {})
        A.decide(self.st, b['id'], 'allow')
        self.assertEqual(A.cancel(self.st, b['id'])['state'], 'allowed')        # a decision is never undone

    def test_decision_token_is_stable_and_random(self):
        t = A.decision_token()
        self.assertEqual(t, A.decision_token())
        self.assertGreaterEqual(len(t), 32)
        self.assertTrue(A.token_ok(t))
        self.assertFalse(A.token_ok(''))
        self.assertFalse(A.token_ok(None))
        self.assertFalse(A.token_ok(t + 'x'))

    def test_huge_input_is_capped(self):
        big = {'command': 'x' * 10, 'content': 'y' * (A.MAX_INPUT_BYTES + 10)}
        a = A.create(self.st, 'r_1', 'Write', big)
        self.assertEqual(a['summary'], 'x' * 10)
        self.assertEqual(a['input'], {'_truncated': True, 'bytes': len(json.dumps(big, ensure_ascii=False).encode())})
        nameless = {'k%d' % i: 'v' * 1000 for i in range(200)}            # no known key: summary from a capped dump
        self.assertLessEqual(len(A.summarize('X', nameless)), 120)


class McpConfig(unittest.TestCase):
    def test_run_mcp_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            old = os.environ.get('AGENT_HUB_DATA')
            os.environ['AGENT_HUB_DATA'] = tmp
            try:
                from agent_hub import config
                config.reset()
                args = A.claude_args('r_9')
                path = os.path.join(tmp, 'runs', 'r_9', 'mcp.json')
                self.assertEqual(args, ['--permission-prompt-tool', 'mcp__agent_hub__approve', '--mcp-config', path])
                with open(path) as fh:
                    j = json.load(fh)
                srv = j['mcpServers']['agent_hub']
                self.assertEqual(srv['args'][-1], 'mcp')
                self.assertTrue(srv['args'][0].endswith(os.path.join('bin', 'hub')))
                self.assertEqual(srv['env']['AGENT_HUB_RUN_ID'], 'r_9')
                self.assertEqual(srv['env']['AGENT_HUB_DATA'], tmp)
            finally:
                if old is None:
                    os.environ.pop('AGENT_HUB_DATA', None)
                else:
                    os.environ['AGENT_HUB_DATA'] = old
                config.reset()


if __name__ == '__main__':
    unittest.main()
