"""GET /api/state of the new package equals the old src/hub.py on the same data (two temp ports)."""
import time
import unittest

from .test_legacy_fixture import Env, free_ports, get_json


def norm(payload):
    """Drop what depends on the moment of the request, not on the data."""
    p = dict(payload)
    p.pop('now', None)
    for r in p.get('requirements', []):
        for pg in r.get('pages', []):
            pg.pop('idle_h', None)
            if pg.get('auto'):
                pg.pop('added', None)      # written by auto_pages at request time
                # a new page gets the first free live port of the configured range: the old hub hard-codes
                # 18810-18889, the tests give the new one a block of their own (TEST_LIVE_RANGE)
                pg.pop('live_port', None)
                (pg.get('livestat') or {}).pop('url', None)
            if not pg.get('dir'):
                # deliberate fix: the old assign_ports gave dirless (manual) cards a live port the proxy cannot
                # serve; the new one skips them. Only the port fields differ.
                pg.pop('live_port', None)
                (pg.get('livestat') or {}).pop('url', None)
    return p


def settle(port, tries=60):
    """Poll until the background gh reads are in (prs_loading == 0), return the payload."""
    last = None
    for _ in range(tries):
        last = get_json(port, '/api/state')
        if last['prs_loading'] == 0 and not any(
                pr.get('state') == 'LOADING' for r in last['requirements'] for s in r['sessions'] for pr in s['prs']):
            return last
        time.sleep(0.25)
    return last


class StateParity(unittest.TestCase):
    maxDiff = None

    @classmethod
    def setUpClass(cls):
        cls.w = Env()
        cls.old_port, cls.new_port, cls.content_port = free_ports(3)
        cls.home_old = cls.w.home('home-old')
        cls.home_new = cls.w.home('home-new')
        cls.w.serve(cls.home_old, old=True, ports=[cls.old_port], LIVE_HUB_PORT=cls.old_port)
        cls.w.serve(cls.home_new, ports=[cls.new_port, cls.content_port], AGENT_HUB_PORT=cls.new_port,
                    AGENT_HUB_CONTENT_PORT=cls.content_port)

    @classmethod
    def tearDownClass(cls):
        cls.w.close()

    def test_first_answer_equal(self):
        # first request: PRs still loading on both sides
        a = get_json(self.old_port, '/api/state')
        b = get_json(self.new_port, '/api/state')
        self.assertEqual(norm(a), norm(b))

    def test_settled_answer_equal(self):
        a = settle(self.old_port)
        b = settle(self.new_port)
        self.assertEqual(a['prs_loading'], 0)
        self.assertEqual(norm(a), norm(b))

    def test_fixture_exercises_the_payload(self):
        b = settle(self.new_port)
        keys = [r['key'] for r in b['requirements']]
        # root + spawned child in one requirement; child naming another ticket gets its own; manual card; idle session
        self.assertIn('local_aaaa0001', keys)
        self.assertIn('local_cccc0003', keys)
        self.assertIn('page:codex-run', keys)
        self.assertIn('page:done-page', keys)
        self.assertNotIn('local_eeee0005', keys)          # older than the 7-day window
        self.assertNotIn('local_ffff0006', keys)          # not a ccd record
        root = next(r for r in b['requirements'] if r['key'] == 'local_aaaa0001')
        states = {s['id']: s['state'] for s in root['sessions']}
        self.assertEqual(states['local_bbbb0002'], 'running')
        self.assertEqual(states['local_aaaa0001'], 'waiting')
        self.assertEqual({p['id'] for p in root['pages']}, {'be-page', 'fix-3123'})   # owner id + auto page by cwd
        self.assertEqual(root['state'], 'waiting')
        self.assertEqual(len(root['prs']), 2)             # two OPEN PRs from the gh stub
        be = next(p for p in root['pages'] if p['id'] == 'be-page')
        self.assertEqual(be['report'], {'has': True, 'pass': 1, 'fail': 1, 'warn': 1})
        self.assertEqual(be['shots'], 2)
        self.assertEqual(be['diffs'], 1)
        self.assertGreaterEqual(be['stale_prs'], 1)       # DATA #709 says open, gh says MERGED
        self.assertEqual(be['livestat']['state'], 'down')


if __name__ == '__main__':
    unittest.main()
