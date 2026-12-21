"""Store v3 (wave 3, track H): migration from v2 data, priority, parent, tags, relations with their inverse."""
import os
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import issue_meta as M  # noqa: E402
from agent_hub.store import SCHEMA, Missing, Store  # noqa: E402


def make_v2(path):
    """A database written by the v2 code: the first two schema steps only, with a hand-made issue in it."""
    db = sqlite3.connect(path, isolation_level=None)
    db.row_factory = sqlite3.Row
    for stmt in [s for s in SCHEMA[0].split(';') if s.strip()]:
        db.execute(stmt)
    SCHEMA[1](db)
    db.execute('PRAGMA user_version=2')
    db.execute("INSERT INTO issue(id, title, title_manual, created_by, created_at) VALUES "
               "('i_old', 'Old task', 'Old task', 'user', 1)")
    db.close()


class Migration(unittest.TestCase):
    def test_v2_database_upgrades_and_keeps_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, 'hub.db')
            make_v2(path)
            st = Store(path)
            self.assertEqual(st.version(), len(SCHEMA))
            self.assertGreaterEqual(len(SCHEMA), 3)
            row = st.issue_row('i_old')
            self.assertEqual((row['title'], row['priority'], row['parent_id']), ('Old task', None, None))
            tables = {r[0] for r in st.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            self.assertTrue({'tag', 'issue_tag', 'relation', 'run_request', 'approval'} <= tables)
            Store(path).migrate()                       # idempotent
            st.close()

    def test_partial_v3_rerun_is_harmless(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, 'hub.db')
            make_v2(path)
            db = sqlite3.connect(path, isolation_level=None)
            db.execute('ALTER TABLE issue ADD COLUMN priority TEXT')     # an interrupted earlier run
            db.close()
            st = Store(path)
            self.assertEqual(st.version(), len(SCHEMA))
            st.close()


class Meta(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.a = self.st.create_issue('A')
        self.b = self.st.create_issue('B')
        self.c = self.st.create_issue('C')

    def tearDown(self):
        self.st.close()
        self.tmp.cleanup()

    def test_priority(self):
        gen = self.st.write_gen()
        M.set_priority(self.st, self.a, 'urgent')
        self.assertGreater(self.st.write_gen(), gen)
        self.assertEqual(M.meta_maps(self.st)['priority'], {self.a: 'urgent'})
        M.set_priority(self.st, self.a, None)
        self.assertEqual(M.meta_maps(self.st)['priority'], {})
        with self.assertRaises(ValueError):
            M.set_priority(self.st, self.a, 'p0')
        with self.assertRaises(Missing):
            M.set_priority(self.st, 'i_nope', 'low')

    def test_parent_children_and_cycles(self):
        M.set_parent(self.st, self.b, self.a)
        M.set_parent(self.st, self.c, self.b)
        mm = M.meta_maps(self.st)
        self.assertEqual(mm['parent'], {self.b: self.a, self.c: self.b})
        self.assertEqual(mm['children'], {self.a: [self.b], self.b: [self.c]})
        with self.assertRaises(ValueError):
            M.set_parent(self.st, self.a, self.c)        # a -> c -> b -> a
        with self.assertRaises(ValueError):
            M.set_parent(self.st, self.a, self.a)
        with self.assertRaises(Missing):
            M.set_parent(self.st, self.a, 'i_nope')
        M.set_parent(self.st, self.c, None)
        self.assertNotIn(self.c, M.meta_maps(self.st)['parent'])

    def test_tags(self):
        t1 = M.create_tag(self.st, 'frontend', '#2DA44E')
        self.assertEqual(t1['color'], '#2da44e')
        with self.assertRaises(M.Conflict):
            M.create_tag(self.st, ' frontend ', None)
        t2 = M.create_tag(self.st, 'bug', None)
        self.assertRegex(t2['color'], r'^#[0-9a-f]{6}$')
        with self.assertRaises(ValueError):
            M.create_tag(self.st, 'x', 'red')
        M.set_issue_tags(self.st, self.a, [t1['id'], t2['id']])
        M.set_issue_tags(self.st, self.b, [t1['id']])
        self.assertEqual(sorted(M.meta_maps(self.st)['tags'][self.a]), sorted([t1['id'], t2['id']]))
        counts = {t['name']: t['count'] for t in M.list_tags(self.st)}
        self.assertEqual(counts, {'frontend': 2, 'bug': 1})
        with self.assertRaises(Missing):
            M.set_issue_tags(self.st, self.a, ['t_nope'])
        M.update_tag(self.st, t2['id'], name='defect', color='#ff0000')
        self.assertEqual({t['name'] for t in M.list_tags(self.st)}, {'frontend', 'defect'})
        M.delete_tag(self.st, t1['id'])
        self.assertEqual(M.meta_maps(self.st)['tags'], {self.a: [t2['id']]})
        got = M.add_issue_tag(self.st, self.c, 'new tag')       # by name, created on the fly
        self.assertEqual(got['name'], 'new tag')
        self.assertEqual(M.add_issue_tag(self.st, self.c, 'new tag')['id'], got['id'])

    def test_tag_name_race_is_a_conflict(self):
        M.create_tag(self.st, 'frontend')
        real = M.tag_by_name
        M.tag_by_name = lambda st, name: None          # the other writer inserted between our check and our insert
        try:
            with self.assertRaises(M.Conflict):
                M.create_tag(self.st, 'frontend')
            t = M.create_tag(self.st, 'backend')
            with self.assertRaises(M.Conflict):
                M.update_tag(self.st, t['id'], name='frontend')
        finally:
            M.tag_by_name = real

    def test_relations_keep_inverse(self):
        r = M.create_relation(self.st, self.a, 'blocks', self.b)
        rel = M.meta_maps(self.st)['relations']
        self.assertEqual(rel[self.a], [{'id': r['id'], 'type': 'blocks', 'issue_id': self.b}])
        self.assertEqual(rel[self.b][0]['type'], 'blocked_by')
        self.assertEqual(rel[self.b][0]['issue_id'], self.a)
        self.assertEqual(M.create_relation(self.st, self.a, 'blocks', self.b)['id'], r['id'])     # idempotent
        self.assertEqual(M.create_relation(self.st, self.b, 'blocked_by', self.a)['id'],
                         rel[self.b][0]['id'])                                               # same pair
        d = M.create_relation(self.st, self.a, 'duplicate', self.c)
        self.assertEqual(M.meta_maps(self.st)['relations'][self.c][0]['type'], 'duplicate')
        # deleting either side removes both
        M.delete_relation(self.st, rel[self.b][0]['id'])
        rel = M.meta_maps(self.st)['relations']
        self.assertEqual([x['type'] for x in rel[self.a]], ['duplicate'])
        self.assertNotIn(self.b, rel)
        M.delete_relation(self.st, d['id'])
        self.assertEqual(M.meta_maps(self.st)['relations'], {})
        with self.assertRaises(ValueError):
            M.create_relation(self.st, self.a, 'parent', self.b)
        with self.assertRaises(ValueError):
            M.create_relation(self.st, self.a, 'related', self.a)
        with self.assertRaises(Missing):
            M.delete_relation(self.st, 'rl_nope')


if __name__ == '__main__':
    unittest.main()
