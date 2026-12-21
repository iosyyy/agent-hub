"""`bin/hub mcp` end to end: a real subprocess on stdio against an in-process app server (fixture data, stub dispatch).
initialize -> tools/list -> tools/call create_issue / get_issue / update_issue / add_tag / create_relation /
report_progress / add_doc / start_run -> the user approves the run request (stub dispatch.start); then the
permission-prompt tool `approve` with allow / deny / remember / timeout, checked against the exact reply shape."""
import json
import os
import queue
import subprocess
import sys
import threading
import time
import unittest

from .test_issues_http import Env, token

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HUB = os.path.join(ROOT, 'bin', 'hub')


class Mcp:
    """A `bin/hub mcp` child speaking JSON lines."""

    def __init__(self, env, cwd):
        self.p = subprocess.Popen([sys.executable, HUB, 'mcp'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, cwd=cwd, env=env, text=True, encoding='utf-8')
        self.q = queue.Queue()
        self.n = 0
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.p.stdout:
            self.q.put(json.loads(line))

    def send(self, method, params=None, notify=False):
        msg = {'jsonrpc': '2.0', 'method': method}
        if params is not None:
            msg['params'] = params
        if not notify:
            self.n += 1
            msg['id'] = self.n
        self.p.stdin.write(json.dumps(msg, ensure_ascii=False) + '\n')
        self.p.stdin.flush()
        return msg.get('id')

    def wait(self, mid, timeout=20):
        end = time.time() + timeout
        held = []
        try:
            while time.time() < end:
                try:
                    m = self.q.get(timeout=0.2)
                except queue.Empty:
                    continue
                if m.get('id') == mid:
                    return m
                held.append(m)
            raise AssertionError(f'no reply to {mid}')
        finally:
            for m in held:
                self.q.put(m)

    def rpc(self, method, params=None, timeout=20):
        return self.wait(self.send(method, params), timeout)

    def call(self, name, args, timeout=20):
        r = self.rpc('tools/call', {'name': name, 'arguments': args}, timeout)
        self.last = r
        res = r['result']
        text = res['content'][0]['text']
        try:
            return json.loads(text), res
        except ValueError:
            return text, res

    def close(self):
        try:
            self.p.stdin.close()
            self.p.wait(timeout=5)
        except Exception:
            self.p.kill()
        for s in (self.p.stdout, self.p.stderr):
            try:
                s.close()
            except Exception:
                pass


class McpStdio(Env, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.start_env()
        cls.work = os.path.join(cls.tmp.name, 'agent-work')
        os.makedirs(cls.work)

    @classmethod
    def tearDownClass(cls):
        cls.stop_env()

    def env(self, **extra):
        e = {k: v for k, v in os.environ.items() if not k.startswith(('CLAUDE_CODE_', 'AGENT_HUB_'))}
        e.update(AGENT_HUB_DATA=self.data, AGENT_HUB_PORT=str(self.app), AGENT_HUB_CONTENT_PORT=str(self.content))
        e.update(extra)
        return e

    def open(self, **extra):
        m = Mcp(self.env(**extra), self.work)
        self.addCleanup(m.close)
        r = m.rpc('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {},
                                 'clientInfo': {'name': 'test', 'version': '1'}})
        self.assertEqual(r['result']['protocolVersion'], '2025-06-18')
        self.assertEqual(r['result']['serverInfo']['name'], 'agent-hub')
        self.assertIn('tools', r['result']['capabilities'])
        m.send('notifications/initialized', notify=True)
        return m

    def test_protocol_basics(self):
        m = self.open()
        self.assertEqual(m.rpc('ping')['result'], {})
        tools = m.rpc('tools/list')['result']['tools']
        names = {t['name'] for t in tools}
        self.assertEqual(names, {'get_context', 'list_issues', 'get_issue', 'create_issue', 'update_issue', 'add_tag',
                                 'create_relation', 'add_doc', 'report_progress', 'start_run', 'message_run', 'get_run',
                                 'approve', 'board_overview', 'list_tasks', 'get_task', 'whoami', 'claim_task',
                                 'release_task', 'set_status', 'link_requirement', 'list_unclaimed', 'set_meta'})
        for t in tools:
            self.assertEqual(t['inputSchema']['type'], 'object')
            self.assertTrue(t['description'])
        self.assertEqual(m.rpc('nope/method')['error']['code'], -32601)
        self.assertEqual(m.rpc('tools/call', {'name': 'nope', 'arguments': {}})['error']['code'], -32602)
        r = m.rpc('initialize', {'protocolVersion': '1999-01-01'})
        self.assertEqual(r['result']['protocolVersion'], '2025-11-25')           # newest legacy version
        # modern era: discover, per-request version, resultType, unknown version error
        d = m.rpc('server/discover', {'_meta': {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}})['result']
        self.assertIn('2026-07-28', d['supportedVersions'])
        self.assertEqual(d['resultType'], 'complete')
        r = m.rpc('tools/list', {'_meta': {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}})['result']
        self.assertEqual(r['resultType'], 'complete')
        e = m.rpc('tools/list', {'_meta': {'io.modelcontextprotocol/protocolVersion': '1900-01-01'}})['error']
        self.assertEqual((e['code'], e['data']['requested']), (-32022, '1900-01-01'))

    def test_issue_tools_progress_doc_and_start_run(self):
        m = self.open()
        parent, _ = m.call('create_issue', {'title': 'MCP parent task', 'priority': 'high'})
        pid = parent['issue_id']
        child, res = m.call('create_issue', {'title': 'MCP subtask', 'description': 'details', 'parent_id': pid,
                                             'tags': ['mcp', 'backend']})
        self.assertNotIn('isError', res)
        cid = child['issue_id']
        got, _ = m.call('get_issue', {'issue_id': cid})
        self.assertEqual((got['title'], got['body'], got['parent_id'], sorted(got['tags'])),
                         ('MCP subtask', 'details', pid, ['backend', 'mcp']))
        self.assertEqual(m.call('get_issue', {'issue_id': pid})[0]['priority'], 'high')
        upd, _ = m.call('update_issue', {'issue_id': cid, 'priority': 'low', 'title': 'MCP subtask edited', 'tags': ['mcp']})
        self.assertEqual(upd['changed'], ['priority', 'tags', 'title'])
        got, _ = m.call('get_issue', {'issue_id': cid})
        self.assertEqual((got['title'], got['priority'], got['tags']), ('MCP subtask edited', 'low', ['mcp']))
        self.assertEqual(m.call('add_tag', {'issue_id': cid, 'tag': 'Third'})[0]['tag']['name'], 'Third')
        rel, _ = m.call('create_relation', {'issue_id': pid, 'type': 'blocks', 'related_id': cid})
        self.assertEqual(rel['type'], 'blocks')
        self.assertEqual(m.call('get_issue', {'issue_id': cid})[0]['relations'][0]['type'], 'blocked_by')
        lst, _ = m.call('list_issues', {'parent_id': pid})
        self.assertEqual([i['id'] for i in lst['issues']], [cid])
        err, res = m.call('get_issue', {'issue_id': 'i_nope'})
        self.assertTrue(res['isError'])
        self.assertIn('No such task', err)
        # a caller nobody knows: no issue, and no progress written anywhere
        ctx, _ = m.call('get_context', {})
        self.assertEqual(ctx['issue_id'], '')
        err, res = m.call('report_progress', {'step': 'Track H · MCP', 'status': 'RUNNING', 'text': 'Testing'})
        self.assertTrue(res['isError'])
        self.assertIn('The board cannot find you', err)
        self.assertFalse(os.path.exists(os.path.join(self.work, '.live-progress')))
        err, res = m.call('get_issue', {})
        self.assertEqual((err, res['isError']), ('Missing arguments: issue_id', True))   # the MCP process runs in English (the default)
        doc, res = m.call('add_doc', {'title': 'Design', 'kind': 'design', 'content': '# Title', 'format': 'md',
                                      'issue_id': cid})
        self.assertNotIn('isError', res, doc)
        self.assertEqual(doc['linked'], 'issue:' + cid)
        self.assertIn(doc['doc_id'], [d['id'] for d in m.call('get_issue', {'issue_id': cid})[0]['docs']])
        err, res = m.call('start_run', {'profile': 'opus', 'budget_usd': 2})              # no issue known
        self.assertTrue(res['isError'])
        sr, res = m.call('start_run', {'issue_id': cid, 'profile': 'opus', 'budget_usd': 2, 'note': 'Read the code first'})
        self.assertEqual(sr['state'], 'awaiting_approval')
        rq = sr['run_request']['id']
        self.assertEqual(sr['run_request']['requested_by'], 'cwd:' + os.path.realpath(self.work))
        self.assertEqual(self.issue(cid)['needs'], 'Waiting for you to approve a dispatch: opus · cap $2')
        self.stub.calls.clear()
        st, j = self.req('POST', f'/api/v2/run-requests/{rq}/approve', {}, headers=token())
        self.assertEqual((st, j['run']['id']), (200, 'r_stub'))
        self.assertEqual(self.stub.calls, [('start', cid, 'opus', 2.0, None, 'Read the code first')])
        run, res = m.call('get_run', {'run_id': 'r_stub'})
        self.assertEqual(run['run']['state'], 'done')
        msg, _ = m.call('message_run', {'run_id': 'r_stub', 'text': 'Continue'})
        self.assertEqual(msg['run']['id'], 'r_stub')

    def test_context_from_desktop_session_env(self):
        from tests.fixtures import datafix as X
        m = self.open(CLAUDE_CODE_HOST_SESSION_ID=X.A)
        ctx, _ = m.call('get_context', {})
        b = self.board()
        iss = next(i for i in b['issues'] if any(w['native_id'] == X.A for w in i['workspaces']))
        self.assertEqual((ctx['issue_id'], ctx['via']), (iss['id'], 'host_session'))
        t, _ = m.call('add_tag', {'tag': 'Desktop session'})
        self.assertEqual(t['issue_id'], iss['id'])
        p, res = m.call('report_progress', {'step': 'Track H · MCP', 'status': 'RUNNING', 'text': 'Testing'})
        self.assertNotIn('isError', res, p)
        self.assertEqual(p['issue_id'], iss['id'])
        with open(p['path'], encoding='utf-8') as fh:
            self.assertEqual(json.loads(fh.read().splitlines()[-1])['text'], 'Testing')

    # -- approvals through the permission-prompt tool
    def _decide_when_pending(self, tool, decision, remember=False, message=None):
        def go():
            end = time.time() + 15
            while time.time() < end:
                aps = self.req('GET', '/api/v2/approvals')[1]['approvals']
                mine = [a for a in aps if a['tool'] == tool]
                if mine:
                    body = {'decision': decision, 'remember': remember}
                    if message:
                        body['message'] = message
                    self.req('POST', f"/api/v2/approvals/{mine[0]['id']}", body, headers=token())
                    return
                time.sleep(0.1)
        t = threading.Thread(target=go)
        t.start()
        return t

    def test_approve_allow_deny_remember(self):
        m = self.open(AGENT_HUB_RUN_ID='r_mcp')
        inp = {'command': 'npm test', 'description': 'Run the tests'}
        t = self._decide_when_pending('Bash', 'allow', remember=True)
        text, res = m.call('approve', {'tool_name': 'Bash', 'input': inp, 'tool_use_id': 'toolu_1'})
        t.join()
        self.assertEqual(set(res), {'content'})                  # no structuredContent, no isError
        self.assertEqual(len(res['content']), 1)
        self.assertEqual(res['content'][0]['type'], 'text')
        self.assertEqual(json.loads(res['content'][0]['text']), {'behavior': 'allow', 'updatedInput': inp})
        # remembered: the next Bash prompt of this run is allowed at once
        t0 = time.time()
        text, _ = m.call('approve', {'tool_name': 'Bash', 'input': {'command': 'ls'}})
        self.assertLess(time.time() - t0, 3)
        self.assertEqual(text, {'behavior': 'allow', 'updatedInput': {'command': 'ls'}})
        t = self._decide_when_pending('Write', 'deny', message='Do not touch the config')
        text, res = m.call('approve', {'tool_name': 'Write', 'input': {'file_path': '/tmp/x'}})
        t.join()
        self.assertEqual(text, {'behavior': 'deny', 'message': 'The user denied Write: Do not touch the config'})
        self.assertEqual(set(res), {'content'})

    def test_cancelled_approve_expires_and_gets_no_reply(self):
        m = self.open(AGENT_HUB_RUN_ID='r_cancel')
        mid = m.send('tools/call', {'name': 'approve', 'arguments': {'tool_name': 'NotebookEdit', 'input': {}}})
        end, aid = time.time() + 10, None
        while time.time() < end and not aid:
            aid = next((a['id'] for a in self.req('GET', '/api/v2/approvals')[1]['approvals']
                        if a['tool'] == 'NotebookEdit'), None)
            time.sleep(0.05)
        self.assertTrue(aid)
        m.send('notifications/cancelled', {'requestId': mid, 'reason': 'user interrupted'}, notify=True)
        end, state = time.time() + 10, 'pending'
        while time.time() < end and state == 'pending':
            state = self.req('GET', f'/api/v2/approvals/{aid}')[1]['approval']['state']
            time.sleep(0.05)
        self.assertEqual(state, 'expired')
        with self.assertRaises(AssertionError):
            m.wait(mid, timeout=1.5)                         # no response for a cancelled request
        self.assertEqual(m.rpc('ping')['result'], {})          # the session still works

    def test_empty_batch_is_invalid(self):
        m = self.open()
        m.p.stdin.write('[]\n')
        m.p.stdin.flush()
        self.assertEqual(m.wait(None, timeout=5)['error']['code'], -32600)

    def test_approve_timeout_and_hub_down(self):
        cfgp = os.path.join(self.data, 'config.json')
        with open(cfgp, encoding='utf-8') as fh:
            saved = fh.read()
        cfg = json.loads(saved)
        cfg['dispatch']['approval_timeout_s'] = 1
        with open(cfgp, 'w', encoding='utf-8') as fh:
            json.dump(cfg, fh, ensure_ascii=False)
        try:
            m = self.open(AGENT_HUB_RUN_ID='r_slow')
            t0 = time.time()
            text, res = m.call('approve', {'tool_name': 'Edit', 'input': {'file_path': 'a.py'}}, timeout=30)
            self.assertLess(time.time() - t0, 10)
            self.assertEqual(text, {'behavior': 'deny', 'message': 'nobody approved within 1 seconds; denied Edit'})  # hub in this process (zh), MCP process English
            self.assertEqual(set(res), {'content'})
        finally:
            with open(cfgp, 'w', encoding='utf-8') as fh:
                fh.write(saved)
        # nothing listens on this port: deny with a reason, never an allow
        from .test_legacy_fixture import free_ports
        dead = Mcp(self.env(AGENT_HUB_PORT=str(free_ports(1)[0]), AGENT_HUB_RUN_ID='r_x', AGENT_HUB_MCP_NO_ENSURE='1'),
                   self.work)
        self.addCleanup(dead.close)
        dead.rpc('initialize', {'protocolVersion': '2025-06-18'})
        text, res = dead.call('approve', {'tool_name': 'Bash', 'input': {}}, timeout=60)
        self.assertEqual(text['behavior'], 'deny')
        self.assertIn('Cannot ask for approval', text['message'])


class PrintConfig(unittest.TestCase):
    def test_print_config_is_pure_json(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            env = {k: v for k, v in os.environ.items() if not k.startswith('AGENT_HUB_')}
            env['AGENT_HUB_DATA'] = tmp
            r = subprocess.run([sys.executable, HUB, 'mcp', '--print-config'], capture_output=True, text=True,
                               env=env, timeout=20)
        self.assertEqual(r.returncode, 0, r.stderr)
        srv = json.loads(r.stdout)['mcpServers']['agent_hub']
        self.assertEqual((srv['type'], srv['args'][-1]), ('stdio', 'mcp'))
        self.assertTrue(os.path.isfile(srv['args'][0]))
        self.assertIn('claude mcp add agent_hub', r.stderr)


class ContextCache(unittest.TestCase):
    def test_empty_context_is_not_cached_and_found_one_expires(self):
        from agent_hub import mcp_server as S

        class FakeClient:
            def __init__(self):
                self.answers, self.calls = [{'issue_id': ''}, {'issue_id': 'i_1'}, {'issue_id': 'i_2'}], 0

            def get(self, path, params=None, timeout=15):
                self.calls += 1
                return self.answers[min(self.calls - 1, len(self.answers) - 1)]
        c = FakeClient()
        t = S.Tools(c, {'run': '', 'session': '', 'host_session': '', 'cwd': '/x'}, cfg_raw={})
        self.assertEqual(t.ctx()['issue_id'], '')
        self.assertEqual(t.ctx()['issue_id'], 'i_1')         # asked again: the empty answer was not kept
        self.assertEqual(t.ctx()['issue_id'], 'i_1')         # cached now
        self.assertEqual(c.calls, 2)
        t._ctx_at -= S.CTX_TTL_S + 1
        self.assertEqual(t.ctx()['issue_id'], 'i_2')         # TTL passed
        self.assertEqual(c.calls, 3)

    def test_internal_key_error_is_not_a_missing_argument(self):
        from agent_hub import mcp_server as S

        class Boom(S.Tools):
            def get_run(self, a):
                return {}['nope']
        srv = S.Server(out=None, tools=Boom(None, {}, cfg_raw={}))
        res = srv._call('get_run', {'run_id': 'r_1'})
        self.assertTrue(res['isError'])
        self.assertNotIn('Missing arguments', res['content'][0]['text'])


if __name__ == '__main__':
    unittest.main()
