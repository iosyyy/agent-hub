"""Every Store's connection opened by a thread is closed when that thread's request ends.

sqlite3 connections sit in a reference cycle with their statement cache, so an unclosed one lingers until the cyclic
GC runs: 100 parallel board requests left 122 open hub.db handles in a running hub."""
import os
import tempfile
import threading
import unittest

from agent_hub import store as S


class CloseThread(unittest.TestCase):
    def test_close_thread_closes_this_threads_connections_of_every_store(self):
        with tempfile.TemporaryDirectory() as d:
            a, b = S.Store(os.path.join(d, 'a.db')), S.Store(os.path.join(d, 'b.db'))
            got = {}

            def work():
                a.db.execute('SELECT 1')
                b.db.execute('SELECT 1')
                got['conns'] = (a._local.conn, b._local.conn)
                S.close_thread()
                got['after'] = (getattr(a._local, 'conn', None), getattr(b._local, 'conn', None))

            t = threading.Thread(target=work)
            t.start()
            t.join()
            self.assertEqual(got['after'], (None, None))
            for c in got['conns']:
                with self.assertRaises(Exception):
                    c.execute('SELECT 1')         # closed
            a.close()
            b.close()

    def test_other_threads_keep_theirs(self):
        with tempfile.TemporaryDirectory() as d:
            a = S.Store(os.path.join(d, 'a.db'))
            a.db.execute('SELECT 1')
            t = threading.Thread(target=S.close_thread)
            t.start()
            t.join()
            a.db.execute('SELECT 1')              # this thread's connection still works
            a.close()


if __name__ == '__main__':
    unittest.main()
