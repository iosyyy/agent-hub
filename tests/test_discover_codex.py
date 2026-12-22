import json
import os
import sys
import tempfile
import unittest
from dataclasses import asdict

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub.discover import codex  # noqa: E402


class CodexTest(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        self.recs, self.health = codex.discover(self.cfg)
        self.by = {r.native_id: r for r in self.recs}

    def tearDown(self):
        self.tmp.cleanup()

    def test_threads_and_folding(self):
        self.assertEqual(set(self.by), {X.CODEX_PARENT, X.CODEX_EXEC})
        p = self.by[X.CODEX_PARENT]
        self.assertEqual(p.extra['subthreads'], 1)
        self.assertEqual(p.extra['guardian_reviews'], 1)
        self.assertIn('2 sub-threads folded', self.health.note)
        self.assertIn('1 without a parent thread', self.health.note)

    def test_format_drift_is_visible(self):
        self.assertFalse(self.health.ok)
        self.assertIn('Codex session format changed; skipped 1 files', self.health.note)

    def test_state_and_usage(self):
        p = self.by[X.CODEX_PARENT]
        self.assertEqual(p.state, 'running')            # task_started after the last task_complete
        self.assertTrue(p.state_guessed)
        self.assertEqual(p.model, 'gpt-6.3-astra')
        self.assertEqual(p.branch, 'feat/shared')
        self.assertEqual((p.context_used, p.context_window), (61000, 258400))
        self.assertEqual(self.by[X.CODEX_EXEC].state, 'done')

    def test_title_is_the_first_prompt_else_the_folder(self):
        p = self.by[X.CODEX_PARENT]
        # the CLI's own context block is skipped; the prompt is one line of at most 60 characters
        self.assertEqual(p.title, 'Count the orders from the counter table and keep the nightl…')
        self.assertLessEqual(len(p.title), 60)
        self.assertFalse(p.extra['title_placeholder'])
        x = self.by[X.CODEX_EXEC]                       # no prompt of the user's in the rollout: the folder, as before
        self.assertEqual(x.title, 'Codex · review')
        self.assertTrue(x.extra['title_placeholder'])

    def test_running_expires(self):
        self.cfg['_now'] = X.NOW + 46 * 60
        recs, _ = codex.discover(self.cfg)
        self.assertEqual({r.native_id: r for r in recs}[X.CODEX_PARENT].state, 'idle')

    def test_never_reads_private_fields(self):
        blob = json.dumps([asdict(r) for r in self.recs], ensure_ascii=False)
        # the only message text read is the excerpt of the first prompt (the title): never its tail, a later message
        # or a context block
        for secret in ('SECRET-INSTRUCTIONS', 'user-secret-id', 'acct-secret-id', 'secret-org', 'PRIVATE-MESSAGE-TEXT',
                       'PRIVATE-PROMPT-TAIL', 'base_instructions', 'repository_url'):
            self.assertNotIn(secret, blob)
        for cached in codex._cache.values():
            self.assertNotIn('SECRET', json.dumps(cached, ensure_ascii=False, default=str))


if __name__ == '__main__':
    unittest.main()
