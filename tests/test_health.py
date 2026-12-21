"""agent_hub/health.py: account failures mark a tier on the board; a success or the TTL clears it."""
import time
import unittest

from agent_hub import health as H


class FakeStore:
    def __init__(self):
        self.kv = {}

    def kv_get(self, k, default=None):
        return self.kv.get(k, default)

    def kv_set(self, k, v):
        self.kv[k] = v


class Health(unittest.TestCase):
    def test_account_failure_marks_then_success_clears(self):
        st = FakeStore()
        self.assertTrue(H.note_failure(st, 'codex', 'Codex error: You hit your spend cap set by the owner'))
        self.assertIn('spend cap', H.blocked(st)['codex']['reason'])
        H.note_ok(st, 'codex')
        self.assertEqual(H.blocked(st), {})

    def test_task_failures_do_not_mark_the_tier(self):
        st = FakeStore()
        self.assertFalse(H.note_failure(st, 'claude', 'Process exit code 1: SyntaxError in app.py'))
        self.assertFalse(H.note_failure(st, 'claude', 'The budget ran out ($1.02 / $1)'))
        self.assertEqual(H.blocked(st), {})

    def test_old_entries_are_ignored(self):
        st = FakeStore()
        H.note_failure(st, 'codex', 'usage limit reached')
        self.assertEqual(H.blocked(st, now=time.time() + H.TTL_S + 1), {})


if __name__ == '__main__':
    unittest.main()
