"""A hub run's own PR shows on its task (agent_hub.run_prs)."""
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'fake_runner'))
import dispatchfix as X  # noqa: E402
from agent_hub import dispatch as D  # noqa: E402
from agent_hub import run_prs as P  # noqa: E402
from agent_hub import runs as R  # noqa: E402
from agent_hub.discover import runs as DR  # noqa: E402

URL = 'https://github.com/acme/agent-hub/pull/12'


class RunPrsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = X.Env(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(self.env.close)
        P._asked.clear()
        rid = D.start('i_hand_1', 'opus')['id']
        self.run_ = X.wait_for(lambda: D.get(rid)['run'] if D.get(rid)['run']['state'] == 'done' else None)

    def test_gh_is_asked_only_once_the_branch_was_pushed(self):
        st = self.env.store
        with mock.patch.object(P.G, 'pr_for_branch', return_value={'url': URL, 'state': 'OPEN'}) as ask:
            self.assertEqual((P.tick(st), ask.call_count), (0, 0))
            X.git('push', '-u', 'origin', self.run_['branch'], cwd=self.run_['worktree'])
            self.assertEqual((P.tick(st), ask.call_count), (1, 1))
            self.assertEqual((P.tick(st), ask.call_count), (0, 1))          # known: not asked again
        rec = DR.to_record(R.get(st, self.run_['id']))
        self.assertEqual([(p.url, p.repo, p.number) for p in rec.prs], [(URL, 'acme/agent-hub', 12)])

    def test_a_branch_without_a_pr_is_asked_at_most_once_a_minute(self):
        X.git('push', '-u', 'origin', self.run_['branch'], cwd=self.run_['worktree'])
        with mock.patch.object(P.G, 'pr_for_branch', return_value=None) as ask:
            now = R.get(self.env.store, self.run_['id'])['updated_at']
            for t in (now, now + 30, now + 61):
                P.tick(self.env.store, now=t)
        self.assertEqual(ask.call_count, 2)


if __name__ == '__main__':
    unittest.main()
