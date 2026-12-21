"""Collaboration over the wire: POST /api/v2/hooks (gate, additionalContext once), `bin/hub hook` as a real
subprocess against the in-process hub, the claim routes, and every new MCP tool over a pipe."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

from .test_issues_http import Env
from .test_mcp_stdio import HUB, Mcp

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
import datafix as X  # noqa: E402

CLI_BG = '77777777-7777-4777-8777-777777777777'
HOOK = {'X-Agent-Hub-Caller': 'hook'}
CLI = {'X-Agent-Hub-Caller': 'cli'}


class CollabHttp(Env, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.start_env()

    @classmethod
    def tearDownClass(cls):
        cls.stop_env()

    def env(self, **extra):
        e = {k: v for k, v in os.environ.items() if not k.startswith(('CLAUDE_CODE_', 'AGENT_HUB_', 'CODEX_'))}
        e.update(AGENT_HUB_DATA=self.data, AGENT_HUB_PORT=str(self.app), AGENT_HUB_CONTENT_PORT=str(self.content),
                 AGENT_HUB_MCP_NO_ENSURE='1')
        e.update(extra)
        return e

    def issue_of(self, native):
        b = self.board()
        return next(i for i in b['issues'] if any(w['native_id'] == native for w in i['workspaces']))

    def test_1_hook_gate_state_and_context_once(self):
        beat = {'session': CLI_BG, 'agent': 'claude', 'event': 'UserPromptSubmit', 'state': 'running',
                'prompt_hash': 'x', 'prompt_excerpt': 'Build the board'}
        self.assertEqual(self.req('POST', '/api/v2/hooks', beat)[0], 403)
        st, j = self.req('POST', '/api/v2/hooks', beat, headers=HOOK)
        self.assertEqual(st, 200, j)
        self.assertIn('link_requirement', j['context'])
        self.assertIn('is not under a requirement yet', j['context'])
        self.assertLessEqual(len(j['context'].splitlines()), 6)
        i = self.issue_of(CLI_BG)
        self.assertIn(f"{i['space']}-{i['seq']}", j['context'])
        st, j = self.req('POST', '/api/v2/hooks', beat, headers=HOOK)
        self.assertEqual(j['context'], '')                                # said once
        w = next(w for w in i['workspaces'] if w['native_id'] == CLI_BG)
        self.assertEqual((w['state'], w['state_source']), ('running', 'hook'))
        self.assertEqual(self.req('POST', '/api/v2/hooks', {'agent': 'claude'}, headers=HOOK)[0], 400)

    def test_2_real_hook_subprocess_prints_additional_context(self):
        from agent_hub.server import routes_collab as RC
        RC._last_force = 0.0                       # test 1 forced a rebuild a moment ago (one per 10 s)
        payload = {'session_id': X.CODEX_EXEC, 'transcript_path': None, 'cwd': self.root, 'model': 'gpt-6.3-astra',
                   'hook_event_name': 'UserPromptSubmit', 'permission_mode': 'default', 'prompt': 'Fix a bug',
                   'turn_id': 't'}
        r = subprocess.run([sys.executable, HUB, 'hook', 'codex', 'UserPromptSubmit'], input=json.dumps(payload),
                           capture_output=True, text=True, env=self.env(), timeout=10)
        self.assertEqual(r.returncode, 0, r.stderr)
        out = json.loads(r.stdout)
        self.assertEqual(out['hookSpecificOutput']['hookEventName'], 'UserPromptSubmit')
        self.assertIn('link_requirement', out['hookSpecificOutput']['additionalContext'])
        r = subprocess.run([sys.executable, HUB, 'hook', 'codex', 'Stop'], input='garbage', capture_output=True,
                           text=True, env=self.env(), timeout=10)
        self.assertEqual((r.returncode, r.stdout), (0, ''))

    def test_3_claim_routes(self):
        body = {'session': CLI_BG, 'new_requirement': 'Jira-like board', 'theme': 'Frontend', 'agent': 'claude'}
        self.assertEqual(self.req('POST', '/api/v2/claims', body)[0], 403)
        st, j = self.req('POST', '/api/v2/claims', body, headers=CLI)
        self.assertEqual(st, 200, j)
        self.assertEqual((j['claim']['requirement'], j['claim']['theme']), ('Jira-like board', 'Frontend'))
        i = self.issue_of(CLI_BG)
        self.assertEqual(i['project_id'], j['claim']['requirement_id'])
        p = next(p for p in self.board()['projects'] if p['id'] == i['project_id'])
        self.assertEqual(p['theme'], 'Frontend')
        # the next prompt is told the claim changed
        beat = {'session': CLI_BG, 'agent': 'claude', 'event': 'UserPromptSubmit', 'state': 'running'}
        ctx = self.req('POST', '/api/v2/hooks', beat, headers=HOOK)[1]['context']
        self.assertIn('Jira-like board', ctx)
        # conflicts between two live sessions
        lab = f"{i['space']}-{i['seq']}"
        self.req('POST', '/api/v2/hooks', {'session': X.CODEX_EXEC, 'agent': 'codex', 'event': 'Stop',
                                           'state': 'idle'}, headers=HOOK)
        self.assertEqual(self.req('POST', '/api/v2/claims', {'session': CLI_BG, 'issue': lab}, headers=CLI)[0], 200)
        st, j = self.req('POST', '/api/v2/claims', {'session': X.CODEX_EXEC, 'issue': lab}, headers=CLI)
        self.assertEqual(st, 409)
        self.assertIn(CLI_BG, j['error'])
        st, j = self.req('POST', '/api/v2/claims/status', {'session': CLI_BG, 'text': 'Writing tests'}, headers=CLI)
        self.assertEqual(j['claim']['text'], 'Writing tests')
        self.assertEqual(len(self.req('GET', '/api/v2/claims')[1]['claims']), 1)
        self.assertTrue(self.req('POST', '/api/v2/claims/release', {'session': CLI_BG}, headers=CLI)[1]['released'])
        self.assertEqual(self.req('POST', '/api/v2/claims', {'session': CLI_BG, 'issue': 'NOPE-1'}, headers=CLI)[0], 404)

    def test_4_mcp_tools(self):
        m = Mcp(self.env(CLAUDE_CODE_SESSION_ID=CLI_BG), self.root)
        self.addCleanup(m.close)
        r = m.rpc('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {},
                                 'clientInfo': {'name': 't', 'version': '1'}})
        self.assertIn('link_requirement', r['result']['instructions'])
        m.send('notifications/initialized', notify=True)
        ov, _ = m.call('board_overview', {})
        self.assertEqual(set(ov['columns']), {'todo', 'attention', 'running', 'review', 'done'})
        self.assertTrue(ov['spaces'])
        self.assertTrue(any(s['session'] for s in ov['running_sessions']))
        every, _ = m.call('list_tasks', {})
        self.assertTrue(every['tasks'])
        space = every['tasks'][0]['space']
        tasks, _ = m.call('list_tasks', {'space': space})
        self.assertTrue(tasks['tasks'])
        self.assertTrue(all(t['space'] == space for t in tasks['tasks']))
        t0 = tasks['tasks'][0]
        d, _ = m.call('get_task', {'task': t0['id']})
        self.assertEqual(d['issue_id'], t0['issue_id'])
        self.assertIn('sessions', d)
        _, res = m.call('get_task', {'task': 'NOPE-404'})
        self.assertTrue(res['isError'])
        me, _ = m.call('whoami', {})
        self.assertEqual(me['session'], CLI_BG)
        self.assertEqual(me['task']['issue_id'], self.issue_of(CLI_BG)['id'])
        c, _ = m.call('link_requirement', {'new_requirement': 'Filed via MCP', 'theme': 'backend'})
        self.assertEqual((c['claim']['requirement'], c['claim']['theme'], c['claim']['agent']), ('Filed via MCP', 'backend', 'claude'))
        c, _ = m.call('claim_task', {'task': me['task']['id']})
        self.assertEqual(c['claim']['issue_id'], me['task']['issue_id'])
        s, _ = m.call('set_status', {'text': 'Finished writing', 'state': 'done'})
        self.assertEqual((s['claim']['text'], s['claim']['state']), ('Finished writing', 'done'))
        u, _ = m.call('list_unclaimed', {})
        self.assertIn('nothing is dispatched automatically', u['note'])   # the CLI / MCP side runs in English
        self.assertTrue(all(t['column'] == 'todo' for t in u['tasks']))
        r, _ = m.call('release_task', {})
        self.assertTrue(r['released'])
        _, res = m.call('link_requirement', {})
        self.assertTrue(res['isError'])

    def test_5_set_meta_over_http_mcp_and_cli(self):
        i = self.issue_of(CLI_BG)
        lab = f"{i['space']}-{i['seq']}"
        body = {'session': CLI_BG, 'category': 'qa', 'priority': 'high', 'tags': ['board']}
        self.assertEqual(self.req('POST', '/api/v2/claims/meta', body)[0], 403)
        st, j = self.req('POST', '/api/v2/claims/meta', {**body, 'task': lab}, headers=CLI)
        self.assertEqual(st, 200, j)
        self.assertEqual((j['meta']['category'], j['meta']['priority'], j['meta']['tags']), ('qa', 'high', ['board']))
        x = self.issue_of(CLI_BG)
        self.assertEqual((x['category'], x['category_source'], x['priority_source']), ('qa', 'agent', 'agent'))
        self.assertEqual(self.req('POST', '/api/v2/claims/meta', {'session': CLI_BG, 'category': 'nope'},
                                  headers=CLI)[0], 400)
        # the user's choice from the page wins; an agent's PATCH (MCP update_issue) keeps it
        self.assertEqual(self.req('PATCH', f"/api/v2/issues/{i['id']}/meta", {'category': 'design'})[0], 200)
        st, j = self.req('PATCH', f"/api/v2/issues/{i['id']}/meta", {'category': 'bug', 'estimate': 3},
                         headers={'X-Agent-Hub-Caller': 'mcp'})
        self.assertEqual((st, j.get('kept'), j['changed']), (200, ['category'], ['estimate']))
        x = self.issue_of(CLI_BG)
        self.assertEqual((x['category'], x['category_source'], x['estimate']), ('design', 'user', 3))
        # MCP set_meta
        m = Mcp(self.env(CLAUDE_CODE_SESSION_ID=CLI_BG), self.root)
        self.addCleanup(m.close)
        m.rpc('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 't', 'version': '1'}})
        r, _ = m.call('set_meta', {'task': lab, 'category': 'backend', 'priority': 'low', 'tags': ['backend', 'board']})
        self.assertEqual((r['meta']['kept'], r['meta']['priority'], sorted(r['meta']['tags'])), (['category'], 'low', sorted(['backend', 'board'])))
        _, res = m.call('set_meta', {'task': lab})
        self.assertTrue(res['isError'])
        # CLI
        r = subprocess.run([sys.executable, HUB, 'meta', '--task', lab, '--priority', 'urgent', '--tags', 'urgent,board'],
                           capture_output=True, text=True, env=self.env(), timeout=20)
        self.assertEqual(r.returncode, 0, r.stderr)
        out = json.loads(r.stdout)
        self.assertEqual((out['priority'], sorted(out['tags']), out['issue_key']), ('urgent', sorted(['urgent', 'board']), lab))
        r = subprocess.run([sys.executable, HUB, 'meta', '--task', lab, '--category', 'zzz'], capture_output=True,
                           text=True, env=self.env(), timeout=20)
        self.assertEqual(r.returncode, 1)
        self.assertIn('category can only be', r.stderr)
        # the requirement page's fields
        pid = self.board()['projects'][0]['id']
        st, j = self.req('PATCH', f'/api/v2/projects/{pid}', {'theme': 'Collaboration', 'status': 'running', 'eta': {'qa': '2026-12-31'}})
        self.assertEqual(st, 200, j)
        p = next(p for p in self.board()['projects'] if p['id'] == pid)
        self.assertEqual((p['theme'], p['status_manual'], p['eta']), ('Collaboration', 'running', {'qa': '2026-12-31'}))
        self.assertEqual(self.req('PATCH', f'/api/v2/projects/{pid}', {'status': 'x'})[0], 400)


if __name__ == '__main__':
    unittest.main()


class StopNudge(unittest.TestCase):
    def test_hook_prints_block_only_for_claude_stop(self):
        from unittest import mock

        from agent_hub import hooks
        raw = json.dumps({'session_id': 's-1', 'hook_event_name': 'Stop', 'stop_hook_active': False, 'cwd': '/x'})
        with mock.patch.object(hooks, 'post', return_value={'block': 'File it first'}) as post:
            out = hooks.run('claude', 'Stop', raw, port=1, data_dir=tempfile.mkdtemp())
        self.assertEqual(json.loads(out), {'decision': 'block', 'reason': 'File it first'})
        self.assertFalse(post.call_args[0][0]['stop_active'])
        with mock.patch.object(hooks, 'post', return_value={'block': 'File it first'}):   # Codex takes the same output
            self.assertEqual(json.loads(hooks.run('codex', 'Stop', raw, port=1, data_dir=tempfile.mkdtemp())),
                             {'decision': 'block', 'reason': 'File it first'})
        with mock.patch.object(hooks, 'post', return_value={'context': 'x'}):
            self.assertEqual(hooks.run('claude', 'Stop', raw, port=1, data_dir=tempfile.mkdtemp()), '')
