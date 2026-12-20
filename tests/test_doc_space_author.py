"""A doc's space: requirement's, else the author task's, else the repo's, else MISC."""
import unittest
from types import SimpleNamespace

from agent_hub import doc_api


def ctx(projects=None, issues=None, session_issue=None, repo_key=None):
    c = doc_api.Ctx.__new__(doc_api.Ctx)
    c.projects = projects or {}
    c.issues = issues or {}
    c.issue_of_session = lambda k: (session_issue or {}).get(k)
    c.mapper = SimpleNamespace(key=lambda repo: repo_key)
    return c


class DocSpace(unittest.TestCase):
    def test_requirement_space_wins(self):
        c = ctx(projects={'p1': {'space': 'SHOP'}}, issues={'i1': {'space': 'HUB'}}, session_issue={'s': 'i1'})
        self.assertEqual(c.space('p1', None, 's'), 'SHOP')

    def test_author_task_space_before_repo(self):
        c = ctx(issues={'i1': {'space': 'HUB'}}, session_issue={'s': 'i1'}, repo_key='SHOP')
        self.assertEqual(c.space(None, '/r', 's'), 'HUB')

    def test_repo_then_misc(self):
        self.assertEqual(ctx(repo_key='LAB').space(None, '/r', 'nobody'), 'LAB')
        self.assertEqual(ctx().space(None, None, None), 'MISC')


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
