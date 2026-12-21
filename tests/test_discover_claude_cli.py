import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub.discover import claude_cli  # noqa: E402


class ClaudeCliTest(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_dedupe_against_desktop_and_transcripts(self):
        recs, h = claude_cli.discover(self.cfg)
        by = {r.native_id: r for r in recs}
        self.assertNotIn(X.TA, by)                         # listed by claude agents, but Desktop owns it
        self.assertEqual(set(by), {'77777777-7777-4777-8777-777777777777', X.TCLI})
        self.assertIn('1 belong to Desktop', h.note)
        self.assertTrue(h.ok)

    def test_listed_agent(self):
        recs, _ = claude_cli.discover(self.cfg)
        bg = {r.native_id: r for r in recs}['77777777-7777-4777-8777-777777777777']
        self.assertEqual(bg.state, 'running')
        self.assertTrue(bg.state_guessed)
        self.assertEqual(bg.pid, 4242)
        self.assertEqual(bg.title, 'bg agent')
        self.assertEqual(bg.source, 'claude-cli')

    def test_transcript_only_session(self):
        recs, _ = claude_cli.discover(self.cfg)
        r = {r.native_id: r for r in recs}[X.TCLI]
        self.assertEqual(r.title, 'HUB-12 cli job')
        self.assertEqual(r.branch, 'feat/cli-job')
        self.assertEqual(r.state, 'idle')
        self.assertEqual(r.context_used, 7005)
        self.assertEqual([p.number for p in r.prs], [7])
        self.assertTrue(r.state_guessed)

    def test_agents_command_failure_is_reported(self):
        self.cfg['_claude_agents'] = []
        self.cfg['_claude_agents_error'] = 'claude agents did not answer within 5 seconds'
        recs, h = claude_cli.discover(self.cfg)
        self.assertEqual([r.native_id for r in recs], [X.TCLI])
        self.assertFalse(h.ok)
        self.assertIn('transcripts only', h.note)


if __name__ == '__main__':
    unittest.main()


class ClaimedHeadless(unittest.TestCase):
    def test_claimed_sessions_read_from_hub_db(self):
        import sqlite3
        import tempfile

        from agent_hub.discover import claude_cli
        d = tempfile.mkdtemp()
        self.assertEqual(claude_cli._claimed_sessions({'data_dir': d}), set())
        db = sqlite3.connect(os.path.join(d, 'hub.db'))
        db.execute('CREATE TABLE agent_claim (session TEXT)')
        db.execute("INSERT INTO agent_claim VALUES ('f4671d7a')")
        db.commit()
        db.close()
        self.assertEqual(claude_cli._claimed_sessions({'data_dir': d}), {'f4671d7a'})
