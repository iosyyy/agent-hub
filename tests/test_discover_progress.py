import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub.discover import discover_all, manual, progress  # noqa: E402


class ManualProgressTest(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_manual_cards(self):
        recs, h = manual.discover(self.cfg)
        self.assertEqual([r.native_id for r in recs], ['codex-agent'])
        r = recs[0]
        self.assertEqual((r.source, r.state, r.report, r.model), ('manual', 'running', 'Running the regression suite', 'gpt-6.3'))
        self.assertTrue(r.state_guessed)
        self.assertIn('1 registered by hand', h.note)

    def test_overrides_applied(self):
        recs, health = discover_all(self.cfg)
        d = {r.native_id: r for r in recs}[X.D]
        self.assertEqual(d.extra['override'], 'archive')
        self.assertEqual({h.source for h in health}, {'desktop', 'claude-cli', 'codex', 'manual', 'progress'})

    def test_progress_attached_to_owner(self):
        recs, health = discover_all(self.cfg)
        by = {r.native_id: r for r in recs}
        b = by[X.B]
        self.assertEqual(len(b.progress_dirs), 1)
        s = b.extra['progress'][0]
        self.assertEqual(s['id'], 'page-b')
        self.assertEqual(s['url'], 'http://127.0.0.1:18801/p/page-b/')
        self.assertEqual(s['counts']['PASS'], 2)
        self.assertEqual(s['counts']['PENDING'], 1)
        self.assertEqual(s['total'], 3)
        self.assertEqual([x['step'] for x in s['recent']], ['Waiting for you', 'Run tests', 'Run tests'])
        self.assertTrue(s['recent'][1]['major'])
        self.assertEqual(len(s['majors']), 1)
        self.assertEqual(s['report']['warn'], 2)
        self.assertEqual(s['idle_h'], 0.1)
        page = by['page:orphan-page']
        self.assertTrue(page.extra['page_only'])
        prog = next(h for h in health if h.source == 'progress')
        self.assertIn('2 progress pages (1 without a conversation)', prog.note)

    def test_pr_refs_use_config_repos(self):
        recs, _ = discover_all(self.cfg)
        s = {r.native_id: r for r in recs}[X.B].extra['progress'][0]
        refs = {r['label']: r for r in s['pr_refs']}
        self.assertEqual(set(refs), {'acme-h5#3123', 'acme-backend#3078', 'acme-h5#55'})
        self.assertTrue(refs['acme-h5#3123']['claims_open'])
        self.assertFalse(refs['acme-h5#55']['claims_open'])   # PASS rows never claim an open PR
        self.cfg['repos'] = {}
        self.assertEqual(progress.pr_refs(s['dir'], self.cfg), [])     # no config, no guessed repo


if __name__ == '__main__':
    unittest.main()


class BoardProgressIdle(unittest.TestCase):
    def test_idle_hours_are_whole_past_the_first_hour(self):
        from agent_hub import board as B
        self.assertEqual(B._progress_json({'id': 'a', 'idle_h': 46.1}, {})['idle_h'], 46.0)
        self.assertEqual(B._progress_json({'id': 'a', 'idle_h': 0.3}, {})['idle_h'], 0.3)
        self.assertNotIn('idle_h', B._progress_json({'id': 'a'}, {}))
