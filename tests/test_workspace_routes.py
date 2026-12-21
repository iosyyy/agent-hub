"""Track I routes over HTTP (agent_hub/server/routes_workspace.py through the plug-in loader)."""
import http.client
import json
import os
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dispatchfix as X  # noqa: E402
from agent_hub import config  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import runs as R  # noqa: E402
from agent_hub import settings as S  # noqa: E402
from agent_hub import workspace_ops as W  # noqa: E402
from agent_hub.server import plugins as P  # noqa: E402
from tests.test_legacy_fixture import free_ports  # noqa: E402


class Routes(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = {k: os.environ.get(k) for k in ('AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT', 'PATH')}
        self.env = X.Env(self.tmp.name)
        self.app, content = free_ports(2)
        os.environ.update({'AGENT_HUB_PORT': str(self.app), 'AGENT_HUB_CONTENT_PORT': str(content)})
        self.bin = os.path.join(self.tmp.name, 'bin')
        os.makedirs(self.bin)
        os.environ['PATH'] = self.bin + ':/usr/bin:/bin'
        self.saved_fb = S.IDEA_FALLBACKS
        S.IDEA_FALLBACKS = ()
        config.reset()
        P.reset()
        from agent_hub.server.run import make_servers
        self.a, self.c = make_servers()
        threading.Thread(target=self.a.serve_forever, daemon=True).start()

    def tearDown(self):
        self.a.shutdown()
        self.a.server_close()
        self.c.server_close()
        P.reset()
        S.IDEA_FALLBACKS = self.saved_fb
        self.env.close()
        for k, v in self.old.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        config.reset()
        self.tmp.cleanup()

    def req(self, method, path, body=None):
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=30)
        h = {'Host': f'127.0.0.1:{self.app}', 'X-Agent-Hub': '1', 'Content-Type': 'application/json'}
        data = json.dumps(body).encode() if body is not None else (b'{}' if method != 'GET' else None)
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        out = r.status, json.loads(r.read() or b'null')
        c.close()
        return out

    def done_run(self):
        run = D.start('i_hand_1', 'opus', budget_usd=1)
        return X.wait_for(lambda: D.get(run['id'])['run'] if D.get(run['id'])['run']['state'] == 'done' else None)

    def test_settings_and_repo(self):
        st, b = self.req('GET', '/api/v2/settings')
        self.assertEqual(st, 200)
        self.assertEqual(b['default_profile'], 'opus')
        self.assertEqual(len(b['executors']), 8)
        st, b = self.req('PATCH', '/api/v2/settings', {'profiles': {'x': {'executor': 'nope'}}})
        self.assertEqual(st, 400)
        self.assertIn('nope', b['error'])
        st, b = self.req('PATCH', '/api/v2/settings', {'switches': {'sound': True}})
        self.assertEqual((st, b['ok'], b['settings']['switches']['sound']), (200, True, True))
        st, b = self.req('PATCH', '/api/v2/repos/agent-hub', {'setup_script': 'echo hi'})
        self.assertEqual(st, 403)
        self.assertIn('so an agent cannot change scripts over the API', b['error'])
        st, b = self.req('PATCH', '/api/v2/settings', {'editor': '/bin/sh'})
        self.assertEqual(st, 403)
        st, b = self.req('PATCH', '/api/v2/repos/agent-hub', {'dev_port_env': 'APP_PORT'})
        self.assertEqual((st, b['repo']['dev_port_env']), (200, 'APP_PORT'))
        st, b = self.req('GET', '/api/v2/repos/agent-hub')
        self.assertEqual((st, b['copy_files'], b['path'], b['locked']['setup_script']), (200, [], self.env.repo, True))
        self.assertEqual(self.req('GET', '/api/v2/repos/nope')[0], 404)

    def test_workspace_lifecycle(self):
        self.env.config['repos']['agent-hub']['setup_script'] = 'echo prepared'      # file-only field
        self.env.write_config()
        run = self.done_run()
        wid = R.workspace_id(run['id'])
        st, b = self.req('GET', f"/api/v2/runs/{run['id']}/processes")
        self.assertEqual(st, 200)
        self.assertEqual([p['kind'] for p in b['processes']][:2], ['setup', 'agent'])
        st, b = self.req('GET', f"/api/v2/processes/{b['processes'][0]['id']}/log?tail=5")
        self.assertEqual(st, 200)
        self.assertIn('prepared', b['log'])
        st, b = self.req('PATCH', f'/api/v2/workspaces/{wid}', {'name': 'rename', 'pinned': True})
        self.assertEqual((st, b['workspace']['name'], b['workspace']['pinned']), (200, 'rename', True))
        rec = os.path.join(self.tmp.name, 'open.argv')
        X.write(os.path.join(self.bin, 'open'), '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done > "' + rec + '"\n')
        os.chmod(os.path.join(self.bin, 'open'), 0o755)
        st, b = self.req('POST', f'/api/v2/workspaces/{wid}/open', {'app': 'terminal'})
        self.assertEqual(st, 200)
        self.assertEqual(X.read(rec).splitlines(), ['-a', 'Terminal', run['worktree']])
        self.assertEqual(self.req('POST', f'/api/v2/workspaces/{wid}/open', {'app': 'sh'})[0], 400)
        st, b = self.req('POST', f'/api/v2/workspaces/{wid}/dev/start')
        self.assertEqual(st, 400)
        self.assertIn('dev script', b['error'])
        st, b = self.req('GET', f'/api/v2/workspaces/{wid}/dev')
        self.assertEqual((st, b['dev']['state']), (200, 'none'))
        st, b = self.req('POST', f"/api/v2/runs/{run['id']}/new-session", {'text': 'start over'})
        self.assertEqual(st, 200)
        self.assertNotEqual(b['run']['session_id'], run['session_id'])
        X.wait_for(lambda: D.get(run['id'])['run']['state'] == 'done')
        self.assertEqual(self.req('POST', f"/api/v2/runs/{run['id']}/new-session", {'text': ' '})[0], 400)
        st, b = self.req('GET', '/api/v2/worktrees?sizes=0')
        self.assertEqual(st, 200)
        self.assertEqual([w['run_id'] for w in b['worktrees']], [run['id']])
        st, b = self.req('POST', '/api/v2/worktrees/cleanup', {})
        self.assertEqual((st, b['dry_run'], b['would_remove']), (200, True, []))
        st, b = self.req('DELETE', f'/api/v2/workspaces/{wid}')
        self.assertEqual(st, 400)
        self.assertIn('confirm', b['error'])
        st, b = self.req('DELETE', f'/api/v2/workspaces/{wid}', {'confirm': 1})
        self.assertEqual((st, b['deleted']), (200, True))
        self.assertFalse(os.path.exists(run['worktree']))

    def test_slash_commands(self):
        d = os.path.join(self.env.repo, '.claude', 'commands')
        os.makedirs(d)
        X.write(os.path.join(d, 'ship-it.md'), '---\ndescription: Release\n---\n')
        st, b = self.req('GET', '/api/v2/agents/claude/slash-commands?repo=agent-hub')
        self.assertEqual(st, 200)
        self.assertIn({'name': '/ship-it', 'description': 'Release', 'scope': 'project'}, b['commands'])
        self.assertEqual(self.req('GET', '/api/v2/agents/nope/slash-commands')[0], 404)


if __name__ == '__main__':
    unittest.main()
