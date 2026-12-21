"""Track H routes over HTTP (in-process servers, fixture data, stub dispatch): tags CRUD, issue meta, relations,
list / get / context / progress for the MCP server, approvals (create, wait, decide) and run requests."""
import http.client
import json
import os
import sys
import tempfile
import threading
import time
import types
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub import approvals as A  # noqa: E402
from agent_hub import board, config  # noqa: E402
from agent_hub.server import plugins as P  # noqa: E402
from agent_hub.server.run import make_servers  # noqa: E402
from tests import restore_dispatch  # noqa: E402

from .test_legacy_fixture import free_ports  # noqa: E402

ENV_KEYS = ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')
MCP = {'X-Agent-Hub-Caller': 'mcp'}


def token():
    return {'X-Agent-Hub-Token': A.decision_token()}


class StubDispatch(types.ModuleType):
    def __init__(self):
        super().__init__('agent_hub.dispatch')
        self.calls = []

    def start(self, issue_id, profile, budget_usd=None, permission_mode=None, repo=None, note=None):
        self.calls.append(('start', issue_id, profile, budget_usd, permission_mode, note))
        if profile == 'codex':
            raise ValueError('No local checkout of h5 found')
        return {'id': 'r_stub', 'state': 'queued', 'profile': profile, 'issue_id': issue_id}

    def runs_for_issue(self, iid):
        return []

    def message(self, run_id, text):
        self.calls.append(('message', run_id, text))
        return {'id': run_id, 'state': 'queued'}

    def get(self, run_id, tail=200):
        if run_id != 'r_stub':
            raise LookupError('No such run')
        return {'run': {'id': run_id, 'state': 'done'}, 'log': []}


class Env:
    """Mixin (not a TestCase): fixture data dir, app + content servers on free ports, HTTP helpers."""

    @classmethod
    def start_env(cls):
        cls.saved = {k: os.environ.get(k) for k in ENV_KEYS}
        cls.tmp = tempfile.TemporaryDirectory()
        cfg, root = X.make_env(cls.tmp.name)
        data = cfg.pop('data_dir')
        cfg['dispatch'] = dict(cfg['dispatch'], approval_timeout_s=900)
        os.makedirs(data, exist_ok=True)
        with open(os.path.join(data, 'config.json'), 'w', encoding='utf-8') as f:
            json.dump(cfg, f, ensure_ascii=False)
        cls.data, cls.root = data, root
        cls.app, cls.content = free_ports(2)
        os.environ.update(AGENT_HUB_DATA=data, AGENT_HUB_PORT=str(cls.app), AGENT_HUB_CONTENT_PORT=str(cls.content))
        config.reset()
        P.reset()
        board.set_pr_fetcher(lambda u: None)
        cls.stub = StubDispatch()
        sys.modules['agent_hub.dispatch'] = cls.stub
        cls.servers = make_servers(config.get())
        for s in cls.servers:
            threading.Thread(target=s.serve_forever, daemon=True).start()

    @classmethod
    def stop_env(cls):
        for s in cls.servers:
            s.shutdown()
            s.server_close()
        restore_dispatch()
        board.set_pr_fetcher(board.gh_fetch_pr)
        for k, v in cls.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        config.reset()
        cls.tmp.cleanup()

    @classmethod
    def req(cls, method, path, body=None, headers=None, timeout=30, raw=None):
        h = {'Host': f'127.0.0.1:{cls.app}', 'Content-Type': 'application/json'}
        if method != 'GET':
            h['X-Agent-Hub'] = '1'
        h.update(headers or {})
        h = {k: v for k, v in h.items() if v is not None}
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else
                                            (b'{}' if method != 'GET' else None))
        c = http.client.HTTPConnection('127.0.0.1', cls.app, timeout=timeout)
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        raw = r.read()
        c.close()
        try:
            return r.status, json.loads(raw)
        except ValueError:
            return r.status, raw

    def board(self):
        return self.req('GET', '/api/v2/board')[1]

    def issue(self, iid):
        return next((i for i in self.board()['issues'] if i['id'] == iid), None)

    def new_issue(self, title):
        st, j = self.req('POST', '/api/v2/issues', {'title': title})
        self.assertEqual(st, 200, j)
        return j['issue_id']


class Http(Env, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.start_env()

    @classmethod
    def tearDownClass(cls):
        cls.stop_env()

    def test_tags_crud(self):
        st, j = self.req('POST', '/api/v2/tags', {'name': 'backend', 'color': '#0969DA'})
        self.assertEqual((st, j['tag']['name'], j['tag']['color']), (200, 'backend', '#0969da'))
        tid = j['tag']['id']
        self.assertEqual(self.req('POST', '/api/v2/tags', {'name': 'backend'})[0], 409)
        self.assertEqual(self.req('POST', '/api/v2/tags', {'name': ''})[0], 400)
        self.assertEqual(self.req('POST', '/api/v2/tags', {'name': 'x'}, headers={'X-Agent-Hub': None})[0], 403)
        st, j = self.req('PATCH', f'/api/v2/tags/{tid}', {'name': 'server side'})
        self.assertEqual((st, j['tag']['name']), (200, 'server side'))
        self.assertIn('server side', [t['name'] for t in self.req('GET', '/api/v2/tags')[1]['tags']])
        self.assertIn('server side', [t['name'] for t in self.board()['tags']])
        self.assertEqual(self.req('DELETE', f'/api/v2/tags/{tid}')[0], 200)
        self.assertEqual(self.req('DELETE', f'/api/v2/tags/{tid}')[0], 404)
        self.assertEqual(self.req('PATCH', '/api/v2/tags/t_nope', {'name': 'y'})[0], 404)

    def test_issue_meta_and_relations(self):
        a, b = self.new_issue('Parent'), self.new_issue('Child')
        tid = self.req('POST', '/api/v2/tags', {'name': 'urgent fix'})[1]['tag']['id']
        st, j = self.req('PATCH', f'/api/v2/issues/{b}/meta', {'priority': 'high', 'tags': [tid], 'parent_id': a})
        self.assertEqual((st, sorted(j['changed'])), (200, ['parent_id', 'priority', 'tags']))
        self.assertEqual(self.req('POST', f'/api/v2/issues/{b}/meta', {'priority': 'p1'})[0], 400)
        self.assertEqual(self.req('PATCH', f'/api/v2/issues/{b}/meta', {'tags': ['t_nope']})[0], 404)
        self.assertEqual(self.req('PATCH', f'/api/v2/issues/{a}/meta', {'parent_id': b})[0], 400)    # cycle
        self.assertEqual(self.req('PATCH', '/api/v2/issues/i_nope/meta', {'priority': 'low'})[0], 404)
        self.assertEqual(self.req('PATCH', f'/api/v2/issues/{b}/meta', {})[0], 400)
        ib = self.issue(b)
        self.assertEqual((ib['priority'], ib['tags'], ib['parent_id']), ('high', [tid], a))
        self.assertEqual(self.issue(a)['children'], [b])
        st, j = self.req('POST', f'/api/v2/issues/{a}/relations', {'type': 'blocks', 'issue_id': b})
        self.assertEqual(st, 200, j)
        rid = j['relation']['id']
        self.assertEqual(self.issue(b)['relations'][0]['type'], 'blocked_by')
        self.assertEqual(self.req('POST', f'/api/v2/issues/{a}/relations', {'type': 'x', 'issue_id': b})[0], 400)
        self.assertEqual(self.req('POST', f'/api/v2/issues/{a}/relations', {'type': 'related', 'issue_id': 'i_no'})[0], 404)
        self.assertEqual(self.req('DELETE', f'/api/v2/relations/{rid}')[0], 200)
        self.assertEqual((self.issue(a)['relations'], self.issue(b)['relations']), ([], []))
        st, j = self.req('POST', f'/api/v2/issues/{a}/tags', {'name': 'new tag'})
        self.assertEqual((st, j['tag']['name']), (200, 'new tag'))
        # the core PATCH still works on the same issue (writes.py route wins for /issues/<id>)
        self.assertEqual(self.req('PATCH', f'/api/v2/issues/{a}', {'title': 'Parent task'})[0], 200)

    def test_list_get_filters(self):
        a = self.new_issue('List filter Alpha')
        b = self.new_issue('List filter Beta')
        self.req('PATCH', f'/api/v2/issues/{a}/meta', {'priority': 'urgent'})
        self.req('POST', f'/api/v2/issues/{b}/tags', {'name': 'filter tag'})
        self.req('PATCH', f'/api/v2/issues/{b}/meta', {'parent_id': a})
        ids = lambda q: [i['id'] for i in self.req('GET', '/api/v2/issues' + q)[1]['issues']]  # noqa: E731
        self.assertEqual(ids('?priority=urgent'), [a])
        self.assertEqual(ids('?tag=filter%20tag'), [b])
        self.assertEqual(ids(f'?parent_id={a}'), [b])
        self.assertTrue({a, b} <= set(ids('?search=List%20filter')))
        self.assertIn(a, ids('?status=todo&limit=200'))
        self.assertEqual(self.req('GET', '/api/v2/issues?status=nope')[0], 400)
        st, j = self.req('GET', f'/api/v2/issues/{b}')
        self.assertEqual((st, j['issue']['id'], [t['name'] for t in j['tags']]), (200, b, ['filter tag']))
        self.assertEqual(self.req('GET', '/api/v2/issues/i_nope')[0], 404)

    def test_context_and_progress(self):
        b = self.board()
        iss = next(i for i in b['issues'] if any(w['native_id'] == X.A for w in i['workspaces']))
        st, j = self.req('GET', f'/api/v2/context?host_session={X.A}')
        self.assertEqual((st, j['issue_id'], j['via']), (200, iss['id'], 'host_session'))
        self.assertEqual(self.req('GET', '/api/v2/context?session=nobody')[1]['issue_id'], '')
        line = {'step': 'Track H · test', 'status': 'PASS', 'text': 'done', 'major': True}
        # a known session, through the MCP server: written to that session's progress dir
        st, j = self.req('POST', '/api/v2/progress', {**line, 'host_session': X.A}, headers=MCP)
        self.assertEqual(st, 200, j)
        self.assertEqual(j['issue_id'], iss['id'])
        self.assertTrue(j['path'].startswith(os.path.realpath(self.root)) or j['path'].startswith(self.root), j['path'])
        with open(j['path'], encoding='utf-8') as fh:
            got = json.loads(fh.read().splitlines()[-1])
        self.assertEqual((got['step'], got['status'], got['text'], got['major']), ('Track H · test', 'PASS', 'done', True))
        self.assertRegex(got['ts'], r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')
        self.assertEqual(self.req('POST', '/api/v2/progress', {**line, 'status': 'OK', 'host_session': X.A},
                                  headers=MCP)[0], 400)

    def test_progress_refuses_unknown_callers(self):
        line = {'step': 's', 'status': 'PASS', 'text': 't'}
        work = os.path.join(self.tmp.name, 'elsewhere')
        os.makedirs(work)
        st, j = self.req('POST', '/api/v2/progress', {**line, 'cwd': work}, headers=MCP)
        self.assertEqual(st, 400, j)
        self.assertFalse(os.path.exists(os.path.join(work, '.live-progress')))       # nothing created
        self.assertEqual(self.req('POST', '/api/v2/progress', line, headers=MCP)[0], 400)
        # run / session scoped writes only from the MCP server, and only for a run that exists
        self.assertEqual(self.req('POST', '/api/v2/progress', {**line, 'host_session': X.A})[0], 403)
        self.assertEqual(self.req('POST', '/api/v2/progress', {**line, 'run': 'r_nope'}, headers=MCP)[0], 400)

    def test_approval_wait_and_decide(self):
        self.assertEqual(self.req('POST', '/api/v2/approvals', {'tool_name': 'Bash', 'input': {}})[0], 403)   # not MCP
        st, j = self.req('POST', '/api/v2/approvals', {'tool_name': 'Bash', 'input': {'command': 'ls'}, 'run_id': 'r_x'},
                         headers=MCP)
        self.assertEqual((st, j['approval']['state']), (200, 'pending'))
        aid = j['approval']['id']
        self.assertIn(aid, [a['id'] for a in self.req('GET', '/api/v2/approvals')[1]['approvals']])
        self.assertIn(aid, [a['id'] for a in self.board()['approvals']])
        st, j = self.req('GET', f'/api/v2/approvals/{aid}/wait?timeout=0.3')
        self.assertEqual((st, j['final']), (200, False))

        def later():
            time.sleep(0.4)
            self.req('POST', f'/api/v2/approvals/{aid}', {'decision': 'allow', 'remember': True}, headers=token())
        threading.Thread(target=later).start()
        t0 = time.time()
        st, j = self.req('GET', f'/api/v2/approvals/{aid}/wait?timeout=10')
        self.assertLess(time.time() - t0, 5)
        self.assertEqual((j['final'], j['reply']), (True, {'behavior': 'allow', 'updatedInput': {'command': 'ls'}}))
        self.assertEqual(self.req('POST', f'/api/v2/approvals/{aid}', {'decision': 'deny'}, headers=token())[0], 409)
        st, j = self.req('POST', '/api/v2/approvals', {'tool_name': 'Bash', 'input': {'command': 'pwd'}, 'run_id': 'r_x'},
                         headers=MCP)
        self.assertEqual(j['approval']['state'], 'allowed')                                 # remembered
        self.assertEqual(self.req('POST', '/api/v2/approvals', {'input': {}}, headers=MCP)[0], 400)
        self.assertEqual(self.req('POST', '/api/v2/approvals/ap_nope', {'decision': 'allow'}, headers=token())[0], 404)
        self.assertEqual(self.req('GET', '/api/v2/approvals/ap_nope/wait')[0], 404)

    def test_run_requests(self):
        iid = self.new_issue('Dispatch request')
        st, j = self.req('POST', '/api/v2/run-requests', {'issue_id': iid, 'profile': 'opus', 'budget_usd': 2,
                                                          'note': 'n', 'requested_by': 'mcp'})
        self.assertEqual(st, 200, j)
        rq = j['run_request']['id']
        self.assertEqual(self.issue(iid)['needs'], 'Waiting for you to approve a dispatch: opus · cap $2')
        self.assertIn(rq, [r['id'] for r in self.req('GET', '/api/v2/run-requests')[1]['run_requests']])
        self.stub.calls.clear()
        st, j = self.req('POST', f'/api/v2/run-requests/{rq}/approve', {}, headers=token())
        self.assertEqual((st, j['run']['id'], j['run_request']['state']), (200, 'r_stub', 'approved'))
        self.assertEqual(self.stub.calls, [('start', iid, 'opus', 2.0, None, 'n')])
        self.assertEqual(self.req('POST', f'/api/v2/run-requests/{rq}/approve', {}, headers=token())[0], 409)
        st, j = self.req('POST', '/api/v2/run-requests', {'issue_id': iid, 'profile': 'codex', 'budget_usd': 1})
        rq2 = j['run_request']['id']
        st, j = self.req('POST', f'/api/v2/run-requests/{rq2}/approve', {}, headers=token())
        self.assertEqual((st, j['error']), (400, 'Dispatch failed: No local checkout of h5 found'))
        st, j = self.req('POST', f'/api/v2/run-requests/{rq2}/reject', {}, headers=token())
        self.assertEqual(j['run_request']['state'], 'rejected')
        self.assertEqual(self.req('POST', '/api/v2/run-requests', {'issue_id': iid, 'profile': 'nope'})[0], 400)
        self.assertEqual(self.req('POST', '/api/v2/run-requests', {'issue_id': 'i_no', 'profile': 'opus'})[0], 404)

    def test_decisions_need_the_page_token(self):
        iid = self.new_issue('token')
        rq = self.req('POST', '/api/v2/run-requests', {'issue_id': iid, 'profile': 'opus', 'budget_usd': 1})[1]
        rq = rq['run_request']['id']
        aid = self.req('POST', '/api/v2/approvals', {'tool_name': 'Bash', 'input': {}}, headers=MCP)[1]['approval']['id']
        for path, body in ((f'/api/v2/approvals/{aid}', {'decision': 'allow'}),
                           (f'/api/v2/run-requests/{rq}/approve', {}), (f'/api/v2/run-requests/{rq}/reject', {})):
            for h in (None, {'X-Agent-Hub-Token': 'guess'}, {'X-Agent-Hub-Token': ''}):
                st, j = self.req('POST', path, body, headers=h)
                self.assertEqual(st, 403, (path, h, j))
                self.assertIn('token', j['error'])
        self.assertEqual(self.req('GET', f'/api/v2/approvals/{aid}')[1]['approval']['state'], 'pending')
        self.assertEqual(self.req('POST', f'/api/v2/approvals/{aid}', {'decision': 'deny'}, headers=token())[0], 200)

    def test_nan_and_inf_budgets_are_400(self):
        iid = self.new_issue('budget')
        for bad in (b'NaN', b'Infinity', b'-Infinity'):
            raw = b'{"issue_id": "' + iid.encode() + b'", "profile": "opus", "budget_usd": ' + bad + b'}'
            self.assertEqual(self.req('POST', '/api/v2/run-requests', raw=raw)[0], 400, bad)
        rq = self.req('POST', '/api/v2/run-requests', {'issue_id': iid, 'profile': 'opus', 'budget_usd': 1})[1]
        rq = rq['run_request']['id']
        st, j = self.req('POST', f'/api/v2/run-requests/{rq}/approve', raw=b'{"budget_usd": NaN}', headers=token())
        self.assertEqual(st, 400, j)
        self.assertEqual(self.req('GET', '/api/v2/run-requests')[1]['run_requests'][-1]['state'], 'pending')

    def test_overdue_and_cancelled_approvals(self):
        from agent_hub.store import Store
        st = Store(os.path.join(self.data, 'hub.db'))
        old = A.create(st, 'r_old', 'Bash', {}, now=time.time() - 5000)
        st.close()
        self.assertNotIn(old['id'], [a['id'] for a in self.req('GET', '/api/v2/approvals')[1]['approvals']])
        self.assertNotIn(old['id'], [a['id'] for a in self.board()['approvals']])
        self.assertEqual(self.req('GET', f"/api/v2/approvals/{old['id']}")[1]['approval']['state'], 'expired')
        aid = self.req('POST', '/api/v2/approvals', {'tool_name': 'Bash', 'input': {}}, headers=MCP)[1]['approval']['id']
        self.assertEqual(self.req('POST', f'/api/v2/approvals/{aid}/cancel', {})[0], 403)          # MCP only
        st_, j = self.req('POST', f'/api/v2/approvals/{aid}/cancel', {}, headers=MCP)
        self.assertEqual((st_, j['approval']['state'], j['approval']['message']), (200, 'expired', 'request cancelled'))


if __name__ == '__main__':
    unittest.main()
