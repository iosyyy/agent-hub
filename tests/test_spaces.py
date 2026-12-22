"""Spaces (Jira-style projects) and per-space task numbers, plus parents from the spawn tree (store v5):
space by edited files vs cwd, worktree folding (removed ones too), mapping globs, unique auto keys, numbers that survive
rescans and moves (old number kept as an alias), API shapes, settings, search by ID, migration."""
import http.client
import json
import os
import sqlite3
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import board, config  # noqa: E402
from agent_hub import doc_scan as S  # noqa: E402
from agent_hub import issue_meta as M  # noqa: E402
from agent_hub import spaces as SP  # noqa: E402
from agent_hub import store as ST  # noqa: E402
from agent_hub.model import SessionRecord  # noqa: E402
from agent_hub.search import Index  # noqa: E402
from agent_hub.store import Store  # noqa: E402

from .test_legacy_fixture import free_ports  # noqa: E402

T0 = 1797600000.0


def write(p, text):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w', encoding='utf-8') as f:
        f.write(text)
    return p


def iso(ts):
    return time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(ts))


def tool(sid, name, path, ts, cwd):
    return json.dumps({'type': 'assistant', 'timestamp': iso(ts), 'cwd': cwd, 'sessionId': sid,
                       'message': {'model': 'claude-opus-5-5', 'role': 'assistant', 'content': [
                           {'type': 'tool_use', 'id': 'x', 'name': name, 'input': {'file_path': path}}]}})


def rec(nid, title, cwd='', parent='', last=T0, source='claude-cli', branch=''):
    return SessionRecord(source=source, native_id=nid, title=title, cwd=cwd, last_at=last, parent_native_id=parent,
                         state='idle', branch=branch)


class Machine:
    """Repos: shop-app (main + a linked worktree + a removed worktree), hubtool, gardenplan-replica, and a plain dir."""

    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = self.t = os.path.realpath(self.tmp.name)
        self.code = os.path.join(t, 'code')
        self.shop = self.repo('shop-app')
        self.hub = self.repo('hubtool')
        self.garden = self.repo('gardenplan-replica')
        self.wt = os.path.join(t, 'wts', 'shop-feature')
        os.makedirs(os.path.join(self.shop, '.git', 'worktrees', 'shop-feature'))
        write(os.path.join(self.wt, '.git'), f'gitdir: {self.shop}/.git/worktrees/shop-feature\n')
        self.gone = os.path.join(t, 'code', 'hubtool-wt', 'spaces')        # a removed linked worktree of hubtool
        self.plain = os.path.join(t, 'scratch')
        os.makedirs(self.plain)
        self.data = os.path.join(t, 'data')
        self.projects = os.path.join(t, 'projects')
        self.cfg = {'data_dir': self.data, 'ticket_prefixes': ['SHOP'], 'ports': {'content': 18801},
                    'paths': {'desktop_sessions': os.path.join(t, 'none'), 'claude_projects': self.projects,
                              'codex_sessions': os.path.join(t, 'none'),
                              'antigravity': os.path.join(t, 'none')},
                    'docs': {'roots': []},
                    'spaces': [{'key': 'SHOP', 'name': 'Shop', 'repos': [os.path.join(self.code, 'shop-*')]},
                               {'key': 'HUB', 'name': 'Agent Hub', 'color': '#6cc3e0',
                                'repos': [os.path.join(self.code, 'hubtool*')]}]}
        self.store = Store(os.path.join(self.data, 'hub.db'))

    def repo(self, name):
        p = os.path.join(self.code, name)
        os.makedirs(os.path.join(p, '.git'))
        return p

    def transcript(self, sid, lines):
        return write(os.path.join(self.projects, '-x', sid + '.jsonl'), '\n'.join(lines) + '\n')

    def build(self, records):
        return board.build(self.cfg, store=self.store, block_prs=None, records=records, health=[])

    def close(self):
        self.store.close()
        self.tmp.cleanup()


class Keys(unittest.TestCase):
    def test_auto_keys(self):
        self.assertEqual(SP.auto_key('gardenplan-replica', set()), 'GARDEN')
        self.assertEqual(SP.auto_key('gardenplan-two', {'GARDEN'}), 'GARDEN2')
        self.assertEqual(SP.auto_key('go-kit', set()), 'GK')
        self.assertEqual(SP.auto_key('misc', set()), 'MISC2')
        self.assertEqual(SP.auto_key('abc', set()), 'ABC')

    def test_validate(self):
        ok = SP.validate([{'key': 'lab', 'name': 'Labs', 'repos': ['~/code/labs/*']}])
        self.assertEqual(ok, [{'key': 'LAB', 'name': 'Labs', 'repos': ['~/code/labs/*']}])
        for bad in ([{'key': 'MISC', 'name': 'x', 'repos': []}], [{'key': 'A', 'name': 'x', 'repos': []}],
                    [{'key': 'AB', 'name': 'x', 'repos': ['rel/path']}], [{'key': 'AB', 'name': '', 'repos': []}],
                    [{'key': 'AB', 'name': 'x', 'repos': []}, {'key': 'ab', 'name': 'y', 'repos': []}],
                    [{'key': 'AB', 'name': 'x', 'repos': [], 'color': 'red'}], {'key': 'AB'}):
            with self.assertRaises(ValueError):
                SP.validate(bad)


class Mapping(unittest.TestCase):
    def setUp(self):
        self.m = Machine()

    def tearDown(self):
        self.m.close()

    def test_globs_auto_and_stable(self):
        mp = SP.Mapper(self.m.cfg, self.m.store)
        self.assertEqual(mp.key(self.m.shop), 'SHOP')
        self.assertEqual(mp.key(self.m.hub), 'HUB')
        self.assertEqual(mp.key(self.m.garden), 'GARDEN')
        self.assertEqual(mp.key('shop-web'), 'SHOP')             # a bare repo name (hand-made task)
        mp.save()
        other = os.path.join(self.m.code, 'gardenplan-mirror')
        mp2 = SP.Mapper(self.m.cfg, self.m.store)
        self.assertEqual(mp2.key(other), 'GARDEN2')
        self.assertEqual(mp2.key(self.m.garden), 'GARDEN')         # remembered, never renamed
        copy = os.path.join(os.path.expanduser('~/.codex/worktrees'), 'abc', 'shop-web')   # a Codex workspace copy
        self.assertEqual(mp2.key(copy), 'SHOP')
        self.assertEqual(SP.configured({}), [])                      # no spaces configured by default

    def test_repo_of_file_folds_worktrees(self):
        cache, known = {}, {'hubtool': self.m.hub}
        self.assertEqual(SP.repo_of_file(os.path.join(self.m.wt, 'src', 'a.py'), cache, known), self.m.shop)
        gone_claude = os.path.join(self.m.shop, '.claude', 'worktrees', 'old', 'x.py')
        self.assertEqual(SP.repo_of_file(gone_claude, cache, known), self.m.shop)
        self.assertEqual(SP.repo_of_file(os.path.join(self.m.gone, 'agent_hub', 'x.py'), cache, known), self.m.hub)
        self.assertIsNone(SP.repo_of_file(os.path.join(self.m.plain, 'x.py'), cache, known))


class FolderOfRepos(unittest.TestCase):
    """A working directory that is no repo but holds a space's repos (glob <folder>/*) belongs to that space; a
    conversation listing several folders lands where they agree."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = os.path.realpath(self.tmp.name)
        self.acme = os.path.join(t, 'code', 'acme')
        self.other = os.path.join(t, 'code', 'other')
        for d in (os.path.join(self.acme, 'shop'), os.path.join(self.acme, 'admin'), os.path.join(self.other, 'tool')):
            write(os.path.join(d, '.git', 'HEAD'), 'ref: refs/heads/main\n')
        os.makedirs(os.path.join(t, 'code', 'loose'))
        self.loose = os.path.join(t, 'code', 'loose')
        self.cfg = {'spaces': [
            {'key': 'ALL', 'name': 'Everything starting with z', 'repos': [os.path.join(t, 'code', '*', 'zed*')]},
            {'key': 'ACME', 'name': 'Acme', 'repos': [self.acme + '/*']},
            {'key': 'TOOL', 'name': 'Tools', 'repos': [os.path.join(self.other, 'tool')]},
            {'key': 'PRE', 'name': 'Prefixed', 'repos': [os.path.join(t, 'code', 'lo*')]},
        ]}
        self.mp = SP.Mapper(self.cfg)

    def tearDown(self):
        self.tmp.cleanup()

    def test_folder_key(self):
        self.assertEqual(self.mp.folder_key(self.acme), 'ACME')
        self.assertEqual(self.mp.folder_key(self.acme + '/'), 'ACME')
        self.assertIsNone(self.mp.folder_key(self.other))         # its glob names one repo, not every repo under it
        self.assertEqual(self.mp.folder_key(self.loose), 'PRE')    # the folder itself matches a glob
        self.assertIsNone(self.mp.folder_key(os.path.dirname(self.acme)))   # a parent glob with a wildcard: no
        self.assertIsNone(self.mp.folder_key(''))
        self.assertIsNone(self.mp.folder_key('relative/dir'))

    def test_dir_space_prefers_the_repo(self):
        self.assertEqual(SP.dir_space(os.path.join(self.acme, 'shop'), self.mp), 'ACME')
        self.assertEqual(SP.dir_space(self.acme, self.mp), 'ACME')
        self.assertEqual(SP.dir_space(os.path.join(self.other, 'tool'), self.mp), 'TOOL')
        self.assertIsNone(SP.dir_space(os.path.join(os.path.dirname(self.acme), 'nowhere'), self.mp))
        self.assertFalse(self.mp.dirty)                            # a plain folder never gets an auto space

    def test_several_folders_vote(self):
        shop, admin, tool = (os.path.join(self.acme, 'shop'), os.path.join(self.acme, 'admin'),
                             os.path.join(self.other, 'tool'))
        self.assertEqual(SP.workspace_space({'cwd': tool, 'dirs': [tool, shop, admin]}, self.mp), 'ACME')
        self.assertEqual(SP.workspace_space({'cwd': tool, 'dirs': [tool, shop]}, self.mp), 'TOOL')   # a tie: first
        self.assertEqual(SP.workspace_space({'cwd': self.acme}, self.mp), 'ACME')
        self.assertIsNone(SP.workspace_space({'cwd': ''}, self.mp))

    def test_issue_space_uses_the_folder(self):
        k, ev = SP.issue_space({'workspaces': [{'source': 'antigravity', 'native_id': 'x', 'cwd': self.acme}]}, {},
                               self.mp, ['ACME'])
        self.assertEqual(k, 'ACME')
        self.assertTrue(ev)


class Detection(unittest.TestCase):
    def setUp(self):
        self.m = Machine()
        m = self.m
        # a session started in the shop repo that edits hubtool files (directly and in a removed hubtool worktree)
        m.transcript('aaaa', [tool('aaaa', 'Edit', os.path.join(m.hub, 'a.py'), T0 - 50, m.shop),
                              tool('aaaa', 'Write', os.path.join(m.hub, 'b.md'), T0 - 40, m.shop),
                              tool('aaaa', 'Edit', os.path.join(m.gone, 'c.py'), T0 - 30, m.shop),
                              tool('aaaa', 'Edit', os.path.join(m.shop, 'd.py'), T0 - 20, m.shop),
                              tool('aaaa', 'Read', os.path.join(m.shop, 'e.py'), T0 - 10, m.shop)])
        S.refresh(m.cfg, m.store, now=T0)

    def tearDown(self):
        self.m.close()

    def test_space_by_edits_beats_cwd(self):
        m = self.m
        rows = {(r['key'], r['repo']): r['n'] for r in m.store.db.execute('SELECT key, repo, n FROM session_edit')}
        self.assertEqual(rows, {('claude-cli:aaaa', m.hub): 3, ('claude-cli:aaaa', m.shop): 1})
        b = m.build([rec('aaaa', 'Build the board', cwd=m.shop), rec('bbbb', 'Just looking around in shop', cwd=m.wt, last=T0 - 5),
                     rec('cccc', 'Just chatting', cwd=m.plain, last=T0 - 6),
                     rec('dddd', 'Garden', cwd=os.path.join(m.garden, 'src'), last=T0 - 7)])
        by = {i['title']: i for i in b['issues']}
        self.assertEqual(by['Build the board']['space'], 'HUB')
        self.assertIn('changed files', by['Build the board']['space_evidence'])
        self.assertEqual(by['Just looking around in shop']['space'], 'SHOP')          # cwd fallback, worktree folded
        self.assertEqual(by['Just chatting']['space'], 'MISC')
        self.assertEqual(by['Garden']['space'], 'GARDEN')
        self.assertEqual({i['seq'] for i in b['issues']}, {1})
        self.assertEqual([(s['key'], s['issue_count']) for s in b['spaces']],
                         [('SHOP', 1), ('HUB', 1), ('GARDEN', 1), ('MISC', 1)])
        self.assertEqual(set(b['spaces'][0]), {'key', 'name', 'color', 'logo', 'issue_count', 'waiting', 'running'})

    def test_incremental_scan_counts_once(self):
        m = self.m
        S.refresh(m.cfg, m.store, now=T0 + 1)          # unchanged transcript: nothing added
        n = m.store.db.execute('SELECT SUM(n) FROM edit_file').fetchone()[0]
        self.assertEqual(n, 4)
        with open(os.path.join(m.projects, '-x', 'aaaa.jsonl'), 'a') as f:
            f.write(tool('aaaa', 'Edit', os.path.join(m.hub, 'z.py'), T0, m.shop) + '\n')
        S.refresh(m.cfg, m.store, now=T0 + 2)
        self.assertEqual(m.store.db.execute('SELECT SUM(n) FROM edit_file').fetchone()[0], 5)


class RequirementSpace(unittest.TestCase):
    """A requirement sits where its tasks changed files; a task known only by its working folder does not outvote that."""

    def setUp(self):
        self.m = Machine()
        m = self.m
        # the coordinator conversation: started in the shop repo, all its changes are in hubtool
        m.transcript('coord', [tool('coord', 'Edit', os.path.join(m.hub, f'f{n}.py'), T0 - 100 + n, m.shop)
                               for n in range(6)])
        S.refresh(m.cfg, m.store, now=T0)

    def tearDown(self):
        self.m.close()

    def build_in_one_requirement(self, recs):
        m = self.m
        pid = m.store.create_project('Board redesign')
        b = m.build(recs)
        for i in b['issues']:
            m.store.set_issue_project(i['id'], pid)
        b = m.build(recs)
        return b, next(p for p in b['projects'] if p['id'] == pid)

    def test_changed_files_outvote_a_working_folder(self):
        m = self.m
        # one task per space: 6 changed files in HUB against a conversation that only ran in a shop folder.
        # SHOP is the first configured space, so a plain count of tasks (1 : 1) used to go to SHOP.
        b, p = self.build_in_one_requirement([rec('coord', 'Coordinate the redesign', cwd=m.shop),
                                              rec('helper', 'Helper run', cwd=m.wt, last=T0 - 5)])
        by = {i['title']: i for i in b['issues']}
        self.assertEqual((by['Coordinate the redesign']['space'], by['Helper run']['space']), ('HUB', 'SHOP'))
        self.assertEqual(p['space'], 'HUB')

    def test_even_several_folder_only_tasks_do_not_outvote_changed_files(self):
        m = self.m
        b, p = self.build_in_one_requirement([rec('coord', 'Coordinate the redesign', cwd=m.shop),
                                              rec('h1', 'Helper one', cwd=m.wt, last=T0 - 5),
                                              rec('h2', 'Helper two', cwd=m.shop, last=T0 - 6)])
        self.assertEqual(p['space'], 'HUB')

    def test_among_tasks_with_changed_files_the_majority_wins_then_the_file_count(self):
        m = self.m
        m.transcript('s1', [tool('s1', 'Edit', os.path.join(m.shop, 'a.py'), T0 - 9, m.shop)])
        m.transcript('s2', [tool('s2', 'Edit', os.path.join(m.shop, 'b.py'), T0 - 8, m.shop)])
        S.refresh(m.cfg, m.store, now=T0 + 1)
        recs = [rec('coord', 'Coordinate the redesign', cwd=m.shop), rec('s1', 'Shop one', cwd=m.shop, last=T0 - 5),
                rec('s2', 'Shop two', cwd=m.shop, last=T0 - 6)]
        b, p = self.build_in_one_requirement(recs)
        self.assertEqual(p['space'], 'SHOP')                    # two tasks changed shop files, one changed hubtool
        b, p2 = self.build_in_one_requirement(recs[:2])
        self.assertEqual(p2['space'], 'HUB')                    # one task each: 6 changed files against 1

    def test_without_changed_files_the_working_folders_decide(self):
        m = self.m
        b, p = self.build_in_one_requirement([rec('x1', 'Look at hubtool', cwd=m.hub),
                                              rec('x2', 'Look again', cwd=m.hub, last=T0 - 5),
                                              rec('x3', 'Look at shop', cwd=m.shop, last=T0 - 6)])
        self.assertEqual(p['space'], 'HUB')


class Numbers(unittest.TestCase):
    def setUp(self):
        self.m = Machine()

    def tearDown(self):
        self.m.close()

    def test_backfill_order_stability_move_and_alias(self):
        m = self.m
        recs = [rec('s1', 'Alpha', cwd=m.shop, last=T0 - 1), rec('s2', 'Beta', cwd=m.shop, last=T0 - 2),
                rec('h1', 'Gamma', cwd=m.hub, last=T0 - 3)]
        for nid, at in (('s1', 30), ('s2', 10), ('h1', 20)):     # created_at decides the backfill order
            m.store.db.execute('INSERT INTO issue(id, title, created_at) VALUES (?,?,?)', ('i_' + nid, nid, T0 - at))
        b = m.build(recs)
        ids = {i['title']: SP.display_id(i) for i in b['issues']}
        self.assertEqual(ids, {'Alpha': 'SHOP-2', 'Beta': 'SHOP-1', 'Gamma': 'HUB-1'})
        b = m.build(recs + [rec('s3', 'Delta', cwd=m.shop, last=T0)])
        ids = {i['title']: SP.display_id(i) for i in b['issues']}
        self.assertEqual(ids, {'Alpha': 'SHOP-2', 'Beta': 'SHOP-1', 'Gamma': 'HUB-1', 'Delta': 'SHOP-3'})
        # Created (the task page): when the board first numbered the task, kept on later builds; a stored row's own
        # created_at wins
        ding = next(i for i in b['issues'] if i['title'] == 'Delta')
        self.assertIsInstance(ding['created_at'], float)
        m.store.db.execute('INSERT OR IGNORE INTO issue(id) VALUES (?)', (ding['id'],))
        m.store.db.execute('UPDATE issue SET created_at=? WHERE id=?', (T0 - 99, ding['id']))
        again = {i['title']: i for i in m.build(recs + [rec('s3', 'Delta', cwd=m.shop, last=T0)])['issues']}
        self.assertEqual(again['Delta']['created_at'], T0 - 99)
        self.assertEqual(again['Gamma']['created_at'], next(i for i in b['issues'] if i['title'] == 'Gamma')['created_at'])
        # Beta moves to HUB (its session now runs in hubtool): new number there, the old one stays an alias
        recs[1] = rec('s2', 'Beta', cwd=m.hub, last=T0 - 2)
        b = m.build(recs + [rec('s3', 'Delta', cwd=m.shop, last=T0)])
        yi = next(i for i in b['issues'] if i['title'] == 'Beta')
        self.assertEqual((SP.display_id(yi), yi['space_aliases']), ('HUB-2', ['SHOP-1']))
        self.assertEqual(SP.display_id(next(i for i in b['issues'] if i['title'] == 'Delta')), 'SHOP-3')
        idx = Index(m.store, m.cfg)
        idx.rebuild(b)
        self.assertEqual(idx.query('shop-1')[0]['id'], yi['id'])         # an alias finds it
        self.assertEqual(idx.query('HUB-2')[0]['id'], yi['id'])
        self.assertEqual(idx.query('HUB-2')[0]['hit'], 'HUB-2')
        # and back: the old number is reused, no new one
        recs[1] = rec('s2', 'Beta', cwd=m.shop, last=T0 - 2)
        b = m.build(recs)
        yi = next(i for i in b['issues'] if i['title'] == 'Beta')
        self.assertEqual((SP.display_id(yi), yi['space_aliases']), ('SHOP-1', ['HUB-2']))
        self.assertEqual(m.store.db.execute("SELECT MAX(seq) FROM issue_seq WHERE space='SHOP'").fetchone()[0], 3)

    def test_hand_made_by_repo_name_then_requirement(self):
        m = self.m
        a = m.store.create_issue('Hand-made: repo name', repo='hubtool')
        pid = m.store.create_project('A requirement')
        m.store.create_issue('Hand-made: follows the requirement', project_id=pid)
        m.store.create_issue('Hand-made: nothing')
        b = m.build([rec('s1', 'Alpha', cwd=m.shop)])
        # Alpha is put in the requirement by hand so the requirement gets a space
        m.store.set_issue_project(next(i['id'] for i in b['issues'] if i['title'] == 'Alpha'), pid)
        b = m.build([rec('s1', 'Alpha', cwd=m.shop)])
        by = {i['title']: i for i in b['issues']}
        self.assertEqual(by['Hand-made: repo name']['space'], 'HUB')
        self.assertEqual(by['Hand-made: follows the requirement']['space'], 'SHOP')
        self.assertEqual(by['Hand-made: nothing']['space'], 'MISC')
        self.assertEqual(next(p for p in b['projects'] if p['id'] == pid)['space'], 'SHOP')
        self.assertTrue(a)


class Parents(unittest.TestCase):
    def setUp(self):
        self.m = Machine()
        m = self.m
        # coordinator -> errand (unrelated child: its own task) -> sub-errand
        self.recs = [rec('root', 'Coordinate', cwd=m.shop, last=T0 - 3), rec('kid', 'Branch A', cwd=m.hub, parent='root', last=T0 - 2),
                     rec('grand', 'Branch of branch A', cwd=m.hub, parent='kid', last=T0 - 1)]

    def tearDown(self):
        self.m.close()

    def ids(self, b):
        return {i['title']: i for i in b['issues']}

    def test_auto_parent_override_clear_and_no_cycle(self):
        m = self.m
        by = self.ids(m.build(self.recs))
        root, kid, grand = by['Coordinate'], by['Branch A'], by['Branch of branch A']
        self.assertEqual((kid['parent_id'], grand['parent_id'], root['parent_id']), (root['id'], kid['id'], None))
        self.assertEqual((root['children'], kid['children']), ([kid['id']], [grand['id']]))
        self.assertEqual(kid['space'], 'HUB')                    # children keep their own space
        # manual parent wins
        M.set_parent(m.store, grand['id'], root['id'])
        by = self.ids(m.build(self.recs))
        self.assertEqual(by['Branch of branch A']['parent_id'], root['id'])
        self.assertEqual(sorted(by['Coordinate']['children']), sorted([kid['id'], grand['id']]))
        # manual clear sticks across rebuilds
        M.set_parent(m.store, kid['id'], None)
        for _ in range(2):
            by = self.ids(m.build(self.recs))
            self.assertIsNone(by['Branch A']['parent_id'])
        self.assertEqual(by['Coordinate']['children'], [grand['id']])
        # a manual parent that would close a loop with an auto edge drops the auto edge, never loops
        M.set_parent(m.store, grand['id'], None)
        M.set_parent(m.store, kid['id'], None)
        by = self.ids(m.build(self.recs))
        self.assertIsNone(by['Branch of branch A']['parent_id'])
        m.store.db.execute('UPDATE issue SET parent_manual=NULL WHERE id=?', (grand['id'],))   # back to automatic
        M.set_parent(m.store, kid['id'], grand['id'])           # kid under grand by hand; grand's auto parent is kid
        by = self.ids(m.build(self.recs))
        self.assertEqual(by['Branch A']['parent_id'], grand['id'])
        self.assertIsNone(by['Branch of branch A']['parent_id'])

    def test_effective_parents(self):
        par = board.effective_parents({'a': 'b'}, {'a', 'c'}, {'a': 'x', 'b': 'a', 'c': 'd', 'e': 'f', 'g': 'h'},
                                      {'a', 'b', 'c', 'd', 'e', 'g', 'h'})
        self.assertEqual(par, {'a': 'b', 'g': 'h'})     # b -> a would loop; c cleared by hand; f not on the board


class Migration(unittest.TestCase):
    def test_v4_upgrades(self):
        with tempfile.TemporaryDirectory() as t:
            p = os.path.join(t, 'hub.db')
            db = sqlite3.connect(p, isolation_level=None)
            for i, step in enumerate(ST.SCHEMA[:4]):
                if callable(step):
                    step(db)
                else:
                    for stmt in [x for x in step.split(';') if x.strip()]:
                        db.execute(stmt)
                db.execute(f'PRAGMA user_version={i + 1}')
            db.execute("INSERT INTO issue(id, title, parent_id) VALUES ('i_a', 'a', 'i_b'), ('i_b', 'b', NULL)")
            db.execute("INSERT INTO transcript_scan(file, size, mtime, offset, meta) VALUES ('f', 1, 1, 1, '{}')")
            db.close()
            st = Store(p)
            try:
                self.assertEqual(st.version(), len(ST.SCHEMA))
                rows = {r['id']: r['parent_manual'] for r in st.db.execute('SELECT id, parent_manual FROM issue')}
                self.assertEqual(rows, {'i_a': 1, 'i_b': None})
                self.assertEqual(st.db.execute('SELECT COUNT(*) FROM transcript_scan').fetchone()[0], 0)
                tables = {r[0] for r in st.db.execute("SELECT name FROM sqlite_master")}
                self.assertTrue({'edit_file', 'session_edit', 'issue_seq', 'issue_space'} <= tables)
            finally:
                st.close()


ENV_KEYS = ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')


class Http(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.saved = {k: os.environ.get(k) for k in ENV_KEYS}
        cls.m = Machine()
        cfg = {k: v for k, v in cls.m.cfg.items() if k not in ('data_dir', 'ports')}
        cfg['discovery'] = {'sources': {'desktop': False, 'claude_cli': False, 'codex': False, 'manual': False,
                                        'progress_dirs': False, 'hub_runs': False}}
        cfg['repos'] = {'hubtool': {'short': 'hubtool', 'path': cls.m.hub}}
        write(os.path.join(cls.m.data, 'config.json'), json.dumps(cfg))
        cls.app, cls.content = free_ports(2)
        os.environ.update(AGENT_HUB_DATA=cls.m.data, AGENT_HUB_PORT=str(cls.app),
                          AGENT_HUB_CONTENT_PORT=str(cls.content))
        config.reset()
        board.set_pr_fetcher(lambda u: None)
        from agent_hub.server import writes as W
        from agent_hub.server.run import make_servers
        cls.W = W
        cls.servers = make_servers(config.get())
        for s in cls.servers:
            threading.Thread(target=s.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        for s in cls.servers:
            s.shutdown()
            s.server_close()
        board.set_pr_fetcher(board.gh_fetch_pr)
        for k, v in cls.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        config.reset()
        cls.W.invalidate()
        cls.m.close()

    @classmethod
    def req(cls, method, path, body=None, header=True):
        h = {'Host': f'127.0.0.1:{cls.app}', 'Content-Type': 'application/json'}
        if header and method != 'GET':
            h['X-Agent-Hub'] = '1'
        c = http.client.HTTPConnection('127.0.0.1', cls.app, timeout=10)
        c.request(method, path, body=json.dumps(body).encode() if body is not None else None, headers=h)
        r = c.getresponse()
        b = json.loads(r.read() or b'null')
        c.close()
        return r.status, b

    def test_settings_board_docs_and_search(self):
        st, s = self.req('GET', '/api/v2/settings/spaces')
        self.assertEqual(st, 200)
        self.assertEqual(set(s), {'spaces', 'auto', 'misc', 'defaults', 'is_default'})
        self.assertEqual([x['key'] for x in s['spaces']], ['SHOP', 'HUB'])
        self.assertFalse(s['is_default'])
        body = {'spaces': [{'key': 'HUB', 'name': 'Agent Hub', 'repos': [os.path.join(self.m.code, 'hubtool*')]},
                           {'key': 'LAB', 'name': 'Labs', 'repos': ['~/code/labs/*']}]}
        self.assertEqual(self.req('PUT', '/api/v2/settings/spaces', body, header=False)[0], 403)
        self.assertEqual(self.req('PUT', '/api/v2/settings/spaces', {'spaces': [{'key': 'MISC'}]})[0], 400)
        self.assertEqual(self.req('PUT', '/api/v2/settings/spaces', {})[0], 400)
        st, r = self.req('PUT', '/api/v2/settings/spaces', body)
        self.assertEqual((st, r['ok'], [x['key'] for x in r['spaces']]), (200, True, ['HUB', 'LAB']))
        self.assertEqual([x['key'] for x in self.req('GET', '/api/v2/settings/spaces')[1]['spaces']], ['HUB', 'LAB'])
        iid = self.req('POST', '/api/v2/issues', {'title': 'Number search', 'repo': 'hubtool'})[1]['issue_id']
        st, b = self.req('GET', '/api/v2/board')
        i = next(x for x in b['issues'] if x['id'] == iid)
        self.assertEqual((i['space'], i['seq']), ('HUB', 1))
        self.assertEqual([x['key'] for x in b['spaces']], ['HUB', 'LAB'])
        st, j = self.req('GET', '/api/v2/search?q=HUB-1')
        self.assertEqual(j['results'][0]['id'], iid)
        st, tree = self.req('GET', '/api/v2/docs')
        self.assertIn('spaces', tree)
        self.assertTrue(all('space' in g for g in tree['groups']))
