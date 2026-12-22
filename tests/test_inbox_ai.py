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
        self.assertEqual((ok, msg), (False, 'AI sorting in progress; please wait'))
        self.store.kv_set(inbox_ai.KEY, {})
        self.assertTrue(inbox_ai.start(self.store, board(), {}, '/bin/claude', run=fake)[0])
        s = self.wait()
        self.assertEqual((s['state'], s['error']), ('failed', 'spend cap reached'))
        self.assertEqual(inbox_ai.start(self.store, board(), {}, None, run=fake), (False, "claude not found; can't sort"))


def named_board():
    b = board()
    b['projects'][0]['title'] = 'please take over the checkout chat and tidy the EUR prices first'
    b['issues'] += [
        {'id': 'i_e', 'title': 'EUR totals round wrong', 'repo': 'h5', 'project_id': 'p_1', 'last_at': NOW - 10,
         'last_step': 'Rounding  fixed,\n tests pass', 'workspaces': [{'report': 'unused', 'body': 'SECRET'}]},
        {'id': 'i_f', 'title': 'Old EUR spike', 'repo': 'h5', 'project_id': 'p_1', 'archived': True, 'last_at': NOW,
         'last_step': '', 'workspaces': [{'report': 'Spike thrown away'}]},
    ]
    return b


class Name(unittest.TestCase):
    """Rename with AI: one capped call proposes a name; nothing is saved."""

    def reply(self, out=None, code=0, **kw):
        seen = {}

        def fake(argv, input, **k):
            seen.update(argv=argv, prompt=input, kw=k)
            d = {'total_cost_usd': 0.02, **({'structured_output': out} if out is not None else {}), **kw}
            return SimpleNamespace(returncode=code, stdout=json.dumps(d), stderr='boom')
        return fake, seen

    def test_inputs_are_task_titles_and_summaries_newest_live_first(self):
        current, tasks = inbox_ai.name_inputs(named_board(), 'p_1')
        self.assertTrue(current.startswith('please take over'))
        self.assertEqual([t['title'] for t in tasks], ['placed', 'EUR totals round wrong', 'Old EUR spike'])
        self.assertEqual(tasks[1]['summary'], 'Rounding fixed, tests pass')
        self.assertEqual(tasks[2]['summary'], 'Spike thrown away')
        self.assertNotIn('SECRET', json.dumps(tasks))

    def test_a_proposal_comes_back_clean_and_capped(self):
        fake, seen = self.reply({'name': ' "EUR price\n fixes." '})
        got = inbox_ai.suggest_name(named_board(), 'p_1', {}, '/bin/claude', run=fake)
        self.assertEqual(got, {'name': 'EUR price fixes', 'cost': 0.02})
        argv = seen['argv']
        self.assertEqual(argv[argv.index('--max-budget-usd') + 1], f'{inbox_ai.BUDGET_USD:.2f}')   # the same cap
        self.assertEqual(argv[argv.index('--tools') + 1], '')
        self.assertEqual(json.loads(argv[argv.index('--json-schema') + 1]), inbox_ai.NAME_SCHEMA)
        self.assertEqual(seen['kw']['timeout'], inbox_ai.NAME_TIMEOUT_S)
        self.assertIn('EUR totals round wrong', seen['prompt'])
        self.assertIn('Current name: please take over', seen['prompt'])
        long = inbox_ai.suggest_name(named_board(), 'p_1', {}, '/bin/claude', run=self.reply({'name': 'x' * 90})[0])
        self.assertEqual(len(long['name']), inbox_ai.MAX_NAME)

    def test_refusals_say_why_and_never_call_the_model(self):
        calls = []

        def fake(*a, **k):
            calls.append(a)
            raise AssertionError('must not run')
        for pid, binary, status, msg in (('p_nope', '/bin/claude', 404, 'No such requirement: p_nope'),
                                         ('p_old', '/bin/claude', 409, 'No tasks to name it from'),
                                         ('p_1', None, 503, "claude not found; can't rename")):
            with self.assertRaises(inbox_ai.NameFailed) as e:
                inbox_ai.suggest_name(named_board(), pid, {}, binary, run=fake)
            self.assertEqual((e.exception.status, str(e.exception)), (status, msg))
        self.assertEqual(calls, [])

    def test_no_usable_answer_is_an_error_not_a_name(self):
        for fake, status, msg in ((self.reply({'name': '  '})[0], 502, 'boom'),
                                  (self.reply(None, code=1, is_error=True, result='spend cap reached')[0], 502,
                                   'spend cap reached')):
            with self.assertRaises(inbox_ai.NameFailed) as e:
                inbox_ai.suggest_name(named_board(), 'p_1', {}, '/bin/claude', run=fake)
            self.assertEqual((e.exception.status, str(e.exception)), (status, msg))

        def slow(argv, input, **k):
            raise inbox_ai.subprocess.TimeoutExpired(argv, k['timeout'])
        with self.assertRaises(inbox_ai.NameFailed) as e:
            inbox_ai.suggest_name(named_board(), 'p_1', {}, '/bin/claude', run=slow)
        self.assertEqual(e.exception.status, 504)

    def test_one_request_at_a_time(self):
        def nested(argv, input, **k):
            with self.assertRaises(inbox_ai.NameFailed) as e:
                inbox_ai.suggest_name(named_board(), 'p_1', {}, '/bin/claude', run=nested)
            self.assertEqual(e.exception.status, 409)
            return SimpleNamespace(returncode=0, stdout=json.dumps({'structured_output': {'name': 'EUR prices'}}),
                                   stderr='')
        self.assertEqual(inbox_ai.suggest_name(named_board(), 'p_1', {}, '/bin/claude', run=nested)['name'], 'EUR prices')
        # the lock is released afterwards
        self.assertEqual(inbox_ai.suggest_name(named_board(), 'p_1', {}, '/bin/claude', run=nested)['name'], 'EUR prices')


if __name__ == '__main__':
    unittest.main()
