"""POST /api/v2/workspaces/<wid>/review/send: unsent comments become one Chinese message, sent with
dispatch.message for a hub run, returned as text for any other session; sent comments are marked."""
import os

from .test_git_ops import write
from .test_git_routes import RouteCase


class Send(RouteCase):
    def add(self, wid, **kw):
        body = {'path': 'a.txt', 'line': 2, 'side': 'new', 'text': 'change this'}
        body.update(kw)
        st, j = self.req('POST', f'/api/v2/workspaces/{wid}/comments', body)
        self.assertEqual(st, 200, j)
        return j['comment']

    def setUp(self):
        super().setUp()
        write(os.path.join(self.r.work, 'a.txt'), 'one\nTWO\nthree\n')

    def test_hub_run_gets_message(self):
        self.add('w_run1')
        self.add('w_run1', line=3, text='look at this line too')
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/review/send', {'extra': 'run the tests when done'})
        self.assertEqual(st, 200, j)
        self.assertEqual((j['via'], j['sent']), ('run', 2))
        run_id, text = self.stub.calls[-1]
        self.assertEqual(run_id, 'r_1')
        self.assertTrue(text.startswith('Code review comments'))
        self.assertIn('a.txt:2', text)
        self.assertIn('> TWO', text)
        self.assertIn('look at this line too', text)
        self.assertIn('run the tests when done', text)
        comments = self.req('GET', '/api/v2/workspaces/w_run1/comments')[1]['comments']
        self.assertTrue(all(c['sent'] for c in comments))
        # nothing new to send
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_run1/review/send', {})[0], 400)
        # only the new comment goes out next time
        self.add('w_run1', text='a new one')
        self.req('POST', '/api/v2/workspaces/w_run1/review/send', {})
        self.assertNotIn('look at this line too', self.stub.calls[-1][1])
        self.assertIn('a new one', self.stub.calls[-1][1])

    def test_other_session_gets_text(self):
        self.add('w_cli1')
        st, j = self.req('POST', '/api/v2/workspaces/w_cli1/review/send', {})
        self.assertEqual((st, j['via']), (200, 'copy'), j)
        self.assertIn('a.txt:2', j['text'])
        self.assertEqual(self.stub.calls, [])

    def test_busy_run_keeps_comments_unsent(self):
        self.add('w_busy')
        st, j = self.req('POST', '/api/v2/workspaces/w_busy/review/send', {})
        self.assertEqual(st, 409)
        self.assertIn('Still running', j['error'])
        self.assertFalse(self.req('GET', '/api/v2/workspaces/w_busy/comments')[1]['comments'][0]['sent'])

    def test_double_click_sends_once(self):
        self.add('w_run1')
        self.stub.delay = 0.6
        res = self.parallel(2, 'POST', '/api/v2/workspaces/w_run1/review/send', {})
        self.assertEqual(sorted(st for st, _ in res), [200, 409], res)
        self.assertEqual(len(self.stub.calls), 1)
