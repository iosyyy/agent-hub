import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub.grouping import derive_column, group, skey  # noqa: E402
from agent_hub.model import PrRef, SessionRecord  # noqa: E402

PREFIXES = ['ACME', 'SHOP', 'HUB']


def rec(nid, title='t', source='desktop', parent='', root='', branch='', prs=(), last=0.0, cwd='', seen_only=()):
    return SessionRecord(source=source, native_id=nid, title=title, parent_native_id=parent, root_native_id=root or nid,
                         branch=branch, prs=[PrRef(url=u, repo='Org/r', number=int(u.rsplit('/', 1)[-1])) for u in prs],
                         last_at=last, cwd=cwd, extra={'seen_only_prs': list(seen_only)})


def issue_of(g, r):
    return g['issues'][g['placement'][skey(r)]['issue']]


class GroupingTest(unittest.TestCase):
    def test_ticket_creates_project(self):
        a = rec('local_a', 'ACME-1949 welcome')
        g = group([a], PREFIXES)
        i = issue_of(g, a)
        self.assertEqual(i['project_id'], 'p_ACME-1949')
        self.assertEqual(i['key'], 'ACME-1949')
        self.assertEqual(i['membership'], {'source': 'ticket', 'evidence': 'title contains ACME-1949', 'locked': False})
        self.assertEqual(g['projects']['p_ACME-1949']['source'], 'auto:ticket')

    def test_ticket_from_branch_and_pr_title(self):
        a = rec('local_a', 'welcome', branch='fix/acme-1949-x')
        b = rec('local_b', 'other', prs=['https://github.com/Org/r/pull/5'])
        g = group([a, b], PREFIXES, pr_titles={'https://github.com/Org/r/pull/5': 'SHOP-7: fix'})
        self.assertEqual(issue_of(g, a)['membership']['evidence'], 'branch contains ACME-1949')
        self.assertEqual(issue_of(g, b)['membership']['evidence'], 'PR title contains SHOP-7')

    def test_lone_session_is_issue_only(self):
        a = rec('local_a', 'notes on utf-8 and SHA-256')
        g = group([a], PREFIXES)
        self.assertEqual(g['projects'], {})
        i = issue_of(g, a)
        self.assertIsNone(i['project_id'])
        self.assertEqual(i['membership']['source'], 'inbox')

    def test_manual_beats_ticket(self):
        a = rec('local_a', 'ACME-1949 welcome')
        g = group([a], PREFIXES, manual={skey(a): {'target': 'project:p_mine', 'evidence': 'filed by hand'}})
        i = issue_of(g, a)
        self.assertEqual(i['project_id'], 'p_mine')
        self.assertEqual(i['membership'], {'source': 'manual', 'evidence': 'filed by hand', 'locked': True})
        self.assertNotIn('p_ACME-1949', g['projects'])

    def test_manual_join_issue_and_inbox(self):
        a = rec('local_a', 'ACME-1 a')
        b = rec('local_b', 'ACME-2 b')
        c = rec('local_c', 'ACME-3 c')
        g = group([a, b, c], PREFIXES, manual={skey(b): {'target': 'issue:i_local_a'}, skey(c): {'target': 'inbox'}})
        self.assertEqual(issue_of(g, b)['id'], 'i_local_a')
        self.assertIsNone(issue_of(g, c)['project_id'])
        self.assertTrue(issue_of(g, c)['membership']['locked'])
        self.assertEqual([s for s in g['suggestions'] if s['issue_id'] == issue_of(g, c)['id']], [])

    def test_spawn_tree_with_two_related_children_becomes_project(self):
        root = rec('local_r', 'coordinator', branch='feat/p')
        c1 = rec('local_c1', 'front', parent='local_r', root='local_r', branch='feat/p')
        c2 = rec('local_c2', 'back', parent='local_r', root='local_r', prs=['https://github.com/Org/r/pull/7'])
        root.prs = c2.prs
        g = group([root, c1, c2], PREFIXES)
        pid = issue_of(g, root)['project_id']
        self.assertEqual(g['projects'][pid]['source'], 'auto:spawn')
        # no name copied from a conversation's title: the agent working in it names it; the evidence keeps the root
        self.assertEqual(g['projects'][pid]['title'], '')
        self.assertIn('coordinator', g['projects'][pid]['evidence'])
        self.assertEqual(issue_of(g, c1)['project_id'], pid)
        self.assertEqual(issue_of(g, c2)['project_id'], pid)

    def test_unrelated_children_stay_apart_and_remember_the_root(self):
        root = rec('local_r', 'coordinator')
        c1 = rec('local_c1', 'clean up mac storage', parent='local_r', root='local_r')
        c2 = rec('local_c2', 'write a reply', parent='local_r', root='local_r')
        g = group([root, c1, c2], PREFIXES)
        self.assertEqual(g['projects'], {})
        ids = {issue_of(g, x)['id'] for x in (root, c1, c2)}
        self.assertEqual(len(ids), 3)
        self.assertIn('spawn', g['placement'][skey(c1)]['evidence'])
        self.assertEqual(issue_of(g, c1)['derived_from'], 'coordinator')

    def test_spawn_tree_with_one_related_child_is_one_issue(self):
        root = rec('local_r', 'coordinator', branch='feat/q')
        c1 = rec('local_c1', 'helper', parent='local_r', root='local_r', branch='feat/q')
        g = group([root, c1], PREFIXES)
        self.assertEqual(g['projects'], {})
        self.assertEqual(issue_of(g, root)['id'], issue_of(g, c1)['id'])
        self.assertEqual(g['placement'][skey(c1)]['source'], 'spawn')

    def test_child_with_other_ticket(self):
        root = rec('local_r', 'coordinator')
        c1 = rec('local_c1', 'HUB-12 kanban', parent='local_r', root='local_r')
        g = group([root, c1], PREFIXES)
        self.assertEqual(issue_of(g, c1)['project_id'], 'p_HUB-12')       # ticket beats spawn
        self.assertIsNone(issue_of(g, root)['project_id'])                # no related child: root stays alone

    def test_related_children_follow_a_ticketed_root(self):
        root = rec('local_r', 'ACME-1949 v3', branch='feat/p3')
        c1 = rec('local_c1', 'helper', parent='local_r', root='local_r', branch='feat/p3')
        c2 = rec('local_c2', 'unrelated errand', parent='local_r', root='local_r')
        g = group([root, c1, c2], PREFIXES)
        self.assertEqual(issue_of(g, c1)['project_id'], 'p_ACME-1949')
        self.assertIsNone(issue_of(g, c2)['project_id'])

    def test_root_outside_window_uses_parent_chain(self):
        c1 = rec('local_c1', 'mid', parent='local_gone', root='local_gone', branch='feat/z')
        c2 = rec('local_c2', 'leaf', parent='local_c1', root='local_gone', branch='feat/z')
        g = group([c1, c2], PREFIXES)
        self.assertEqual(issue_of(g, c1)['id'], issue_of(g, c2)['id'])

    def test_same_branch_and_pr_join_as_workspaces(self):
        a = rec('local_a', 'feature', branch='feat/x', last=5)
        x = rec('01a2-codex', 'Codex · repo', source='codex', branch='feat/x', last=9)
        p1 = rec('local_p', 'pr owner', prs=['https://github.com/Org/r/pull/9'])
        p2 = rec('cli-1', 'cli', source='claude-cli', prs=['https://github.com/Org/r/pull/9'])
        g = group([a, x, p1, p2], PREFIXES)
        self.assertEqual(issue_of(g, x)['id'], issue_of(g, a)['id'])     # the Desktop session anchors
        self.assertEqual(issue_of(g, x)['anchor'], skey(a))
        self.assertEqual(g['placement'][skey(x)]['evidence'], 'same branch feat/x')
        self.assertEqual(issue_of(g, p2)['id'], issue_of(g, p1)['id'])
        self.assertEqual(g['placement'][skey(p2)]['evidence'], 'same PR r#9')
        self.assertEqual(issue_of(g, a)['membership'], {'source': 'inbox', 'evidence': 'unsorted; 1 conversations joined by same branch feat/x',
                                                        'locked': False})

    def test_shared_branch_joins_a_ticketed_issue(self):
        a = rec('local_a', 'ACME-5 thing', branch='feat/y')
        x = rec('codex-1', 'Codex · y', source='codex', branch='feat/y')
        g = group([a, x], PREFIXES)
        self.assertEqual(issue_of(g, x)['id'], issue_of(g, a)['id'])
        self.assertEqual(issue_of(g, x)['project_id'], 'p_ACME-5')

    def test_default_branch_and_seen_only_pr_do_not_join(self):
        a = rec('local_a', 'one', branch='main', prs=['https://github.com/Org/r/pull/1'])
        b = rec('local_b', 'two', branch='main', prs=['https://github.com/Org/r/pull/1'],
                seen_only=['https://github.com/Org/r/pull/1'])
        g = group([a, b], PREFIXES)
        self.assertNotEqual(issue_of(g, a)['id'], issue_of(g, b)['id'])

    def test_inbox_suggestion_by_directory(self):
        a = rec('local_a', 'ACME-9 x', cwd='/w/repo/.claude/worktrees/k')
        b = rec('codex-1', 'Codex · k', source='codex', cwd='/w/repo/.claude/worktrees/k')
        g = group([a, b], PREFIXES)
        s = g['suggestions']
        self.assertEqual(s, [{'issue_id': issue_of(g, b)['id'], 'project_id': 'p_ACME-9', 'evidence': 'same directory k'}])

    def test_generic_directory_is_not_suggested(self):
        recs = [rec('local_a', 'ACME-9 x', cwd='/w/code')] + \
               [rec(f'codex-{n}', 'Codex', source='codex', cwd='/w/code') for n in range(4)]
        self.assertEqual(group(recs, PREFIXES)['suggestions'], [])

    def test_issue_ids_are_stable_and_unique(self):
        a = rec('01a28991-ae6f-7000-8000-000000000001', source='codex')
        b = rec('01a28991-ae6f-7000-8000-000000000002', source='codex')
        g = group([a, b], PREFIXES)
        self.assertEqual(issue_of(g, a)['id'], 'i_codex_000000000001')
        self.assertEqual(issue_of(g, b)['id'], 'i_codex_000000000002')
        self.assertEqual(issue_of(group([rec('local_0f0f0f0f-1111-4000-8000-000000000000')], PREFIXES),
                                  rec('local_0f0f0f0f-1111-4000-8000-000000000000'))['id'], 'i_local_0f0f0f0f')


class ColumnTest(unittest.TestCase):
    U = 'https://github.com/Org/r/pull/1'

    def test_rules(self):
        self.assertEqual(derive_column([]), ('todo', 'derived'))
        self.assertEqual(derive_column([{'state': 'waiting'}, {'state': 'running'}]), ('attention', 'derived'))
        self.assertEqual(derive_column([{'state': 'running'}]), ('running', 'derived'))
        self.assertEqual(derive_column([{'state': 'idle', 'prs': [{'url': self.U, 'state': 'OPEN'}]}]), ('review', 'derived'))
        self.assertEqual(derive_column([{'state': 'idle', 'prs': [{'url': self.U, 'state': 'MERGED'}]}]), ('done', 'derived'))
        self.assertEqual(derive_column([{'state': 'done'}]), ('done', 'derived'))
        # Jira-like: a turn that ended is not a resolved task; a day without activity is
        now = 10_000_000
        self.assertEqual(derive_column([{'state': 'idle', 'last_at': now - 3600}], now=now), ('running', 'derived'))
        self.assertEqual(derive_column([{'state': 'idle', 'last_at': now - 2 * 86400}], now=now), ('done', 'derived'))
        self.assertEqual(derive_column([{'state': 'done', 'last_at': now - 60}], now=now), ('done', 'derived'))
        self.assertEqual(derive_column([{'state': 'archived', 'last_at': now - 60}], now=now), ('done', 'derived'))

    def test_ci_red_is_attention(self):
        ws = [{'state': 'running', 'prs': [{'url': self.U, 'state': 'OPEN'}]}]
        self.assertEqual(derive_column(ws, {self.U: {'state': 'OPEN', 'ci': {'fail': 1}}}), ('attention', 'derived'))

    def test_live_pr_state_beats_recorded_state(self):
        ws = [{'state': 'idle', 'prs': [{'url': self.U, 'state': 'OPEN'}]}]
        self.assertEqual(derive_column(ws, {self.U: {'state': 'MERGED'}}), ('done', 'derived'))

    def test_manual_column_wins(self):
        self.assertEqual(derive_column([{'state': 'waiting'}], manual='done'), ('done', 'manual'))


if __name__ == '__main__':
    unittest.main()
