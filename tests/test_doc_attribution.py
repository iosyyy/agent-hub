"""Which requirement and which project (space) a discovered doc belongs to.

A doc is attached to a requirement only on strong evidence: a link made by hand (or by an agent's add_doc), a ticket
key in its path or title, or "a conversation of the requirement wrote it AND it lives in a repo of the requirement's
project". Everything else is listed under the project of the repo it lives in, with no requirement. Fictional
machine: two projects (SHOP, HUB), a coordinator conversation started in the shop repo whose requirement is a HUB one.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import doc_api as A  # noqa: E402
from agent_hub import doc_scan as S  # noqa: E402
from agent_hub import docs as D  # noqa: E402

from .test_spaces import T0, Machine, rec, tool, write  # noqa: E402


class World(Machine):
    """coord: the long-running conversation of requirement "Board redesign". It was started in the shop repo (its
    working folder), changes hubtool code, and over the days writes docs in several places. other: a conversation of
    a second HUB requirement. looker: a conversation that only ran in hubtool/docs and wrote nothing. refund: the
    task of the ticket requirement SHOP-7. gardener: a conversation in a repo no configured project claims."""

    def __init__(self):
        super().__init__()
        m = self
        self.reports = os.path.join(self.t, 'reports')
        self.cfg['docs'] = {'roots': [self.reports, '@repos']}
        doc = lambda *parts: write(os.path.join(*parts), '# ' + parts[-1] + '\n\nbody ' + '/'.join(parts[-2:]) + '\n')  # noqa: E731
        self.hub_design = doc(m.hub, 'docs', 'board-design.md')            # coord wrote it, in the HUB repo
        self.hub_old = doc(m.hub, 'docs', 'architecture.md')               # nobody here wrote it
        self.hub_notes = doc(m.hub, 'docs', 'release-notes.md')            # other wrote it first, coord edited it
        self.hub_both = doc(m.hub, 'docs', 'shared-plan.md')               # other wrote it (other's requirement)
        self.shop_spec = doc(m.shop, 'docs', 'specs', 'checkout.md')       # coord wrote it, in the SHOP repo
        self.shop_old = doc(m.shop, 'docs', 'handbook.md')                 # lies in coord's working folder, unwritten
        self.shop_ticket = doc(m.shop, 'docs', 'SHOP-7-refunds.md')        # a ticket key in its name
        self.garden_doc = doc(m.garden, 'docs', 'beds.md')                 # a repo no configured project claims
        self.minutes = doc(self.reports, '2026-12-18-meeting-board.md')    # coord wrote it, outside every repo
        self.loose = doc(self.reports, 'loose-note.md')                    # nobody wrote it, outside every repo
        m.transcript('coord', [tool('coord', 'Edit', os.path.join(m.hub, f'f{n}.py'), T0 - 900 + n, m.shop)
                               for n in range(5)]
                     + [tool('coord', 'Write', self.hub_design, T0 - 800, m.shop),
                        tool('coord', 'Write', self.shop_spec, T0 - 700, m.shop),
                        tool('coord', 'Write', self.minutes, T0 - 600, m.shop),
                        tool('coord', 'Edit', self.hub_notes, T0 - 500, m.shop),
                        tool('coord', 'Read', self.shop_old, T0 - 400, m.shop)])
        m.transcript('other', [tool('other', 'Edit', os.path.join(m.hub, 'g.py'), T0 - 990, m.hub),
                               tool('other', 'Write', self.hub_notes, T0 - 980, m.hub),
                               tool('other', 'Write', self.hub_both, T0 - 970, m.hub)])
        m.transcript('gardener', [tool('gardener', 'Edit', os.path.join(m.garden, 'plan.py'), T0 - 960, m.garden)])
        self.recs = [rec('coord', 'Coordinate the redesign', cwd=m.shop),
                     rec('other', 'Write the release notes', cwd=m.hub, last=T0 - 5),
                     rec('looker', 'Look around', cwd=os.path.join(m.hub, 'docs'), last=T0 - 6),
                     rec('refund', 'SHOP-7 refunds', cwd=m.shop, last=T0 - 7),       # the ticket requirement's task
                     rec('gardener', 'Plan the beds', cwd=m.garden, last=T0 - 8)]
        S.refresh(self.cfg, self.store, now=T0)
        b = self.build(self.recs)
        self.redesign = self.store.create_project('Board redesign')
        self.release = self.store.create_project('Release 2')
        self.ticket = self.store.create_project('Refunds', key='SHOP-7')
        by = {i['title']: i['id'] for i in b['issues']}
        self.store.set_issue_project(by['Coordinate the redesign'], self.redesign)
        self.store.set_issue_project(by['Look around'], self.redesign)
        self.store.set_issue_project(by['Write the release notes'], self.release)
        self.board = self.build(self.recs)
        self.task = {i['title']: i for i in self.board['issues']}

    def tree(self):
        return A.tree(self.cfg, self.store, self.board)

    def doc(self, path, tree=None):
        did = S.doc_id(os.path.realpath(path))
        return next(d for g in (tree or self.tree())['groups'] for d in g['docs'] if d['id'] == did)

    def place(self, path, tree=None):
        d = self.doc(path, tree)
        return d['project_id'], d['requirement']['how'], d['space']


class Attribution(unittest.TestCase):
    def setUp(self):
        self.w = World()

    def tearDown(self):
        self.w.close()

    def test_the_fixture_is_the_case(self):
        w = self.w
        # the coordinator ran in the shop repo, yet its requirement is a HUB one: it changed hubtool files
        self.assertEqual(w.task['Coordinate the redesign']['space'], 'HUB')
        p = {x['id']: x for x in w.board['projects']}
        self.assertEqual((p[w.redesign]['space'], p[w.release]['space']), ('HUB', 'HUB'))

    def test_written_by_its_conversation_in_its_projects_repo_is_attached(self):
        w = self.w
        self.assertEqual(w.place(w.hub_design), (w.redesign, 'author', 'HUB'))
        self.assertIn('written by', w.doc(w.hub_design)['requirement']['evidence'])

    def test_written_by_its_conversation_in_another_projects_repo_is_not(self):
        w = self.w
        # the spec lives in the shop repo: it is a SHOP doc with no requirement, whoever wrote it
        self.assertEqual(w.place(w.shop_spec), (None, None, 'SHOP'))

    def test_lying_in_a_folder_its_conversation_ran_in_is_not_evidence(self):
        w = self.w
        self.assertEqual(w.place(w.shop_old), (None, None, 'SHOP'))        # the coordinator's working folder
        self.assertEqual(w.place(w.hub_old), (None, None, 'HUB'))          # "Look around" ran in hubtool/docs
        self.assertEqual(w.doc(w.shop_old)['ref_count'], 1)                # it was read: still counted as a reference

    def test_outside_every_repo_no_requirement_and_the_writers_project(self):
        w = self.w
        self.assertEqual(w.place(w.minutes), (None, None, 'HUB'))          # the coordinator's task is a HUB task
        self.assertEqual(w.place(w.loose), (None, None, 'MISC'))

    def test_a_repo_without_a_project_is_its_own_space(self):
        w = self.w
        self.assertEqual(w.place(w.garden_doc), (None, None, 'GARDEN'))

    def test_the_first_writer_whose_requirement_fits_gets_it(self):
        w = self.w
        self.assertEqual(w.place(w.hub_both), (w.release, 'author', 'HUB'))
        self.assertEqual(w.place(w.hub_notes), (w.release, 'author', 'HUB'))   # written by other, later edited by coord

    def test_a_ticket_key_still_attaches(self):
        w = self.w
        self.assertEqual(w.place(w.shop_ticket), (w.ticket, 'ticket', 'SHOP'))

    def test_links_made_by_hand_always_win(self):
        w = self.w
        sid = lambda p: S.doc_id(os.path.realpath(p))  # noqa: E731
        w.store.link_found_doc(sid(w.shop_spec), 'project:' + w.redesign)        # into a requirement of another project
        self.assertEqual(w.place(w.shop_spec), (w.redesign, 'manual', 'HUB'))
        w.store.link_found_doc(sid(w.hub_design), 'inbox')                        # out of the one the rules give it
        self.assertEqual(w.place(w.hub_design), (None, 'manual', 'HUB'))
        w.store.link_found_doc(sid(w.minutes), 'issue:' + w.task['Write the release notes']['id'])
        self.assertEqual(w.place(w.minutes), (w.release, 'manual', 'HUB'))
        w.store.link_found_doc(sid(w.shop_ticket), 'project:' + w.release)       # beats the ticket key too
        self.assertEqual(w.place(w.shop_ticket), (w.release, 'manual', 'HUB'))
        S.refresh(w.cfg, w.store, now=T0 + 60)                                    # and survives a rescan
        self.assertEqual(w.place(w.shop_spec), (w.redesign, 'manual', 'HUB'))
        w.store.unlink_doc(sid(w.shop_spec))
        self.assertEqual(w.place(w.shop_spec), (None, None, 'SHOP'))

    def test_a_doc_an_agent_attached_with_add_doc_stays_attached(self):
        w = self.w
        d = D.add_content(w.store, w.cfg, '# Review notes\n\nfrom the agent\n', 'Review notes', 'report', 'md')
        w.store.link_doc(d['id'], 'issue:' + w.task['Coordinate the redesign']['id'])
        item = next(x for g in w.tree()['groups'] for x in g['docs'] if x['id'] == d['id'])
        self.assertEqual((item['project_id'], item['requirement']['how'], item['space']), (w.redesign, 'manual', 'HUB'))

    def test_the_tree_lists_the_rest_under_each_space_as_no_requirement(self):
        w = self.w
        tree = w.tree()
        groups = {(g['project_id'], g['space']): g for g in tree['groups']}
        self.assertEqual({k: g['count'] for k, g in groups.items()},
                         {(w.redesign, 'HUB'): 1, (w.release, 'HUB'): 2, (w.ticket, 'SHOP'): 1,
                          (None, 'SHOP'): 2, (None, 'HUB'): 2, (None, 'GARDEN'): 1, (None, 'MISC'): 1})
        self.assertEqual({g['title'] for k, g in groups.items() if k[0] is None}, {'No requirement'})
        self.assertEqual({s['key']: s['count'] for s in tree['spaces']}, {'SHOP': 3, 'HUB': 5, 'GARDEN': 1, 'MISC': 1})
        # the long-running conversation wrote or touched five docs; its requirement shows the one that is its own
        self.assertEqual([d['title'] for d in groups[(w.redesign, 'HUB')]['docs']], ['board-design.md'])

    def test_detail_siblings_follow_the_same_rules(self):
        w = self.w
        d = A.detail(S.doc_id(os.path.realpath(w.hub_both)), w.cfg, w.store, w.board)
        self.assertEqual([x['title'] for x in d['siblings']], ['release-notes.md'])
        d = A.detail(S.doc_id(os.path.realpath(w.shop_spec)), w.cfg, w.store, w.board)
        self.assertEqual((d['doc']['project_id'], d['siblings']), (None, []))


if __name__ == '__main__':
    unittest.main()
