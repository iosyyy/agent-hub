"""A doc's space: its requirement's, else where the file lives (its repo, or a folder a project names), else the
writer's task's (files outside every repo), else MISC."""
import unittest
from types import SimpleNamespace

from agent_hub import doc_api


def ctx(projects=None, issues=None, session_issue=None, repo_key=None, folder_key=None):
    c = doc_api.Ctx.__new__(doc_api.Ctx)
    c.projects = projects or {}
    c.issues = issues or {}
    c.links = {}
    c.issue_of_session = lambda k: (session_issue or {}).get(k)
    c.mapper = SimpleNamespace(key=lambda repo: repo_key, folder_key=lambda d: folder_key)
    return c


class DocSpace(unittest.TestCase):
    def test_requirement_space_wins(self):
        c = ctx(projects={'p1': {'space': 'SHOP'}}, issues={'i1': {'space': 'HUB'}}, session_issue={'s': 'i1'},
                repo_key='LAB')
        self.assertEqual(c.space('p1', '/r', 's', '/r/docs/a.md'), 'SHOP')

    def test_the_repo_it_lives_in_before_the_writers_task(self):
        c = ctx(issues={'i1': {'space': 'HUB'}}, session_issue={'s': 'i1'}, repo_key='SHOP')
        self.assertEqual(c.space(None, '/r', 's', '/r/docs/a.md'), 'SHOP')

    def test_a_folder_a_project_names(self):
        c = ctx(issues={'i1': {'space': 'HUB'}}, session_issue={'s': 'i1'}, folder_key='ACME')
        self.assertEqual(c.space(None, '', 's', '/code/acme/notes/a.md'), 'ACME')

    def test_outside_every_repo_the_writers_task_then_misc(self):
        c = ctx(issues={'i1': {'space': 'HUB'}}, session_issue={'s': 'i1'})
        self.assertEqual(c.space(None, '', 's', '/home/reports/a.md'), 'HUB')
        self.assertEqual(c.space(None, '', 'nobody', '/home/reports/a.md'), 'MISC')
        self.assertEqual(ctx().space(None, None, None), 'MISC')


class DocRequirement(unittest.TestCase):
    def setUp(self):
        self.c = ctx(projects={'p1': {'space': 'SHOP'}, 'p2': {'space': 'HUB'}},
                     issues={'i1': {'project_id': 'p1'}, 'i2': {'project_id': 'p2'}, 'i3': {'project_id': None}},
                     session_issue={'s1': 'i1', 's2': 'i2', 's3': 'i3'}, repo_key='SHOP')

    def test_the_writer_and_the_repo_if_there_is_one_must_fit(self):
        c = self.c
        self.assertEqual(c.requirement('d', (), 's1', ['s1'], '/r')[:2], ('p1', 'author'))
        self.assertEqual(c.requirement('d', (), 's2', ['s2'], '/r')[:2], (None, None))     # p2 is a HUB requirement
        self.assertEqual(c.requirement('d', (), 's1', ['s1'], '')[:2], ('p1', 'author'))    # outside every repo: its writer's
        self.assertEqual(c.requirement('d', (), 's3', ['s3'], '/r')[:2], (None, None))     # its task has no requirement
        self.assertEqual(c.requirement('d', (), None, [], '/r')[:2], (None, None))         # nobody wrote it

    def test_a_later_writer_can_be_the_one(self):
        self.assertEqual(self.c.requirement('d', (), 's2', ['s2', 's3', 's1'], '/r')[:2], ('p1', 'author'))


class DocTask(unittest.TestCase):
    def test_a_link_by_hand_before_the_writers_task_and_only_tasks_on_the_board(self):
        c = ctx(session_issue={'s1': 'i1', 's9': 'i_off_board'})
        c.task_keys = {'i1': 'SHOP-1', 'i2': 'SHOP-2'}
        c.links = {'linked': ['project:p1', 'issue:i2']}
        self.assertEqual(c.task('linked', 's1'), {'id': 'i2', 'key': 'SHOP-2'})
        self.assertEqual(c.task('d', 's1'), {'id': 'i1', 'key': 'SHOP-1'})
        self.assertIsNone(c.task('d', 's9'))
        self.assertIsNone(c.task('d'))


class ProgressUrl(unittest.TestCase):
    def test_progress_doc_opens_at_its_page(self):
        import os
        from unittest import mock
        cfg = {'ports': {'content': 18801}}
        pages = [{'id': 'other', 'dir': '/nowhere'}, {'id': 'shop-033', 'dir': '/w/.live-progress'}]
        with mock.patch('agent_hub.legacy.load', return_value=pages), mock.patch.object(os.path, 'realpath', side_effect=lambda x: x):
            self.assertEqual(doc_api.progress_url({'type': 'progress', 'path': '/w/.live-progress/index.html'}, cfg),
                             'http://127.0.0.1:18801/p/shop-033/')
            self.assertIsNone(doc_api.progress_url({'type': 'report', 'path': '/w/.live-progress/index.html'}, cfg))
            self.assertIsNone(doc_api.progress_url({'type': 'progress', 'path': '/elsewhere/index.html'}, cfg))


if __name__ == '__main__':
    unittest.main()
