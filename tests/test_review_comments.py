"""Review comments: agent_hub.review (SQLite table review_comment through Store.db) and the comments routes."""
import os
import tempfile
import unittest

from agent_hub import review as RV
from agent_hub.store import Missing, Store

from .test_git_ops import write
from .test_git_routes import RouteCase


class Module(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))

    def tearDown(self):
        self.st.close()
        self.tmp.cleanup()

    def test_crud_per_workspace(self):
        c = RV.add(self.st, 'w_a', 'src/x.py', 12, 'new', 'check for null here', quote='    return user.name')
        self.assertTrue(c['id'].startswith('rc_'))
        self.assertEqual((c['path'], c['line'], c['side'], c['text'], c['sent']), ('src/x.py', 12, 'new', 'check for null here', False))
        RV.add(self.st, 'w_b', 'y.py', 1, 'old', 'do not delete')
        self.assertEqual([x['id'] for x in RV.list_comments(self.st, 'w_a')], [c['id']])
        RV.mark_sent(self.st, [c['id']])
        self.assertTrue(RV.list_comments(self.st, 'w_a')[0]['sent'])
        RV.delete(self.st, 'w_a', c['id'])
        self.assertEqual(RV.list_comments(self.st, 'w_a'), [])
        with self.assertRaises(Missing):
            RV.delete(self.st, 'w_a', c['id'])
        with self.assertRaises(Missing):                      # another workspace's comment
            RV.delete(self.st, 'w_a', RV.list_comments(self.st, 'w_b')[0]['id'])

    def test_validate(self):
        self.assertEqual(RV.validate({'path': 'a.py', 'line': 3, 'side': 'old', 'text': ' rename '}), ('a.py', 3, 'old', 'rename'))
        self.assertEqual(RV.validate({'path': 'a.py', 'line': 3, 'text': 'x'})[2], 'new')
        for bad in ({}, {'path': 'a', 'line': 0, 'text': 'x'}, {'path': 'a', 'line': True, 'text': 'x'},
                    {'path': 'a', 'line': 1, 'text': ''}, {'path': 'a', 'line': 1, 'side': 'left', 'text': 'x'},
                    {'path': 'a', 'line': 1, 'text': 'x' * (RV.MAX_TEXT + 1)}, {'path': 5, 'line': 1, 'text': 'x'}):
            with self.assertRaises(ValueError):
                RV.validate(bad)

    def test_compose(self):
        a = {'path': 'src/x.py', 'line': 12, 'side': 'new', 'quote': '    return user.name', 'text': 'check for null here'}
        b = {'path': 'y.py', 'line': 3, 'side': 'old', 'quote': '', 'text': 'why delete this'}
        t = RV.compose([a, b], extra='run the tests when done')
        self.assertTrue(t.startswith('Code review comments'))
        self.assertIn('src/x.py:12', t)
        self.assertIn('> return user.name', t)
        self.assertIn('check for null here', t)
        self.assertIn('y.py:3 (old version)', t)
        self.assertIn('run the tests when done', t)


class Routes(RouteCase):
    def test_add_list_delete_with_quote(self):
        write(os.path.join(self.r.work, 'a.txt'), 'one\nTWO\nthree\n')
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/comments',
                         {'path': 'a.txt', 'line': 2, 'side': 'new', 'text': 'wrong case'})
        self.assertEqual(st, 200, j)
        cid = j['comment']['id']
        self.assertEqual(j['comment']['quote'], 'TWO')
        st, j = self.req('POST', '/api/v2/workspaces/w_run1/comments',
                         {'path': 'a.txt', 'line': 2, 'side': 'old', 'text': 'it was lower case'})
        self.assertEqual(j['comment']['quote'], 'two')
        st, j = self.req('GET', '/api/v2/workspaces/w_run1/comments')
        self.assertEqual((st, len(j['comments'])), (200, 2))
        self.assertEqual(self.req('GET', '/api/v2/workspaces/w_cli1/comments')[1]['comments'], [])
        st, j = self.req('DELETE', f'/api/v2/workspaces/w_run1/comments/{cid}')
        self.assertEqual((st, j['ok']), (200, True))
        self.assertEqual(self.req('DELETE', f'/api/v2/workspaces/w_run1/comments/{cid}')[0], 404)
        self.assertEqual(len(self.req('GET', '/api/v2/workspaces/w_run1/comments')[1]['comments']), 1)

    def test_bad_comment_is_400(self):
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_run1/comments', {'path': 'a.txt', 'line': 1})[0], 400)
        self.assertEqual(self.req('POST', '/api/v2/workspaces/w_run1/comments',
                                  {'path': '../x', 'line': 1, 'text': 'x'})[0], 400)


if __name__ == '__main__':
    unittest.main()
