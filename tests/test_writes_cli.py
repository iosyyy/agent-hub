"""Phase-2 CLI verbs through bin/hub (a temp data dir, no server): issue new / list, move, doc add / link / list,
and the dispatch verbs without track E."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub.store import Store  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HUB = os.path.join(REPO, 'bin', 'hub')


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = os.path.join(self.tmp.name, 'data')
        self.env = {k: v for k, v in os.environ.items()
                    if k not in ('CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_SESSION_ID')}
        self.env.update(AGENT_HUB_DATA=self.data, AGENT_HUB_PORT='28950', AGENT_HUB_CONTENT_PORT='28951')
        st = Store(os.path.join(self.data, 'hub.db'))
        st.save_snapshot([], [{'id': 'i_local_aaaa', 'title': 'auto'}],
                         [{'id': 'w_1', 'issue_id': 'i_local_aaaa', 'source': 'desktop', 'native_id': 'local_aaaa',
                           'snapshot': {}}])
        st.close()
        with open(os.path.join(self.data, 'config.json'), 'w', encoding='utf-8') as fh:   # a sample repo to name
            json.dump({'repos': {'acme-h5': {'short': 'h5', 'github': 'acme/acme-h5', 'side': 'frontend'}}}, fh)

    def tearDown(self):
        self.tmp.cleanup()

    def hub(self, *args, stdin=None, env=None):
        r = subprocess.run([sys.executable, HUB, *args], capture_output=True, text=True, input=stdin,
                           env={**self.env, **(env or {})}, timeout=30)
        return r.returncode, r.stdout, r.stderr

    def store(self):
        return Store(os.path.join(self.data, 'hub.db'))

    def test_issue_new_and_list(self):
        code, out, err = self.hub('issue', 'new', '--title', 'CLI task', '--body', 'details', '--repo', 'h5')
        self.assertEqual(code, 0, err)
        iid, url = out.split()[:2]
        self.assertTrue(iid.startswith('i_u'))
        self.assertEqual(url, f'http://127.0.0.1:28950/#/i/{iid}')
        code, out, _ = self.hub('issue', 'list')
        self.assertIn(iid, out)
        self.assertIn('CLI task', out)
        self.assertNotIn('i_local_aaaa', out)
        self.assertIn('i_local_aaaa', self.hub('issue', 'list', '--all')[1])
        code, _, err = self.hub('issue', 'new')
        self.assertEqual(code, 1)
        self.assertIn('--title', err)
        code, _, err = self.hub('issue', 'new', '--title', 'x', '--project', 'p_nope')
        self.assertEqual(code, 1)
        self.assertIn('No such requirement', err)

    def test_move(self):
        iid = self.hub('issue', 'new', '--title', 'Takes chats')[1].split()[0]
        code, out, err = self.hub('move', '--session', 'local_aaaa', '--to', 'issue:' + iid)
        self.assertEqual(code, 0, err)
        st = self.store()
        self.assertEqual(st.memberships()['desktop:local_aaaa']['target'], 'issue:' + iid)
        self.hub('move', '--session', 'desktop:local_aaaa', '--to', 'release')
        self.assertEqual(st.memberships(), {})
        st.close()
        self.assertEqual(self.hub('move', '--session', 'desktop:local_nope', '--to', 'inbox')[0], 1)
        self.assertEqual(self.hub('move', '--session', 'desktop:local_aaaa', '--to', 'somewhere')[0], 1)

    def test_doc_add_link_list(self):
        f = os.path.join(self.tmp.name, 'plan.md')
        with open(f, 'w', encoding='utf-8') as fh:
            fh.write('# Plan\n\n- first step')
        iid = self.hub('issue', 'new', '--title', 'Has docs')[1].split()[0]
        code, out, err = self.hub('doc', 'add', '--title', 'Plan', '--kind', 'spec', '--file', f, '--issue', iid)
        self.assertEqual(code, 0, err)
        did, url = out.split()[:2]
        self.assertEqual(url, f'http://127.0.0.1:28951/d/{did}/')
        self.assertIn('issue:' + iid, out)
        self.assertTrue(os.path.isfile(os.path.join(self.data, 'docs', did, 'index.html')))
        # stdin, linked to the conversation running the command: its own Claude Code session (the Desktop host id is
        # inherited by child sessions, so it only counts when there is no own id; the board maps the id back)
        code, out, err = self.hub('doc', 'add', '--title', 'Draft', '--kind', 'design', '--stdin', stdin='<p>draft</p>',
                                  env={'CLAUDE_CODE_HOST_SESSION_ID': 'local_aaaa', 'CLAUDE_CODE_SESSION_ID': 'u-1'})
        self.assertEqual(code, 0, err)
        did2 = out.split()[0]
        self.assertIn('session:u-1', out)
        code, out, _ = self.hub('doc', 'add', '--title', 'Desktop', '--kind', 'note', '--stdin', stdin='x',
                                env={'CLAUDE_CODE_HOST_SESSION_ID': 'local_bbbb'})
        self.assertIn('session:desktop:local_bbbb', out)
        code, out, _ = self.hub('doc', 'add', '--title', 'CLI session', '--kind', 'note', '--stdin', stdin='x',
                                env={'CLAUDE_CODE_SESSION_ID': '9735b652-cli'})
        self.assertIn('session:9735b652-cli', out)
        code, out, _ = self.hub('doc', 'add', '--title', 'No owner', '--kind', 'note', '--stdin', stdin='x')
        self.assertIn('Not attached to a task', out)
        code, out, _ = self.hub('doc', 'add', '--title', 'Assigned', '--kind', 'note', '--stdin',
                                '--session-id', 'local_bbbb', stdin='x')
        self.assertIn('session:desktop:local_bbbb', out)
        # link / unlink / list
        code, out, err = self.hub('doc', 'link', '--id', did2, '--issue', iid)
        self.assertEqual(code, 0, err)
        st = self.store()
        self.assertEqual({d['id'] for d in st.docs_for('issue:' + iid)}, {did, did2})
        self.hub('doc', 'link', '--id', did2, '--issue', iid, '--unlink')
        self.assertEqual([d['id'] for d in st.docs_for('issue:' + iid)], [did])
        st.close()
        code, out, _ = self.hub('doc', 'list')
        self.assertIn(did, out)
        self.assertIn('Plan', out)
        self.assertIn(f'http://127.0.0.1:28951/d/{did}/', out)
        # refusals
        self.assertEqual(self.hub('doc', 'add', '--title', 't', '--kind', 'note')[0], 1)
        code, _, err = self.hub('doc', 'add', '--title', 't', '--kind', 'note', '--file', '/etc/passwd')
        self.assertEqual(code, 1)
        self.assertIn('files are supported', err)
        self.assertEqual(self.hub('doc', 'link', '--id', 'd_nope', '--issue', iid)[0], 1)

    def test_dispatch_verbs_reach_track_e(self):
        code, out, err = self.hub('runs')
        self.assertEqual(code, 0, err)
        code, _, err = self.hub('stop', 'r_nope')
        self.assertNotEqual(code, 0)
        self.assertNotIn('invalid choice', err)

    def test_old_verbs_still_work(self):
        code, out, _ = self.hub('version')
        self.assertEqual(code, 0)
        self.assertIn('agent-hub', out)


if __name__ == '__main__':
    unittest.main()
