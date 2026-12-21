"""AI suggestions for Unsorted: inputs carry only board fields, answers are checked, nothing is applied."""
import json
import os
import tempfile
import time
import unittest
from types import SimpleNamespace

from agent_hub import inbox_ai
from agent_hub.store import Store

NOW = 1_800_000_000.0


def board():
    return {
        'now': NOW,
        'projects': [{'id': 'p_1', 'key': 'SHOP-033', 'title': 'EUR prices', 'repos': ['h5']},
                     {'id': 'p_old', 'title': 'old', 'archived': True}],
        'issues': [
            {'id': 'i_a', 'title': 'fix EUR currency', 'repo': 'h5', 'project_id': None, 'last_at': NOW - 3600,
             'workspaces': [{'source': 'desktop', 'branch': 'claude/eur', 'cwd': '/Users/x/code/h5', 'body': 'SECRET'}]},
            {'id': 'i_b', 'title': 'hello', 'repo': '', 'project_id': None, 'last_at': NOW - 86400,
             'workspaces': [{'source': 'codex', 'branch': '', 'cwd': '/tmp/s'}]},
            {'id': 'i_c', 'title': 'placed', 'project_id': 'p_1', 'last_at': NOW, 'workspaces': []},
            {'id': 'i_d', 'title': 'gone', 'project_id': None, 'archived': True, 'last_at': NOW, 'workspaces': []},
        ],
    }


class Inputs(unittest.TestCase):
    def test_only_inbox_tasks_and_only_shown_fields(self):
        items, projects = inbox_ai.inputs(board())
        self.assertEqual([x['issue_id'] for x in items if not x.get('categorize_only')], ['i_a', 'i_b'])
        self.assertEqual([x['issue_id'] for x in items if x.get('categorize_only')], ['i_c'])  # no category yet
        self.assertEqual(items[0]['folders'], ['h5'])
        self.assertEqual(items[0]['branches'], ['claude/eur'])
        self.assertNotIn('SECRET', json.dumps(items))
        self.assertEqual([p['project_id'] for p in projects], ['p_1'])

    def test_clean_drops_unknown_tasks_projects_and_empty_titles(self):
        items, projects = inbox_ai.inputs(board())
        got = inbox_ai.clean({'items': [
            {'issue_id': 'i_a', 'action': 'project', 'project_id': 'p_1', 'reason': 'same branch'},
            {'issue_id': 'i_b', 'action': 'project', 'project_id': 'p_nope', 'reason': 'x'},
            {'issue_id': 'i_c', 'action': 'archive', 'reason': 'not inbox'},
            {'issue_id': 'i_b', 'action': 'new', 'new_title': '', 'reason': 'x'},
            {'issue_id': 'i_zz', 'action': 'keep', 'reason': 'x'},
        ]}, items, projects)
        self.assertEqual(got, {'i_a': {'action': 'project', 'reason': 'same branch', 'project_id': 'p_1'}})


class Run(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(os.path.join(self.tmp.name, 'hub.db'))

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def wait(self):
        for _ in range(200):
            if inbox_ai.state(self.store).get('state') != 'running':
                return inbox_ai.state(self.store)
            time.sleep(0.02)
        self.fail('still running')

    def test_a_pass_stores_suggestions_and_merge_shows_them_after_rule_ones(self):
        seen = {}

        def fake(argv, input, **kw):
            seen['argv'], seen['input'] = argv, input
            out = {'total_cost_usd': 0.12, 'is_error': False, 'structured_output': {'items': [
                {'issue_id': 'i_a', 'action': 'project', 'project_id': 'p_1', 'reason': 'same branch'},
                {'issue_id': 'i_b', 'action': 'archive', 'reason': 'One-off test'}]}}
            return SimpleNamespace(returncode=0, stdout=json.dumps(out), stderr='')

        ok, msg = inbox_ai.start(self.store, board(), {}, '/bin/claude', run=fake)
        self.assertTrue(ok, msg)
        s = self.wait()
        self.assertEqual((s['state'], s['cost']), ('done', 0.12))
        self.assertIn('--tools', seen['argv'])
        self.assertEqual(seen['argv'][seen['argv'].index('--tools') + 1], '')
        self.assertIn('--no-session-persistence', seen['argv'])
        self.assertIn('fix EUR currency', seen['input'])
        rule = [{'issue_id': 'i_a', 'project_id': 'p_1', 'evidence': 'same PR #1'}]
        sugg, summary = inbox_ai.merge(rule, self.store, board()['issues'])
        self.assertEqual([(x['issue_id'], x.get('source')) for x in sugg], [('i_a', None), ('i_b', 'ai')])
        self.assertEqual(sugg[1]['action'], 'archive')
        self.assertEqual(summary['suggested'], 1)

    def test_a_new_requirement_that_now_exists_becomes_put_into_it(self):
        self.store.kv_set(inbox_ai.KEY, {'state': 'done', 'at': NOW, 'items': {
            'i_a': {'action': 'new', 'new_title': 'V3 Catalog', 'reason': 'same dir'},
            'i_b': {'action': 'new', 'new_title': 'Something else', 'reason': 'x'}}})
        projects = [{'id': 'p_lib', 'title': 'v3 catalog'}]
        sugg, _ = inbox_ai.merge([], self.store, board()['issues'], projects)
        got = {x['issue_id']: (x['action'], x['project_id']) for x in sugg}
        self.assertEqual(got, {'i_a': ('project', 'p_lib'), 'i_b': ('new', '')})

    def test_a_failure_says_why_and_one_pass_at_a_time(self):
        def fake(argv, input, **kw):
            return SimpleNamespace(returncode=1, stdout=json.dumps({'is_error': True, 'result': 'spend cap reached'}),
                                   stderr='')
        self.store.kv_set(inbox_ai.KEY, {'state': 'running', 'at': time.time()})
        ok, msg = inbox_ai.start(self.store, board(), {}, '/bin/claude', run=fake)
        self.assertEqual((ok, msg), (False, 'The AI is sorting; wait for it to finish'))
        self.store.kv_set(inbox_ai.KEY, {})
        self.assertTrue(inbox_ai.start(self.store, board(), {}, '/bin/claude', run=fake)[0])
        s = self.wait()
        self.assertEqual((s['state'], s['error']), ('failed', 'spend cap reached'))
        self.assertEqual(inbox_ai.start(self.store, board(), {}, None, run=fake), (False, 'No claude command found; cannot sort'))


if __name__ == '__main__':
    unittest.main()
