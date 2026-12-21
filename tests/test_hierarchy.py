"""Design H1 (docs/design-h1.md): requirement IDs, task categories (derivation order, the user's choice wins),
agent-set priority / tags, requirement extras, the hook note and the Stop nudge asking for what is missing."""
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402

from agent_hub import (
    board,  # noqa: E402
    inbox_ai,  # noqa: E402
)
from agent_hub import categories as K  # noqa: E402
from agent_hub import collab as CL  # noqa: E402
from agent_hub import hierarchy as H  # noqa: E402
from agent_hub import issue_meta as M  # noqa: E402
from agent_hub.server import routes_collab as RC  # noqa: E402
from agent_hub.store import Missing, Store  # noqa: E402

CLI_BG = '77777777-7777-4777-8777-777777777777'


class Derivation(unittest.TestCase):
    def test_order_user_agent_ai_title_repo_default(self):
        i = {'title': '[FE] board card', 'repo': 'acme-backend'}
        self.assertEqual(K.derive(i, 'qa', 'user', 'bug'), ('qa', 'user'))
        self.assertEqual(K.derive(i, 'docs', 'agent', 'bug'), ('docs', 'agent'))
        self.assertEqual(K.derive(i, None, None, 'bug'), ('bug', 'ai'))
        self.assertEqual(K.derive(i), ('frontend', 'title'))
        self.assertEqual(K.derive({'title': 'plain', 'repo': 'acme-backend'}), ('backend', 'repo'))
        self.assertEqual(K.derive({'title': 'plain', 'repo': 'acme-h5'}), ('frontend', 'repo'))
        self.assertEqual(K.derive({'title': 'plain', 'repo': 'agent-hub'}), ('misc', 'default'))
        self.assertEqual(K.derive({'title': 'plain', 'repo': ''}, 'bogus', 'agent'), ('misc', 'default'))

    def test_title_prefixes(self):
        cases = {'[FE] x': 'frontend', '[backend] x': 'backend', '[PM] x': 'pm', '[DESIGN] x': 'design',
                 '[ML] x': 'data', '[QA] x': 'qa', '[test] x': 'qa', '[deploy] x': 'ops', '[docs] x': 'docs',
                 '[spike] x': 'research', '[BUG] x': 'bug', '[refactor] x': 'refactor', '[security] x': 'security',
                 '[chore] x': 'misc', 'no prefix': None, '[unknown] x': None}
        for t, want in cases.items():
            self.assertEqual(K.from_title(t), want, t)
        # Chinese prefixes and full-width brackets: tests/test_i18n.py ChineseWords

    def test_parse_accepts_names_and_labels(self):
        self.assertEqual(K.parse('Frontend'), 'frontend')
        self.assertEqual(K.parse('PM'), 'pm')
        self.assertEqual(K.parse(' QA '), 'qa')
        with self.assertRaises(ValueError):
            K.parse('whatever')


class Board(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        board.set_pr_fetcher(lambda u: None)
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))

    def tearDown(self):
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.st.close()
        self.tmp.cleanup()

    def build(self):
        return board.build(self.cfg, store=self.st, block_prs=True)

    def issue(self, b, iid):
        return next(i for i in b['issues'] if i['id'] == iid)

    def of(self, b, native):
        return next(i for i in b['issues'] if any(w['native_id'] == native for w in i['workspaces']))

    def test_requirement_ids_are_stable_and_resolve(self):
        b = self.build()
        ids = {p['id']: p['rid'] for p in b['projects'] if p.get('rid')}
        self.assertTrue(ids)
        for p in b['projects']:
            self.assertRegex(p['rid'], rf"^{p['space']}-R\d+$")
        pid = self.st.create_project('New requirement A')
        CL.claim(self.st, CLI_BG, requirement=pid)
        b = self.build()
        again = {p['id']: p['rid'] for p in b['projects'] if p['id'] in ids}
        self.assertEqual(again, ids)                                  # nobody renumbered
        new = next(p for p in b['projects'] if p['id'] == pid)
        nums = sorted(int(r.rsplit('R', 1)[1]) for r in again.values() if r.startswith(new['space']))
        self.assertGreater(int(new['rid'].rsplit('R', 1)[1]), max(nums or [0]))
        self.assertEqual(H.resolve_rid(self.st, new['rid']), pid)
        self.assertEqual(H.resolve_rid(self.st, new['rid'].lower()), pid)
        self.assertEqual(CL.resolve_project(self.st, new['rid']), pid)
        self.assertIsNone(H.resolve_rid(self.st, 'NOPE-R9'))

    def test_category_on_the_board_and_the_users_choice_wins(self):
        b = self.build()
        i = self.of(b, CLI_BG)
        self.assertEqual((i['category'], i['category_source']), ('misc', 'default'))
        self.st.kv_set(inbox_ai.KEY, {'state': 'done', 'items': {i['id']: {'action': 'keep', 'category': 'research'}}})
        self.assertEqual(self.issue(self.build(), i['id'])['category_source'], 'ai')
        r = CL.set_meta(self.st, CLI_BG, category='qa', priority='high', tags=['board', 'frontend'])
        self.assertEqual((r['set'], r['kept']), (['category', 'priority', 'tags'], []))
        x = self.issue(self.build(), i['id'])
        self.assertEqual((x['category'], x['category_source'], x['priority'], x['priority_source']),
                         ('qa', 'agent', 'high', 'agent'))
        self.assertEqual(x['tags_source'], 'agent')
        M.set_category(self.st, i['id'], 'design', by='user')
        M.set_priority(self.st, i['id'], 'low', by='user')
        r = CL.set_meta(self.st, CLI_BG, category='backend', priority='urgent', tags=['other'])
        self.assertEqual((r['set'], r['kept']), (['tags'], ['category', 'priority']))
        self.assertIn('Kept because the user set them', r['note'])
        x = self.issue(self.build(), i['id'])
        self.assertEqual((x['category'], x['category_source'], x['priority'], x['priority_source']),
                         ('design', 'user', 'low', 'user'))
        M.set_issue_tags(self.st, i['id'], [], by='user')
        M.add_issue_tag(self.st, i['id'], 'manual', by='user')
        self.assertEqual(CL.set_meta(self.st, CLI_BG, tags=['x'])['kept'], ['tags'])
        M.set_category(self.st, i['id'], None)                         # cleared: back to derived
        self.assertEqual(self.issue(self.build(), i['id'])['category_source'], 'ai')

    def test_set_meta_reuses_tags_case_insensitively_and_validates(self):
        self.build()
        M.create_tag(self.st, 'Kanban')
        r = CL.set_meta(self.st, CLI_BG, tags='kanban, new tag')
        self.assertEqual(r['tags'], ['Kanban', 'new tag'])
        self.assertEqual(len([t for t in M.list_tags(self.st) if t['name'].lower() == 'kanban']), 1)
        with self.assertRaises(ValueError):
            CL.set_meta(self.st, CLI_BG, category='nope')
        with self.assertRaises(ValueError):
            CL.set_meta(self.st, CLI_BG, priority='p0')
        with self.assertRaises(ValueError):
            CL.set_meta(self.st, CLI_BG)
        with self.assertRaises(Missing):
            CL.set_meta(self.st, 'no-such-session', category='qa')

    def test_requirement_extras_status_and_theme_manual(self):
        b = self.build()
        p = b['projects'][0]
        self.assertIn(p['status'], H.STATUSES)
        H.set_project_meta(self.st, p['id'], theme='frontend', body='description', status='done', priority='high',
                           eta={'frontend': '2026-12-24', 'qa': ''})
        q = next(x for x in self.build()['projects'] if x['id'] == p['id'])
        self.assertEqual((q['theme'], q['theme_manual'], q['body'], q['status'], q['status_manual'], q['priority']),
                         ('frontend', True, 'description', 'done', 'done', 'high'))
        self.assertEqual(q['eta'], {'frontend': '2026-12-24'})
        CL.claim(self.st, CLI_BG, requirement=p['id'], theme='backend')       # an agent's theme does not replace the user's
        self.assertEqual(next(x for x in self.build()['projects'] if x['id'] == p['id'])['theme'], 'frontend')
        for bad in ({'status': 'x'}, {'priority': 'p0'}, {'eta': {'pm': '2026-13-40'}}, {'eta': {'zz': '2026-01-01'}}, {}):
            with self.assertRaises(ValueError):
                H.set_project_meta(self.st, p['id'], **bad)
        with self.assertRaises(Missing):
            H.set_project_meta(self.st, 'p_nope', body='x')

    def test_derived_status(self):
        self.assertEqual(H.derived_status([]), 'todo')
        self.assertEqual(H.derived_status([{'column': 'todo'}]), 'todo')
        self.assertEqual(H.derived_status([{'column': 'done'}, {'column': 'running'}]), 'running')
        self.assertEqual(H.derived_status([{'column': 'done'}, {'column': 'todo', 'archived': True}]), 'done')

    def test_wip_limits_only_valid_columns(self):
        self.cfg['ui'] = {'wip': {'running': 3, 'review': 0, 'bogus': 2, 'done': True}}
        self.assertEqual(self.build()['wip'], {'running': 3})


class AgentAsks(unittest.TestCase):
    """The hook note asks for missing category / priority / tags; the Stop nudge asks once for everything missing."""

    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        board.set_pr_fetcher(lambda u: None)
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.b = board.build(self.cfg, store=self.st, block_prs=True)
        self.i = next(i for i in self.b['issues'] if any(w['native_id'] == CLI_BG for w in i['workspaces']))
        self.entry = {'issue_id': self.i['id']}
        RC._board_with = lambda st, sid: (board.build(self.cfg, store=self.st, block_prs=True), self.entry)

    def tearDown(self):
        from importlib import reload
        reload(RC)
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.st.close()
        self.tmp.cleanup()

    def beat(self, event='UserPromptSubmit'):
        return CL.record_beat(self.st, {'session': CLI_BG, 'agent': 'claude', 'event': event, 'ts': time.time()})

    def test_missing_list(self):
        self.assertEqual(H.missing(self.st, self.i['id'], None), ['requirement', 'category', 'priority', 'tags'])
        CL.set_meta(self.st, CLI_BG, category='qa', priority='low', tags=['a'])
        self.assertEqual(H.missing(self.st, self.i['id'], 'p_x'), [])
        M.set_category(self.st, self.i['id'], None)
        self.assertEqual(H.missing(self.st, self.i['id'], 'p_x'), ['category'])

    def test_hook_note_asks_for_meta_and_only_again_when_something_new(self):
        ctx = RC.hook_context(self.st, self.beat())
        self.assertIn('link_requirement', ctx)
        self.assertIn('set_meta', ctx)
        self.assertIn('category, priority, tags', ctx)
        self.assertLessEqual(len(ctx.splitlines()), 6)
        self.assertEqual(RC.hook_context(self.st, self.beat()), '')       # said once
        CL.set_meta(self.st, CLI_BG, category='qa')
        self.assertEqual(RC.hook_context(self.st, self.beat()), '')       # less missing: nothing new to say
        pid = self.st.create_project('H1 requirement')
        CL.claim(self.st, CLI_BG, requirement=pid)
        ctx = RC.hook_context(self.st, self.beat())
        self.assertIn('H1 requirement', ctx)
        self.assertIn('priority, tags', ctx)
        self.assertNotIn('category', ctx.split('Still missing')[1].split(':')[0])
        CL.set_meta(self.st, CLI_BG, priority='high', tags=['board'])
        self.assertEqual(RC.hook_context(self.st, self.beat()), '')

    def test_stop_nudge_once_with_everything_missing(self):
        row = self.beat('Stop')
        msg = RC.stop_nudge(self.st, row)
        for word in ('requirement, category, priority, tags', 'link_requirement', 'set_meta', 'your last message is still your answer to the user'):
            self.assertIn(word, msg)
        self.assertEqual(RC.stop_nudge(self.st, self.beat('Stop')), '')    # once per session
        self.assertIn('#stop', CL.beats(self.st)[CL.norm_session(CLI_BG)]['told'])

    def test_stop_nudge_names_only_what_is_missing_and_nothing_when_complete(self):
        pid = self.st.create_project('Filed')
        CL.claim(self.st, CLI_BG, requirement=pid)
        CL.set_meta(self.st, CLI_BG, category='qa', tags=['x'])
        msg = RC.stop_nudge(self.st, self.beat('Stop'))
        self.assertIn('still lacks: priority', msg)
        self.assertNotIn('link_requirement', msg)
        self.st.db.execute('UPDATE hook_beat SET told=NULL')
        CL.set_meta(self.st, CLI_BG, priority='medium')
        self.assertEqual(RC.stop_nudge(self.st, self.beat('Stop')), '')


class UntitledTasks(unittest.TestCase):
    """A task created without a title shows Untitled until the agent that takes it names it; a typed title wins."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))

    def tearDown(self):
        self.st.close()
        self.tmp.cleanup()

    def title(self, iid):
        r = self.st.db.execute('SELECT title, title_manual, title_by FROM issue WHERE id=?', (iid,)).fetchone()
        return dict(r)

    def test_empty_title_is_allowed_and_missing_asks_for_it_first(self):
        iid = self.st.create_issue('')
        self.assertEqual(self.title(iid), {'title': '', 'title_manual': None, 'title_by': None})
        self.assertEqual(H.missing(self.st, iid, None)[:2], ['title', 'requirement'])
        self.assertIn('title', RC.meta_ask(self.st, 's1', ['title'], 'hub'))
        self.assertIn('--title', RC.meta_ask(self.st, 's1', ['title'], 'hub'))

    def test_agent_names_an_untitled_task_and_may_rename_its_own(self):
        iid = self.st.create_issue('')
        out = H.agent_meta(self.st, iid, title='  board  card fix ')
        self.assertEqual((out['set'], out['title']), (['title'], 'board card fix'))
        self.assertEqual(self.title(iid), {'title': 'board card fix', 'title_manual': 'board card fix', 'title_by': 'agent'})
        self.assertNotIn('title', H.missing(self.st, iid, None))
        self.assertEqual(H.agent_meta(self.st, iid, title='renamed')['set'], ['title'])
        self.assertEqual(self.st.issue_seeds()[iid]['title'], 'renamed')

    def test_a_typed_title_is_never_replaced(self):
        iid = self.st.create_issue('title the user wrote')
        out = H.agent_meta(self.st, iid, title='title by the agent')
        self.assertEqual((out['set'], out['kept'], out['title']), ([], ['title'], 'title the user wrote'))
        iid2 = self.st.create_issue('')
        H.agent_meta(self.st, iid2, title='named by the agent')
        self.st.update_issue(iid2, title='changed by the user')                 # the user edits it: now theirs
        self.assertEqual(H.agent_meta(self.st, iid2, title='changed again')['kept'], ['title'])
        self.assertEqual(self.title(iid2)['title_by'], 'user')

    def test_bad_titles_are_refused(self):
        iid = self.st.create_issue('')
        for bad in ('   ', 'x' * 81, 5):
            with self.assertRaises(ValueError):
                H.agent_meta(self.st, iid, title=bad)

    def test_claiming_an_untitled_task_says_to_name_it(self):
        iid = self.st.create_issue('')
        c = CL.claim(self.st, 'sess-untitled-1', issue=iid)
        self.assertIn('has no title yet', c['note'])
        self.assertIn('set_meta', c['note'])
        CL.set_meta(self.st, 'sess-untitled-1', title='named after claiming')
        self.assertEqual(self.title(iid)['title'], 'named after claiming')
        self.assertNotIn('note', CL.claim(self.st, 'sess-untitled-1', issue=iid))


class RequirementNames(unittest.TestCase):
    """A requirement the board grouped without a name is named by the agent working in it; a hand-set name wins."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.st.save_snapshot([{'id': 'p_spawn', 'title': '', 'source': 'auto:spawn', 'evidence': 'spawn tree'},
                               {'id': 'p_ACME-7', 'key': 'ACME-7', 'title': 'ACME-7', 'source': 'auto:ticket'}],
                              [{'id': 'i_a', 'title': 'frontend part', 'project_id': 'p_spawn'},
                               {'id': 'i_t', 'title': 'ACME-7 fix login', 'project_id': 'p_ACME-7'}], [])

    def tearDown(self):
        self.st.close()
        self.tmp.cleanup()

    def name(self, pid):
        return dict(self.st.db.execute('SELECT title, title_manual, title_by FROM project WHERE id=?', (pid,)).fetchone())

    def test_unnamed_requirement_is_asked_for_and_named_by_the_agent(self):
        self.assertIn('requirement_title', H.missing(self.st, 'i_a', 'p_spawn'))
        self.assertNotIn('requirement_title', H.missing(self.st, 'i_t', 'p_ACME-7'))   # a ticket keeps its name
        ask = RC.meta_ask(self.st, 's1', ['requirement_title'], 'hub')
        self.assertIn('requirement_title', ask)
        self.assertIn('--requirement-title', ask)
        out = CL.set_meta(self.st, 'sess-r1', task='i_a', requirement_title='  board local workbench ')
        self.assertEqual((out['set'], out['requirement_title']), (['requirement_title'], 'board local workbench'))
        self.assertEqual(self.name('p_spawn')['title_by'], 'agent')
        self.assertNotIn('requirement_title', H.missing(self.st, 'i_a', 'p_spawn'))
        # the next build does not take the name away
        self.st.save_snapshot([{'id': 'p_spawn', 'title': '', 'source': 'auto:spawn'}], [], [])
        self.assertEqual(self.name('p_spawn')['title_manual'], 'board local workbench')

    def test_a_name_the_user_set_is_never_replaced(self):
        self.st.set_project('p_spawn', title='my name for it')
        out = CL.set_meta(self.st, 'sess-r1', task='i_a', requirement_title='name by the agent')
        self.assertEqual((out['set'], out['kept']), ([], ['requirement_title']))
        self.assertEqual(self.name('p_spawn')['title_manual'], 'my name for it')

    def test_claim_asks_to_name_the_requirement(self):
        c = CL.claim(self.st, 'sess-r2', issue='i_a')
        self.assertIn('has no name yet', c['note'])
        self.assertEqual(c['requirement'], '')                                  # no claim of a requirement yet
        with self.assertRaises(ValueError):
            CL.set_meta(self.st, 'sess-r2', task='i_a', requirement_title='   ')

    def test_existing_auto_requirement_keeps_its_old_title_until_named(self):
        self.st.save_snapshot([{'id': 'p_old', 'title': 'Please take over the chat of X…', 'source': 'auto:spawn'}], [], [])
        self.st.save_snapshot([{'id': 'p_old', 'title': '', 'source': 'auto:spawn'}], [], [])   # a newer build
        self.assertEqual(self.name('p_old')['title'], 'Please take over the chat of X…')
        self.assertFalse(H.requirement_untitled(self.st, 'p_old'))


class InboxAiCategories(unittest.TestCase):
    def test_categorize_only_items_keep_their_category_and_no_action(self):
        b = {'now': 1, 'projects': [{'id': 'p_1', 'title': 'x'}],
             'issues': [{'id': 'i_a', 'title': 'a', 'project_id': None, 'workspaces': []},
                        {'id': 'i_b', 'title': 'b', 'project_id': 'p_1', 'workspaces': []},
                        {'id': 'i_c', 'title': 'c', 'project_id': 'p_1', 'workspaces': [], 'category_source': 'user'}]}
        items, projects = inbox_ai.inputs(b)
        self.assertEqual([(x['issue_id'], bool(x.get('categorize_only'))) for x in items], [('i_a', False), ('i_b', True)])
        got = inbox_ai.clean({'items': [{'issue_id': 'i_a', 'action': 'archive', 'reason': 'r', 'category': 'qa'},
                                         {'issue_id': 'i_b', 'action': 'archive', 'reason': 'r', 'category': 'docs'},
                                         {'issue_id': 'i_b', 'action': 'keep', 'reason': 'dup'}]}, items, projects)
        self.assertEqual(got['i_a'], {'action': 'archive', 'reason': 'r', 'category': 'qa'})
        self.assertEqual(got['i_b'], {'action': 'keep', 'reason': 'r', 'category': 'docs'})


if __name__ == '__main__':
    unittest.main()
