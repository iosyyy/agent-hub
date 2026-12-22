import os
import sqlite3
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub.store import SCHEMA, Store  # noqa: E402


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'sub', 'hub.db')
        self.s = Store(self.path)

    def tearDown(self):
        self.s.close()
        self.tmp.cleanup()

    def test_migrations_and_wal(self):
        self.assertEqual(self.s.version(), len(SCHEMA))
        self.assertEqual(self.s.db.execute('PRAGMA journal_mode').fetchone()[0], 'wal')
        tables = {r[0] for r in self.s.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        self.assertTrue({'project', 'issue', 'workspace', 'membership', 'pr_cache', 'event', 'doc', 'config_kv'} <= tables)
        Store(self.path).migrate()            # idempotent
        self.assertEqual(Store(self.path).version(), len(SCHEMA))

    def test_snapshot_never_overwrites_manual_fields(self):
        self.s.set_column('i_1', 'done')
        self.s.set_issue_archived('i_1', True)
        self.s.set_project('p_X', pinned=True, title='My requirement')
        self.s.save_snapshot([{'id': 'p_X', 'key': 'X', 'title': 'auto title', 'source': 'auto:ticket', 'evidence': 'e'}],
                             [{'id': 'i_1', 'title': 'auto', 'project_id': 'p_X', 'column': 'running', 'last_at': 5}],
                             [{'id': 'w_1', 'issue_id': 'i_1', 'source': 'desktop', 'native_id': 'local_1', 'snapshot': {'state': 'running'}}])
        self.assertEqual(self.s.issue_manual()['i_1']['column'], 'done')
        self.assertEqual(self.s.issue_manual()['i_1']['archived'], 1)
        pm = self.s.project_manual()['p_X']
        self.assertEqual((pm['pinned'], pm['title']), (True, 'My requirement'))
        self.assertEqual(self.s.workspaces()['desktop:local_1']['snapshot'], {'state': 'running'})
        self.s.set_column('i_1', None)
        self.assertIsNone(self.s.issue_manual()['i_1']['column'])

    def test_memberships(self):
        self.s.lock_membership('desktop:local_1', 'project:p_X')
        self.assertEqual(self.s.memberships(), {'desktop:local_1': {'target': 'project:p_X', 'evidence': 'filed by hand', 'locked': True}})
        self.s.release_membership('desktop:local_1')
        self.assertEqual(self.s.memberships(), {})

    def test_activity_24h_counts_events_per_local_hour(self):
        import time
        now = time.mktime((2026, 12, 20, 15, 30, 0, 0, 0, -1))     # 15:30 local
        for ts in (now - 60, now - 120, now - 3 * 3600, now - 23 * 3600, now - 25 * 3600, now + 60):
            self.s.add_event('major', 'issue:i_1', 'x', ts=ts)
        hours, total = self.s.activity_24h(now)
        self.assertEqual(len(hours), 24)
        self.assertEqual(total, 4)                                      # older than 24 h and future ones are left out
        self.assertEqual(hours[15], 2)
        self.assertEqual(hours[12], 1)
        self.assertEqual(hours[16], 1)                                  # 23 h ago = 16:30 yesterday
        self.assertEqual(sum(hours), total)

    def test_events_dedupe_and_kinds(self):
        self.assertIsNotNone(self.s.add_event('major', 'issue:i_1', 'Breakthrough', major=True, dedupe='k'))
        self.assertIsNone(self.s.add_event('major', 'issue:i_1', 'Breakthrough', major=True, dedupe='k'))
        self.assertIsNone(self.s.add_event('chat_message', 'issue:i_1', 'x'))
        ev = self.s.events()
        self.assertEqual(len(ev), 1)
        self.s.mark_seen([ev[0]['id']])
        self.assertTrue(self.s.events()[0]['seen'])

    def test_a_stored_turn_end_reads_back_as_turn_done(self):
        self.s.add_event('run_done', 'issue:i_1', 'Finished · chat', dedupe='done|desktop:a|5')
        self.s.add_event('run_done', 'issue:i_1', 'Finished · run', dedupe='run|r_1|1|run_done')
        self.s.add_event('run_done', 'issue:i_1', 'Finished · no key')
        self.assertEqual([e['kind'] for e in self.s.events()], ['run_done', 'run_done', 'turn_done'])

    def test_pr_cache_and_kv(self):
        self.s.pr_put('u', {'state': 'OPEN'}, 10)
        self.assertEqual(self.s.pr_get('u'), ({'state': 'OPEN'}, 10))
        self.assertEqual(self.s.pr_get('missing'), (None, 0.0))
        self.s.kv_set('k', {'a': 1})
        self.assertEqual(self.s.kv_get('k'), {'a': 1})

    def test_one_connection_per_thread(self):
        main = self.s.db
        seen = []
        t = threading.Thread(target=lambda: seen.append(self.s.db is not main and self.s.version()))
        t.start()
        t.join()
        self.assertEqual(seen, [len(SCHEMA)])

    def test_concurrent_writer_waits(self):
        held, done = threading.Event(), threading.Event()

        def writer():
            other = sqlite3.connect(self.path, timeout=5, isolation_level=None)
            other.execute('BEGIN IMMEDIATE')
            held.set()
            done.wait(0.3)
            other.execute('COMMIT')
            other.close()
        t = threading.Thread(target=writer)
        t.start()
        held.wait(2)
        self.s.kv_set('x', 1)                 # waits for the other writer (busy_timeout) instead of failing
        done.set()
        t.join()
        self.assertEqual(self.s.kv_get('x'), 1)


if __name__ == '__main__':
    unittest.main()
