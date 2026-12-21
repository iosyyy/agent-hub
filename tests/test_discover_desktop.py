import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub.discover import desktop  # noqa: E402


class DesktopTest(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        recs, self.health = desktop.discover(self.cfg)
        self.by = {r.native_id: r for r in recs}

    def tearDown(self):
        self.tmp.cleanup()

    def test_window_and_bad_files(self):
        self.assertEqual(set(self.by), {X.A, X.B, X.C, X.D, X.F})   # E is 10 days old; broken file skipped
        self.assertTrue(self.health.ok)
        self.assertIn('Desktop: 5 conversations', self.health.note)
        self.assertIn('1 files unreadable', self.health.note)

    def test_states(self):
        self.assertEqual(self.by[X.A].state, 'running')       # transcript ends inside a turn, written 60 s ago
        self.assertEqual(self.by[X.B].state, 'waiting')
        self.assertEqual(self.by[X.B].needs, 'Please pick design A or B')
        self.assertEqual(self.by[X.C].state, 'idle')        # the app's 'completed' recap is the turn, not the task
        self.assertEqual(self.by[X.F].state, 'archived')      # archived beats a stale needs_action
        self.assertEqual(self.by[X.F].needs, '')
        self.assertFalse(self.by[X.A].state_guessed)

    def test_running_needs_recent_transcript(self):
        self.cfg['_now'] = X.NOW + 46 * 60                    # transcript older than running_max_minutes
        recs, _ = desktop.discover(self.cfg)
        self.assertEqual({r.native_id: r for r in recs}[X.A].state, 'idle')   # a stale open turn is idle, not done

    def test_context_usage_from_last_real_assistant(self):
        b = self.by[X.B]
        self.assertEqual(b.context_used, 1000 + 50000 + 2000)   # the <synthetic> line after it is ignored
        self.assertEqual(b.context_window, 200000)
        a = self.by[X.A]
        self.assertEqual(a.context_used, 240010)
        self.assertEqual(a.context_window, 1000000)              # past 200k means a 1M window

    def test_links_prs_and_titles(self):
        b = self.by[X.B]
        self.assertEqual(b.parent_native_id, X.A)
        self.assertEqual(b.root_native_id, X.A)
        self.assertEqual(self.by[X.A].root_native_id, X.A)
        self.assertEqual(b.model, 'Sonnet 5.5')
        self.assertEqual([p.number for p in b.prs], [3123, 3000])
        self.assertEqual(b.extra['seen_only_prs'], ['https://github.com/ExampleOrg/acme-h5/pull/3000'])
        self.assertTrue(b.worktree.endswith('worktrees/welcome'))
        self.assertEqual(b.open_url, 'claude://claude.ai/epitaxy/' + X.B)
        self.assertEqual(self.by[X.F].title, 'archived lone session')   # slash command prefix dropped
        self.assertIn('44444444-4444-4444-8444-444444444444', self.by[X.C].extra['cli_ids'])

    def test_missing_root(self):
        self.cfg['paths']['desktop_sessions'] = os.path.join(self.root, 'nope')
        recs, h = desktop.discover(self.cfg)
        self.assertEqual(recs, [])
        self.assertFalse(h.ok)


if __name__ == '__main__':
    unittest.main()
