"""Phase-2 write API over HTTP (in-process servers on free ports, fixture data, a stub agent_hub.dispatch):
every route's happy path, 403 without X-Agent-Hub, 403 for a foreign Origin, 400 for a bad body, 404 for unknown ids."""
import http.client
import json
import os
import sys
import tempfile
import threading
import types
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub import board, config  # noqa: E402
from agent_hub.server import writes as W  # noqa: E402
from agent_hub.server.run import make_servers  # noqa: E402
from tests import restore_dispatch  # noqa: E402

from .test_legacy_fixture import free_ports  # noqa: E402

ENV_KEYS = ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')


class Stub(types.ModuleType):
    """A stand-in for track E's agent_hub.dispatch."""

    def __init__(self):
        super().__init__('agent_hub.dispatch')
        self.calls = []

    def start(self, issue_id, profile, budget_usd=None, permission_mode=None, repo=None, note=None):
        self.calls.append(('start', issue_id, profile, budget_usd, permission_mode, repo, note))
        if profile == 'broken':
            raise ValueError('No local checkout of h5 found')
        return {'id': 'r_1', 'state': 'queued', 'profile': profile, 'issue_id': issue_id}

    def stop(self, run_id):
        if run_id != 'r_1':
            raise LookupError('No such run')
        return {'id': run_id, 'state': 'stopped'}

    def message(self, run_id, text):
        if run_id == 'r_busy':
            e = RuntimeError('Running; cannot send a message')
            e.status = 409
            raise e
        return {'id': run_id, 'state': 'running', 'last_message': text}

    def get(self, run_id, tail=200):
        if run_id != 'r_1':
            raise LookupError('No such run')
        return {'run': {'id': run_id, 'state': 'done'}, 'log': [{'ts': 1, 'kind': 'text', 'text': 'hi'}][:tail]}

    def runs_for_issue(self, iid):
        return []


class HttpWrites(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.saved = {k: os.environ.get(k) for k in ENV_KEYS}
        cls.tmp = tempfile.TemporaryDirectory()
        cfg, root = X.make_env(cls.tmp.name)
        data = cfg.pop('data_dir')
        os.makedirs(data, exist_ok=True)
        with open(os.path.join(data, 'config.json'), 'w', encoding='utf-8') as f:
            json.dump(cfg, f, ensure_ascii=False)
        cls.data, cls.root = data, root
        cls.app, cls.content = free_ports(2)
        os.environ.update(AGENT_HUB_DATA=data, AGENT_HUB_PORT=str(cls.app), AGENT_HUB_CONTENT_PORT=str(cls.content))
        config.reset()
        board.set_pr_fetcher(lambda u: None)
        cls.servers = make_servers(config.get())
        for s in cls.servers:
            threading.Thread(target=s.serve_forever, daemon=True).start()
        cls.board = cls.get('/api/v2/board')[1]

    @classmethod
    def tearDownClass(cls):
        for s in cls.servers:
            s.shutdown()
            s.server_close()
        board.set_pr_fetcher(board.gh_fetch_pr)
        for k, v in cls.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        config.reset()
        cls.tmp.cleanup()

    def tearDown(self):
        restore_dispatch()

    # -- helpers
    @classmethod
    def req(cls, method, path, body=None, port=None, headers=None, raw=None):
        port = port or cls.app
        h = {'Host': f'127.0.0.1:{port}', 'X-Agent-Hub': '1', 'Content-Type': 'application/json'}
        h.update(headers or {})
        h = {k: v for k, v in h.items() if v is not None}
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        c = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        b = r.read()
        hdrs = {k.lower(): v for k, v in r.getheaders()}
        c.close()
        try:
            j = json.loads(b) if hdrs.get('content-type', '').startswith('application/json') else b
        except ValueError:
            j = b
        return r.status, j, hdrs

    @classmethod
    def get(cls, path, port=None):
        st, j, _ = cls.req('GET', path, port=port, headers={'X-Agent-Hub': None, 'Content-Type': None})
        return st, j

    def post(self, path, body=None, **kw):
        return self.req('POST', path, {} if body is None else body, **kw)[:2]

    def patch(self, path, body, **kw):
        return self.req('PATCH', path, body, **kw)[:2]

    def issue(self, b, iid):
        return next((i for i in b['issues'] if i['id'] == iid), None)

    def native_issue(self, b, native):
        return next(i for i in b['issues'] if any(w['native_id'] == native for w in i['workspaces']))

    # -- write rules, for every route
    ROUTES = [('POST', '/api/v2/issues'), ('PATCH', '/api/v2/issues/i_x'), ('POST', '/api/v2/issues/i_x/dispatch'),
              ('POST', '/api/v2/sessions/move'), ('POST', '/api/v2/projects'), ('PATCH', '/api/v2/projects/p_x'),
              ('POST', '/api/v2/inbox/accept'), ('POST', '/api/v2/runs/r_1/stop'), ('POST', '/api/v2/runs/r_1/message'),
              ('POST', '/api/v2/docs'), ('POST', '/api/v2/docs/d_x/link'), ('POST', '/api/v2/events/seen')]

    def test_every_route_refuses_without_header_and_with_foreign_origin(self):
        for m, p in self.ROUTES:
            st, j, _ = self.req(m, p, {}, headers={'X-Agent-Hub': None})
            self.assertEqual(st, 403, (m, p))
            self.assertEqual(j['ok'], False)
            self.assertIn('X-Agent-Hub', j['error'])
            for origin in ('http://evil.example', f'http://127.0.0.1:{self.content}', 'null'):
                st, j, _ = self.req(m, p, {}, headers={'Origin': origin})
                self.assertEqual(st, 403, (m, p, origin))
                self.assertIn('Origin', j['error'])
            st, _, _ = self.req(m, p, {}, headers={'Host': 'evil.example'})
            self.assertEqual(st, 403)

    def test_every_route_refuses_a_bad_body(self):
        for m, p in self.ROUTES:
            for raw in (b'{not json', b'[1, 2]', b'"text"', b'\xff\xfe'):
                st, j, _ = self.req(m, p, raw=raw)
                self.assertEqual(st, 400, (m, p, raw))
                self.assertFalse(j['ok'])
            st, j, _ = self.req(m, p, raw=b'{"title": "' + b'a' * (256 * 1024) + b'"}')
            self.assertEqual(st, 400)
            self.assertIn('256 KB', j['error'])

    def test_own_origin_is_accepted(self):
        for origin in (f'http://127.0.0.1:{self.app}', f'http://localhost:{self.app}'):
            st, j = self.post('/api/v2/projects', {'title': 'from the page'}, headers={'Origin': origin})
            self.assertEqual((st, j['ok']), (200, True), origin)

    def test_unknown_routes_and_methods(self):
        self.assertEqual(self.post('/api/v2/nope', {})[0], 404)
        self.assertEqual(self.req('PATCH', '/api/v2/issues', {})[0], 405)
        self.assertEqual(self.req('POST', '/api/state', {})[0], 405)        # not a write endpoint
        self.assertEqual(self.req('POST', '/api/v2/issues', {}, port=self.content)[0], 405)  # content port is read-only

    # -- issues
    def test_create_issue_todo_then_board_shows_it_at_once(self):
        st, j = self.post('/api/v2/issues', {'title': 'Manual task one', 'body': 'what to do', 'repo': 'acme-h5'})
        self.assertEqual((st, j['ok']), (200, True))
        iid = j['issue_id']
        i = self.issue(self.get('/api/v2/board')[1], iid)
        self.assertEqual((i['column'], i['created_by'], i['body'], i['repo'], i['workspaces']),
                         ('todo', 'user', 'what to do', 'h5', []))
        for bad in ({'title': 5}, {'title': 'x', 'then': 'later'}, {'title': 'x', 'repo': 'nope'}):
            self.assertEqual(self.post('/api/v2/issues', bad)[0], 400, bad)
        # no title: allowed, shown Untitled until the agent that takes it names it
        for empty in ({}, {'title': ''}, {'title': '   '}):
            st, j = self.post('/api/v2/issues', empty)
            self.assertEqual(st, 200, empty)
            self.assertEqual(self.issue(self.get('/api/v2/board')[1], j['issue_id'])['title'], '')
        st, j = self.post('/api/v2/issues', {'title': 'x', 'project_id': 'p_nope'})
        self.assertEqual(st, 404)
        self.assertIn('requirement', j['error'])

    def test_create_issue_and_dispatch(self):
        sys.modules['agent_hub.dispatch'] = None     # hide the installed module for the 501 path
        n = len(self.get('/api/v2/board')[1]['issues'])
        st, j = self.post('/api/v2/issues', {'title': 'Dispatch it', 'then': 'dispatch', 'profile': 'opus'})
        self.assertEqual((st, j['error']), (501, 'The dispatch module is not installed'))
        self.assertEqual(len(self.get('/api/v2/board')[1]['issues']), n)       # nothing written
        stub = sys.modules['agent_hub.dispatch'] = Stub()
        st, j = self.post('/api/v2/issues', {'title': 'Dispatch it', 'then': 'dispatch', 'profile': 'opus',
                                             'budget_usd': 2, 'permission_mode': 'plan'})
        self.assertEqual(st, 200)
        self.assertEqual(j['run']['state'], 'queued')
        self.assertEqual(stub.calls[-1][:5], ('start', j['issue_id'], 'opus', 2.0, 'plan'))
        st, j = self.post('/api/v2/issues', {'title': 'x', 'then': 'dispatch', 'profile': 'opus',
                                             'permission_mode': 'bypassPermissions'})
        self.assertEqual(st, 400)

    def test_patch_issue(self):
        iid = self.post('/api/v2/issues', {'title': 'Task to edit'})[1]['issue_id']
        st, j = self.patch(f'/api/v2/issues/{iid}', {'title': 'Edited', 'column': 'review', 'archived': True})
        self.assertEqual((st, j), (200, {'ok': True, 'issue_id': iid}))
        i = self.issue(self.get('/api/v2/board')[1], iid)
        self.assertEqual((i['title'], i['column'], i['column_source'], i['archived']), ('Edited', 'review', 'manual', True))
        self.patch(f'/api/v2/issues/{iid}', {'column': None, 'archived': None})
        i = self.issue(self.get('/api/v2/board')[1], iid)
        self.assertEqual((i['column'], i['column_source'], i['archived']), ('todo', 'derived', False))
        for bad in ({}, {'column': 'later'}, {'archived': 'yes'}, {'title': 7}):
            self.assertEqual(self.patch(f'/api/v2/issues/{iid}', bad)[0], 400, bad)
        self.assertEqual(self.patch('/api/v2/issues/i_nope', {'title': 'x'})[0], 404)
        self.assertEqual(self.patch(f'/api/v2/issues/{iid}', {'project_id': 'p_nope'})[0], 404)

    def test_patch_issue_project_and_inbox_accept(self):
        b = self.get('/api/v2/board')[1]
        ci = self.native_issue(b, X.C)
        pid = self.post('/api/v2/projects', {'title': 'Holding requirement'})[1]['project_id']
        self.assertEqual(self.patch(f"/api/v2/issues/{ci['id']}", {'project_id': pid})[0], 200)
        ci2 = self.issue(self.get('/api/v2/board')[1], ci['id'])
        self.assertEqual((ci2['project_id'], len(ci2['workspaces'])), (pid, len(ci['workspaces'])))
        self.patch(f"/api/v2/issues/{ci['id']}", {'project_id': 'inbox'})
        self.assertIsNone(self.issue(self.get('/api/v2/board')[1], ci['id'])['project_id'])
        self.patch(f"/api/v2/issues/{ci['id']}", {'project_id': None})
        # inbox accept
        b = self.get('/api/v2/board')[1]
        s = b['inbox_suggestions'][0]
        st, j = self.post('/api/v2/inbox/accept', s)
        self.assertEqual((st, j['ok']), (200, True))
        self.assertEqual(self.issue(self.get('/api/v2/board')[1], s['issue_id'])['project_id'], s['project_id'])
        self.assertEqual(self.post('/api/v2/inbox/accept', {'issue_id': s['issue_id']})[0], 400)
        self.assertEqual(self.post('/api/v2/inbox/accept', {'issue_id': 'i_nope', 'project_id': s['project_id']})[0], 404)
        self.patch(f"/api/v2/issues/{s['issue_id']}", {'project_id': None})

    # -- sessions
    def test_move_session(self):
        iid = self.post('/api/v2/issues', {'title': 'Task that takes the chat'})[1]['issue_id']
        key = 'desktop:' + X.D
        st, j = self.post('/api/v2/sessions/move', {'session': key, 'target': 'issue:' + iid})
        self.assertEqual((st, j['ok']), (200, True))
        i = self.issue(self.get('/api/v2/board')[1], iid)
        self.assertEqual([w['native_id'] for w in i['workspaces']], [X.D])
        st, _ = self.post('/api/v2/sessions/move', {'session': key, 'target': 'inbox'})
        di = self.native_issue(self.get('/api/v2/board')[1], X.D)
        self.assertEqual((di['project_id'], di['membership']['source']), (None, 'manual'))
        self.assertEqual(self.post('/api/v2/sessions/move', {'session': key, 'target': None})[0], 200)
        self.assertEqual(self.native_issue(self.get('/api/v2/board')[1], X.D)['membership']['locked'], False)
        for bad in ({}, {'session': key}, {'session': 'nocolon', 'target': 'inbox'},
                    {'session': key, 'target': 'elsewhere'}, {'session': key, 'target': 3}):
            self.assertEqual(self.post('/api/v2/sessions/move', bad)[0], 400, bad)
        self.assertEqual(self.post('/api/v2/sessions/move', {'session': 'desktop:local_nope', 'target': 'inbox'})[0], 404)
        self.assertEqual(self.post('/api/v2/sessions/move', {'session': key, 'target': 'issue:i_nope'})[0], 404)
        self.assertEqual(self.post('/api/v2/sessions/move', {'session': key, 'target': 'project:p_nope'})[0], 404)

    # -- projects
    def test_create_and_patch_project(self):
        st, j = self.post('/api/v2/projects', {'title': 'Manual requirement', 'key': 'HUB-77'})
        self.assertEqual((st, j['project_id']), (200, 'p_HUB-77'))
        p = next(p for p in self.get('/api/v2/board')[1]['projects'] if p['id'] == 'p_HUB-77')
        self.assertEqual((p['source'], p['pinned'], p['title'], p['key']), ('manual', True, 'Manual requirement', 'HUB-77'))
        self.assertEqual(self.patch('/api/v2/projects/p_HUB-77', {'pinned': False, 'title': 'Renamed'})[0], 200)
        p = next(p for p in self.get('/api/v2/board')[1]['projects'] if p['id'] == 'p_HUB-77')
        self.assertEqual((p['pinned'], p['title']), (False, 'Renamed'))
        self.patch('/api/v2/projects/p_HUB-77', {'archived': True})
        p = next(p for p in self.get('/api/v2/board')[1]['projects'] if p['id'] == 'p_HUB-77')
        self.assertTrue(p['archived'])
        for bad in ({}, {'title': ''}, {'title': 'x', 'key': 'a b'}):
            self.assertEqual(self.post('/api/v2/projects', bad)[0], 400, bad)
        self.assertEqual(self.patch('/api/v2/projects/p_HUB-77', {})[0], 400)
        self.assertEqual(self.patch('/api/v2/projects/p_HUB-77', {'pinned': 'no'})[0], 400)
        self.assertEqual(self.patch('/api/v2/projects/p_nope', {'pinned': True})[0], 404)

    def test_suggest_name_proposes_and_saves_nothing(self):
        from unittest import mock

        from agent_hub import inbox_ai
        pid = self.post('/api/v2/projects', {'title': 'please look at the orders page and tell me why it is slow'})[1]['project_id']
        p = next(p for p in self.get('/api/v2/board')[1]['projects'] if p['id'] == pid)
        self.assertEqual(p['title_source'], 'user')                    # typed by hand: offered, never flagged
        # refusals come before any model call: unknown requirement, nothing to name it from
        self.assertEqual(self.post('/api/v2/projects/p_nope/suggest-name')[0], 404)
        st, j = self.post(f'/api/v2/projects/{pid}/suggest-name')
        self.assertEqual((st, j), (409, {'ok': False, 'error': 'No tasks to name it from'}))
        with mock.patch.object(inbox_ai, 'suggest_name', return_value={'name': 'Orders page speed', 'cost': 0.03}) as sn:
            st, j = self.post(f'/api/v2/projects/{pid}/suggest-name')
        self.assertEqual((st, j), (200, {'ok': True, 'name': 'Orders page speed', 'cost': 0.03}))
        self.assertEqual(sn.call_args[0][1], pid)
        p = next(p for p in self.get('/api/v2/board')[1]['projects'] if p['id'] == pid)
        self.assertTrue(p['title'].startswith('please look at'))       # a proposal only
        self.assertEqual(self.req('POST', f'/api/v2/projects/{pid}/suggest-name', {}, headers={'X-Agent-Hub': None})[0], 403)
        auto = next(p for p in self.get('/api/v2/board')[1]['projects'] if p['source'].startswith('auto'))
        self.assertEqual(auto['title_source'], 'auto')                 # named after a conversation: flagged

    # -- dispatch routes
    def test_dispatch_routes_without_module_are_501(self):
        sys.modules['agent_hub.dispatch'] = None
        iid = self.post('/api/v2/issues', {'title': 'To dispatch'})[1]['issue_id']
        for m, p, body in (('POST', f'/api/v2/issues/{iid}/dispatch', {'profile': 'opus'}),
                           ('POST', '/api/v2/runs/r_1/stop', {}), ('POST', '/api/v2/runs/r_1/message', {'text': 'hi'})):
            st, j, _ = self.req(m, p, body)
            self.assertEqual((st, j['error']), (501, 'The dispatch module is not installed'), p)
        st, j = self.get('/api/v2/runs/r_1')
        self.assertEqual((st, j['error']), (501, 'The dispatch module is not installed'))

    def test_dispatch_routes_with_module(self):
        stub = sys.modules['agent_hub.dispatch'] = Stub()
        iid = self.post('/api/v2/issues', {'title': 'To dispatch'})[1]['issue_id']
        st, j = self.post(f'/api/v2/issues/{iid}/dispatch', {'profile': 'sonnet', 'note': 'Look at the tests first', 'repo': 'h5'})
        self.assertEqual((st, j['run']['id']), (200, 'r_1'))
        self.assertEqual(stub.calls[-1], ('start', iid, 'sonnet', None, None, 'h5', 'Look at the tests first'))
        self.assertEqual(self.post(f'/api/v2/issues/{iid}/dispatch', {})[0], 400)
        self.assertEqual(self.post(f'/api/v2/issues/{iid}/dispatch', {'profile': 'opus', 'budget_usd': -1})[0], 400)
        st, j = self.post(f'/api/v2/issues/{iid}/dispatch', {'profile': 'broken'})
        self.assertEqual((st, j['error']), (400, 'No local checkout of h5 found'))
        self.assertEqual(self.post('/api/v2/issues/i_nope/dispatch', {'profile': 'opus'})[0], 404)
        self.assertEqual(self.post('/api/v2/runs/r_1/stop')[1]['run']['state'], 'stopped')
        self.assertEqual(self.post('/api/v2/runs/r_x/stop')[0], 404)
        self.assertEqual(self.post('/api/v2/runs/r_1/message', {'text': 'Continue'})[1]['run']['last_message'], 'Continue')
        self.assertEqual(self.post('/api/v2/runs/r_1/message', {})[0], 400)
        # images: an old dispatch module without the parameter answers 501, a bad list 400
        st, j = self.post('/api/v2/runs/r_1/message', {'text': 'Look at the image', 'images': ['/tmp/a.png']})
        self.assertEqual((st, j['error']), (501, 'The dispatch module does not support attached images yet'))
        self.assertEqual(self.post('/api/v2/runs/r_1/message', {'text': 'x', 'images': 'a.png'})[0], 400)
        seen, orig = {}, stub.message
        stub.message = lambda run_id, text, images=None: seen.update(images=images) or {'id': run_id, 'state': 'running'}
        st, j = self.post('/api/v2/runs/r_1/message', {'text': 'Look at the image', 'images': ['/tmp/a.png']})
        self.assertEqual((st, seen['images']), (200, ['/tmp/a.png']))
        stub.message = orig
        st, j = self.post('/api/v2/runs/r_busy/message', {'text': 'x'})
        self.assertEqual((st, j['error']), (409, 'Running; cannot send a message'))
        st, j = self.get('/api/v2/runs/r_1?tail=1')
        self.assertEqual((st, j['run']['state'], len(j['log'])), (200, 'done', 1))
        self.assertEqual(self.get('/api/v2/runs/r_x')[0], 404)

    # -- docs
    def test_docs_add_link_get_and_serve(self):
        iid = self.post('/api/v2/issues', {'title': 'With a doc'})[1]['issue_id']
        st, j = self.post('/api/v2/docs', {'title': 'Plan', 'kind': 'spec', 'issue_id': iid,
                                           'content': '# Plan\n\n- one\n- two', 'format': 'md'})
        self.assertEqual(st, 200)
        did, url = j['doc_id'], j['url']
        self.assertEqual(url, f'http://127.0.0.1:{self.content}/d/{did}/')
        i = self.issue(self.get('/api/v2/board')[1], iid)
        self.assertEqual(i['docs'], [{'id': did, 'title': 'Plan', 'kind': 'spec', 'url': url}])
        st, j = self.get(f'/api/v2/docs/{did}')
        self.assertEqual((st, j['doc']['title'], j['links'][0]['target']), (200, 'Plan', 'issue:' + iid))
        self.assertEqual(self.get('/api/v2/docs/d_nope')[0], 404)
        # the page, on the content port only, sandboxed
        st, body, h = self.req('GET', f'/d/{did}/', port=self.content)
        self.assertEqual(st, 200)
        self.assertIn(b'<li>one</li>', body)
        self.assertEqual(h['content-security-policy'],
                         'sandbox allow-scripts; frame-ancestors http://127.0.0.1:* http://localhost:*')
        self.assertEqual(h['x-content-type-options'], 'nosniff')
        st, _, h = self.req('GET', f'/d/{did}', port=self.content)
        self.assertEqual((st, h.get('location')), (302, f'/d/{did}/'))
        self.assertEqual(self.req('GET', f'/d/{did}/', port=self.app)[0], 404)
        self.assertEqual(self.req('GET', '/d/d_ffffffff/', port=self.content)[0], 404)
        self.assertEqual(self.req('GET', '/d/../hub.db', port=self.content)[0], 404)
        # link to a project, unlink from the issue
        st, j = self.post(f'/api/v2/docs/{did}/link', {'project_id': 'p_ACME-1949'})
        self.assertEqual((st, j['target']), (200, 'project:p_ACME-1949'))
        self.post(f'/api/v2/docs/{did}/link', {'issue_id': iid, 'unlink': True})
        b = self.get('/api/v2/board')[1]
        self.assertEqual(self.issue(b, iid)['docs'], [])
        self.assertIn(did, [d['id'] for p in b['projects'] if p['id'] == 'p_ACME-1949' for d in p['docs']])
        self.assertEqual(self.post(f'/api/v2/docs/{did}/link', {})[0], 400)
        self.assertEqual(self.post('/api/v2/docs/d_nope/link', {'issue_id': iid})[0], 404)
        self.assertEqual(self.post(f'/api/v2/docs/{did}/link', {'issue_id': 'i_nope'})[0], 404)

    def test_docs_from_a_file_and_bad_bodies(self):
        f = os.path.join(self.tmp.name, 'design.html')
        with open(f, 'w', encoding='utf-8') as fh:
            fh.write('<html><body><script>parent.x=1</script>Design</body></html>')
        st, j = self.post('/api/v2/docs', {'title': 'Design doc', 'kind': 'design', 'path': f})
        self.assertEqual(st, 200)
        st, body, h = self.req('GET', f"/d/{j['doc_id']}/", port=self.content)
        self.assertIn(b'Design', body)
        self.assertIn('sandbox', h['content-security-policy'])
        for bad in ({'title': 't', 'kind': 'design'},                               # neither path nor content
                    {'title': 't', 'kind': 'design', 'path': f, 'content': 'x'},    # both
                    {'title': 't', 'kind': 'poster', 'content': 'x'},
                    {'title': '', 'kind': 'note', 'content': 'x'},
                    {'title': 't', 'kind': 'note', 'content': 'x', 'format': 'pdf'},
                    {'title': 't', 'kind': 'note', 'path': 'relative/x.md'},
                    {'title': 't', 'kind': 'note', 'path': '/etc/passwd'},
                    {'title': 't', 'kind': 'note', 'content': 'x', 'issue_id': 'a', 'project_id': 'b'}):
            self.assertEqual(self.post('/api/v2/docs', bad)[0], 400, bad)
        self.assertEqual(self.post('/api/v2/docs', {'title': 't', 'kind': 'note', 'content': 'x',
                                                    'issue_id': 'i_nope'})[0], 404)

    # -- events, search
    def test_events_seen(self):
        from agent_hub.store import Store
        st = Store(os.path.join(self.data, 'hub.db'))
        eid = st.add_event('major', 'issue:i_x', 'Breakthrough · test', major=True, dedupe='http-test')
        st.close()
        self.assertEqual(self.post('/api/v2/events/seen', {'ids': [eid]}), (200, {'ok': True, 'seen': 1}))
        ev = next(e for e in self.get('/api/v2/board')[1]['events'] if e['id'] == eid)
        self.assertTrue(ev['seen'])
        for bad in ({}, {'ids': 'x'}, {'ids': ['a']}, {'ids': [True]}):
            self.assertEqual(self.post('/api/v2/events/seen', bad)[0], 400, bad)

    def test_a_turn_ending_reads_turn_done_and_a_finished_run_stays_run_done(self):
        from agent_hub.store import Store
        st = Store(os.path.join(self.data, 'hub.db'))
        turn = st.add_event('run_done', 'issue:i_x', 'Finished · a conversation', dedupe='done|desktop:x|1')
        run = st.add_event('run_done', 'issue:i_x', 'Finished · a run', dedupe='run|r_9|1|run_done')
        st.close()
        W.invalidate()                                                  # an event alone does not rebuild the board
        kinds = {e['id']: e['kind'] for e in self.get('/api/v2/board')[1]['events']}
        self.assertEqual((kinds[turn], kinds[run]), ('turn_done', 'run_done'))

    def test_search_reflects_a_write_at_once(self):
        st, j = self.get('/api/v2/search?q=' + 'welcome')
        self.assertEqual(st, 200)
        self.assertIn('issue', [r['kind'] for r in j['results']])
        iid = self.post('/api/v2/issues', {'title': 'Searchonly task'})[1]['issue_id']
        import urllib.parse
        st, j = self.get('/api/v2/search?q=' + urllib.parse.quote('Searchonly'))
        self.assertEqual(j['results'][0], {'kind': 'issue', 'id': iid, 'title': 'Searchonly task',
                                           'sub': f"MISC-{j['results'][0]['sub'].split(' ')[0].split('-')[1]} · Unsorted · To do", 'hit': 'Searchonly task', 'href': f'#/i/{iid}'})
        self.assertEqual(self.get('/api/v2/search?q=')[1], {'results': []})

    def test_board_cache_is_dropped_after_cli_style_writes(self):
        self.get('/api/v2/board')
        st = W.get_store()
        iid = st.create_issue('Written by another process')                  # like the CLI: straight into the store
        self.assertIsNotNone(self.issue(self.get('/api/v2/board')[1], iid))


if __name__ == '__main__':
    unittest.main()
