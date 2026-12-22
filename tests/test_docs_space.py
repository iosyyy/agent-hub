"""Docs space (design D1): discovery in place, type rules, authors from transcripts, requirement order, root safety,
the blog, the store migration, and the HTTP shapes (docs/api-v2.md "Docs space")."""
import http.client
import json
import os
import sqlite3
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import board, config  # noqa: E402
from agent_hub import doc_api as A
from agent_hub import doc_scan as S
from agent_hub import docs as D
from agent_hub import store as ST
from agent_hub.store import Store  # noqa: E402

from .test_legacy_fixture import free_ports  # noqa: E402

CLI = '0c0c0c0c-1111-4111-8111-111111111111'        # Desktop session's CLI id
CLI2 = '0d0d0d0d-2222-4222-8222-222222222222'       # a plain CLI session
LOCAL = 'local_0a0a0a0a-0000-4000-8000-000000000001'
CODEX = '01a30000-0000-7000-8000-00000000c0de'
T0 = 1797600000.0


def iso(ts):
    return time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(ts))


def write(p, text, mode='w'):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, mode, encoding='utf-8') as f:
        f.write(text)
    return p


def tool_line(sid, name, path, ts, cwd, model='claude-opus-5-5'):
    return json.dumps({'type': 'assistant', 'timestamp': iso(ts), 'cwd': cwd, 'sessionId': sid,
                       'message': {'model': model, 'role': 'assistant', 'content': [
                           {'type': 'text', 'text': 'never read'},
                           {'type': 'tool_use', 'id': 'x', 'name': name, 'input': {'file_path': path, 'content': 'body'}}]}})


class World:
    """A temp machine: roots, a git repo with docs/ and a worktree copy, a progress dir, transcripts, Desktop."""

    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = self.t = os.path.realpath(self.tmp.name)
        self.data = os.path.join(t, 'data')
        self.reports = os.path.join(t, 'reports')
        self.repo = os.path.join(t, 'code', 'app')
        self.wt = os.path.join(self.repo, '.claude', 'worktrees', 'w1')
        self.prog = os.path.join(t, 'code', 'app-live', '.live-progress')
        os.makedirs(os.path.join(self.repo, '.git'))
        write(os.path.join(self.wt, '.git'), f'gitdir: {self.repo}/.git/worktrees/w1\n')
        self.spec = write(os.path.join(self.repo, 'docs', 'specs', 'ACME-7-login.md'),
                          '---\ntitle: Login spec\n---\n# Ignored heading\n\nbody trigramword\n')
        write(os.path.join(self.wt, 'docs', 'specs', 'copy.md'), '# worktree copy\n')
        self.design = write(os.path.join(self.repo, 'design', 'board.dc.html'), '<title>Board</title><h1>B</h1>')
        self.merged = write(os.path.join(self.repo, 'docs', 'merged.md'), '# Merged into main\n')   # written in a worktree
        self.meeting = write(os.path.join(self.reports, '2026-12-18-meeting-hub.md'),
                             '# Meeting minutes · Hub\n\nThree seats.\n\n## Conclusion\n\n1. **Use D1**, blog later.\n2. Other\n')
        self.seat = write(os.path.join(self.reports, '2026-12-18-hub-meeting', 'r1-opus.md'), '# R1\n\nopinion\n')
        self.codexrev = write(os.path.join(self.reports, '2026-12-03-codex-review.md'), '# Codex says\n')
        self.prd = write(os.path.join(self.reports, 'catalog-prd.html'), '<title>Catalog PRD</title>')
        self.report = write(os.path.join(self.reports, 'notes.txt'), 'weekly report\nsecond line')
        self.dup = write(os.path.join(self.reports, 'dup-of-spec.md'),
                         '---\ntitle: Login spec\n---\n# Ignored heading\n\nbody trigramword\n')
        write(os.path.join(self.reports, '.secret.md'), 'dot file')
        write(os.path.join(self.reports, 'node_modules', 'x.md'), 'skipped')
        write(os.path.join(self.reports, 'plans', 'p.md'), '# Plan\n')
        write(os.path.join(self.prog, 'progress.jsonl'), '{"step":"a","status":"PASS"}\n')
        write(os.path.join(self.prog, 'config.json'), '{"title": "Home page build"}')
        self.prog_index = write(os.path.join(self.prog, 'index.html'), '<title>Live progress</title>template')
        write(os.path.join(self.data, 'registry.json'), json.dumps([{'id': 'pg', 'dir': self.prog}]))
        # outside every root, reachable only through a symlink planted in a root
        self.outside = write(os.path.join(t, 'private', 'secret.html'), '<b>secret</b>')
        os.symlink(self.outside, os.path.join(self.reports, 'link.html'))
        os.symlink(os.path.join(t, 'private'), os.path.join(self.reports, 'linkdir'))
        # transcripts
        self.projects = os.path.join(t, 'projects')
        self.main_tx = write(os.path.join(self.projects, '-code-app', CLI + '.jsonl'), '\n'.join([
            json.dumps({'type': 'user', 'cwd': self.repo, 'sessionId': CLI, 'message': {'content': 'secret text'}}),
            tool_line(CLI, 'Write', self.spec, T0 - 7200, self.repo),
            tool_line(CLI, 'Read', 'docs/specs/ACME-7-login.md', T0 - 7100, self.repo),
            json.dumps({'type': 'pr-link', 'prUrl': 'https://github.com/o/app/pull/12', 'timestamp': iso(T0 - 7000)}),
        ]) + '\n')
        write(os.path.join(self.projects, '-code-app', CLI, 'subagents', 'agent-1.jsonl'),
              tool_line('sub', 'Edit', self.design, T0 - 3600, self.repo) + '\n')
        self.cli_tx = write(os.path.join(self.projects, '-x', CLI2 + '.jsonl'), '\n'.join([
            json.dumps({'type': 'custom-title', 'customTitle': 'Report written from the CLI'}),
            tool_line(CLI2, 'Write', self.meeting, T0 - 1800, self.t, model='claude-sonnet-5-5'),
            tool_line(CLI2, 'Read', self.spec, T0 - 1700, self.t),
            tool_line(CLI2, 'Write', os.path.join(self.t, 'x.py'), T0 - 1600, self.t),     # not a doc file
            tool_line(CLI2, 'Write', os.path.join(self.repo, '.claude', 'worktrees', 'gone', 'docs', 'merged.md'),
                      T0 - 1500, self.t),                                                   # worktree since removed
        ]) + '\n')
        self.codex = os.path.join(t, 'codex')
        patch = '*** Begin Patch\n*** Add File: reports/notes.txt\n+weekly report\n*** End Patch'
        write(os.path.join(self.codex, '2026', '12', '18', f'rollout-2026-12-18T10-00-00-{CODEX}.jsonl'), '\n'.join([
            json.dumps({'type': 'session_meta', 'payload': {'id': CODEX, 'cwd': self.t, 'model': 'gpt-6.3-astra'}}),
            json.dumps({'timestamp': iso(T0 - 900), 'type': 'response_item', 'payload': {
                'type': 'custom_tool_call', 'name': 'exec', 'input': 'text(await tools.apply_patch(`' + patch + '`))'}}),
        ]) + '\n')
        self.desktop = os.path.join(t, 'desktop')
        write(os.path.join(self.desktop, 'acct', 'org', LOCAL + '.json'), json.dumps({
            'sessionId': LOCAL, 'cliSessionId': CLI, 'title': 'Spec written from Desktop', 'model': 'claude-opus-5-5',
            'cwd': self.wt, 'createdAt': T0 * 1000, 'lastActivityAt': T0 * 1000,
            'prs': [{'url': 'https://github.com/o/app/pull/12', 'state': 'MERGED', 'mergedSeenAt': (T0 - 600) * 1000}]}))
        self.cfg = {'data_dir': self.data, 'ticket_prefixes': ['ACME'], 'ports': {'content': 18801},
                    'paths': {'desktop_sessions': self.desktop, 'claude_projects': self.projects,
                              'codex_sessions': self.codex, 'antigravity': self.codex + '-ag'},
                    'docs': {'roots': [self.reports, '@progress', '@repos']}}
        self.store = Store(os.path.join(self.data, 'hub.db'))

    def by_path(self, p):
        r = self.store.db.execute('SELECT * FROM doc_found WHERE path=?', (os.path.realpath(p),)).fetchone()
        return dict(r) if r else None

    def close(self):
        self.store.close()
        self.tmp.cleanup()


class Rules(unittest.TestCase):
    def test_type_rules_in_order(self):
        cases = {'reports/2026-meeting-codex-prd.md': 'meeting', 'reports/codex-prd.md': 'codex_review',
                 'v3-prd/plan.html': 'prd', 'docs/specs/a.md': 'spec', 'docs/plans/b.md': 'spec',
                 'design/x.html': 'design', 'docs/canvas.dc.html': 'design', 'reports/x.md': 'report',
                 'docs/product.md': 'report', 'docs/specsheet.md': 'report'}
        for path, want in cases.items():
            self.assertEqual(S.classify(path), want, path)
        self.assertEqual(S.classify('.live-progress/index.html', True), 'progress')
        self.assertEqual(S.classify('.live-progress/design/x.html', True), 'design')

    def test_titles(self):
        self.assertEqual(S.title_and_text('/a/b.md', '---\ntitle: "Preface"\n---\n# H\n', 'md')[0], 'Preface')
        self.assertEqual(S.title_and_text('/a/b.md', 'intro\n\n## **Sub** title\n', 'md')[0], 'Sub title')
        self.assertEqual(S.title_and_text('/a/b.html', '<title>Document</title><h1>Real title</h1>', 'html')[0], 'Real title')
        self.assertEqual(S.title_and_text('/a/x.dc.html', '<p>none</p>', 'html')[0], 'x')
        t, text = S.title_and_text('/a/b.html', '<title>T</title><script>evil()</script><p>searchable</p>', 'html')
        self.assertEqual(t, 'T')
        self.assertIn('searchable', text)
        self.assertNotIn('evil', text)

    def test_git_repo_maps_worktrees_to_the_main_checkout(self):
        w = World()
        try:
            self.assertEqual(S.git_repo(os.path.join(w.wt, 'docs')), w.repo)
            self.assertEqual(S.git_repo(w.repo + '/docs/specs'), w.repo)
            self.assertIsNone(S.git_repo(w.reports))
        finally:
            w.close()

    def test_markdown_toc_setext_and_rebase(self):
        toc = []
        h = D.md_to_html('Title\n=====\n\n## Two\n\n![i](img/a.png) [l](b.md) [x](https://e.x) [j](javascript:x)', toc)
        self.assertEqual([(t['level'], t['text'], t['anchor']) for t in toc], [(1, 'Title', 'sec-1'), (2, 'Two', 'sec-2')])
        self.assertIn('<h1 id="sec-1">Title</h1>', h)
        self.assertNotIn('javascript', h)
        r = A.rebase(h, 'http://127.0.0.1:18801/d/f_1/')
        self.assertIn('src="http://127.0.0.1:18801/d/f_1/img/a.png"', r)
        self.assertIn('href="http://127.0.0.1:18801/d/f_1/b.md"', r)
        self.assertIn('href="https://e.x"', r)
        self.assertNotIn(' id=', D.md_to_html('# a'))                      # copied docs render as before

    def test_first_conclusion(self):
        md = '# Minutes\n\nSome background.\n\n## Conclusion\n\n1. **Use D1**, [blog](x.md) later.\n2. Other\n'
        self.assertEqual(A.first_conclusion(md, 'md'), 'Use D1, blog later.')
        self.assertEqual(A.first_conclusion('# T\n\nfirst part\nsecond line\n\nthird part', 'md'), 'first part second line')
        h = '<h1>T</h1><p>Preface</p><h2>Decision</h2><p>Ship <b>it</b>.</p><p>later</p>'
        self.assertEqual(A.first_conclusion(h, 'html'), 'Ship it .')


class Scan(unittest.TestCase):
    def setUp(self):
        self.w = World()
        self.stats = S.refresh(self.w.cfg, self.w.store, now=T0)

    def tearDown(self):
        self.w.close()

    def test_finds_in_place_with_types_dedupe_and_skips(self):
        w = self.w
        rows = {r['rel']: dict(r) for r in w.store.db.execute('SELECT * FROM doc_found')}
        self.assertEqual(w.by_path(w.spec)['type'], 'spec')
        self.assertEqual(w.by_path(w.spec)['title'], 'Login spec')
        self.assertEqual(json.loads(w.by_path(w.spec)['keys']), ['ACME-7'])
        self.assertEqual(w.by_path(w.design)['type'], 'design')
        self.assertEqual(w.by_path(w.meeting)['type'], 'meeting')
        self.assertEqual(w.by_path(w.seat)['type'], 'meeting')
        self.assertEqual(w.by_path(w.codexrev)['type'], 'codex_review')
        self.assertEqual(w.by_path(w.prd)['type'], 'prd')
        self.assertEqual(w.by_path(w.report)['type'], 'report')
        self.assertEqual(rows['plans/p.md']['type'], 'spec')
        prog = w.by_path(w.prog_index)
        self.assertEqual((prog['type'], prog['title']), ('progress', 'Home page build'))
        self.assertIsNone(w.by_path(os.path.join(w.reports, '.secret.md')))
        self.assertIsNone(w.by_path(os.path.join(w.reports, 'node_modules', 'x.md')))
        self.assertFalse([r for r in rows if 'worktrees' in r or r == 'specs/copy.md'])
        self.assertIsNone(w.by_path(w.outside))                     # symlink out of the root: not a doc
        # same content: the newer copy folds into the older one
        os.utime(w.spec, (T0 - 9000, T0 - 9000))
        S.refresh(w.cfg, w.store, now=T0 + 1)
        self.assertEqual(w.by_path(w.dup)['dup_of'], w.by_path(w.spec)['id'])
        self.assertIsNone(w.by_path(w.spec)['dup_of'])
        self.assertEqual(w.by_path(w.spec)['id'], S.doc_id(os.path.realpath(w.spec)))

    def test_authors_from_desktop_cli_codex_and_subagents(self):
        w = self.w
        spec = w.by_path(w.spec)
        self.assertEqual((spec['author_session'], spec['author_title'], spec['author_model']),
                         ('desktop:' + LOCAL, 'Spec written from Desktop', 'Opus 5.5'))
        self.assertEqual(json.loads(spec['readers']), ['desktop:' + LOCAL, 'claude-cli:' + CLI2])
        design = w.by_path(w.design)
        self.assertEqual(design['author_session'], 'desktop:' + LOCAL)          # subagent folded into its session
        m = w.by_path(w.meeting)
        self.assertEqual((m['author_session'], m['author_title'], m['author_model']),
                         ('claude-cli:' + CLI2, 'Report written from the CLI', 'Sonnet 5.5'))
        n = w.by_path(w.report)
        self.assertEqual((n['author_session'], n['author_title'], n['author_model']),
                         ('codex:' + CODEX, f'Codex · {os.path.basename(w.t)}', 'gpt-6.3-astra'))
        self.assertIsNone(w.by_path(w.prd)['author_session'])
        self.assertEqual(w.by_path(w.merged)['author_session'], 'claude-cli:' + CLI2)
        self.assertEqual(S.main_checkout_path(os.path.join(w.wt, 'docs', 'x.md')), os.path.join(w.repo, 'docs', 'x.md'))
        self.assertIsNone(S.main_checkout_path(os.path.join(w.repo, 'docs', 'x.md')))
        touched = {r[0] for r in w.store.db.execute('SELECT path FROM doc_touch')}
        self.assertNotIn(os.path.join(w.t, 'x.py'), touched)
        self.assertEqual([tuple(r) for r in w.store.db.execute('SELECT url, session FROM pr_link')],
                         [('https://github.com/o/app/pull/12', 'claude:' + CLI)])
        dump = '\n'.join(str(tuple(r)) for t in ('doc_touch', 'transcript_scan', 'pr_link')
                         for r in w.store.db.execute(f'SELECT * FROM {t}'))
        self.assertNotIn('secret text', dump)
        self.assertNotIn('never read', dump)

    def test_incremental_offsets(self):
        w = self.w
        again = S.refresh(w.cfg, w.store, now=T0 + 5)
        self.assertEqual((again['transcripts']['scanned'], again['files']['read']), (0, 0))
        size = os.path.getsize(w.cli_tx)
        with open(w.cli_tx, 'a', encoding='utf-8') as f:
            f.write(tool_line(CLI2, 'Read', w.prd, T0, w.t) + '\n')
        third = S.refresh(w.cfg, w.store, now=T0 + 10)
        self.assertEqual(third['transcripts']['scanned'], 1)
        self.assertEqual(third['transcripts']['bytes'], os.path.getsize(w.cli_tx) - size)
        self.assertEqual(json.loads(w.by_path(w.prd)['readers']), ['claude-cli:' + CLI2])
        os.remove(w.report)
        S.refresh(w.cfg, w.store, now=T0 + 20)
        self.assertIsNone(w.by_path(w.report))

    def test_roots_tokens_resolve(self):
        w = self.w
        roots = {(r['token'], r['path']) for r in w.store.kv_get('docs.roots_resolved')}
        self.assertEqual(roots, {(w.reports, w.reports), ('@progress', w.prog),
                                 ('@repos', w.repo + '/docs'), ('@repos', w.repo + '/design')})


class Linking(unittest.TestCase):
    def setUp(self):
        self.w = World()
        S.refresh(self.w.cfg, self.w.store, now=T0)
        st = self.w.store
        for pid, key in (('p_ACME-7', 'ACME-7'), ('p_other', ''), ('p_third', '')):
            st.db.execute('INSERT INTO project(id, key, title, created_at) VALUES (?,?,?,?)', (pid, key, pid, T0))
        st.db.execute("INSERT INTO issue(id, title, project_id, created_at) VALUES ('i_a', 'Task A', 'p_other', 0)")
        st.db.execute("INSERT INTO issue(id, title, project_id, created_at) VALUES ('i_b', 'Task B', 'p_third', 0)")
        st.db.execute("INSERT INTO workspace(id, issue_id, source, native_id, snapshot) VALUES "
                      "('w1', 'i_a', 'claude-cli', ?, '{}')", (CLI2,))
        self.board = {'projects': [{'id': 'p_third', 'title': 'three', 'color': '#123'},
                                   {'id': 'p_other', 'title': 'two', 'color': '#456'},
                                   {'id': 'p_ACME-7', 'key': 'ACME-7', 'title': 'Login', 'color': '#789'}],
                      'issues': [{'id': 'i_b', 'title': 'Task B', 'project_id': 'p_third', 'column': 'running',
                                  'workspaces': [{'source': 'desktop', 'native_id': 'local_zz', 'cwd': w_cwd(self.w),
                                                  'worktree': ''}]}]}

    def tearDown(self):
        self.w.close()

    def item(self, path):
        tree = A.tree(self.w.cfg, self.w.store, self.board)
        did = self.w.by_path(path)['id']
        return next(d for g in tree['groups'] for d in g['docs'] if d['id'] == did), tree

    def test_order_manual_ticket_then_no_requirement(self):
        w = self.w
        it, tree = self.item(w.spec)                                   # ticket key in the path
        self.assertEqual((it['project_id'], it['requirement']['how']), ('p_ACME-7', 'ticket'))
        self.assertEqual(it['ref_count'], 1)                            # CLI2 read it -> i_a (its own writer: not counted)
        it, _ = self.item(w.meeting)                # in no repo: it goes with the task whose conversation wrote it
        self.assertEqual((it['project_id'], it['requirement']['how']), ('p_other', 'author'))
        it, _ = self.item(w.design)                 # lying in the working folder of p_third's conversation is no evidence
        self.assertEqual((it['project_id'], it['requirement']['how']), (None, None))
        it, _ = self.item(w.prd)
        self.assertEqual((it['project_id'], it['author']['name']), (None, 'you'))
        self.assertEqual({g['project_id'] for g in tree['groups'] if g['project_id']}, {'p_ACME-7', 'p_other'})
        self.assertEqual({g['title'] for g in tree['groups'] if not g['project_id']}, {'No requirement'})
        # (written by a conversation of the requirement, in a repo of its project: tests/test_doc_attribution.py)
        # manual wins over the ticket, survives a rescan, and can pin to no requirement / be released
        did = w.by_path(w.spec)['id']
        w.store.link_found_doc(did, 'project:p_other')
        S.refresh(w.cfg, w.store, now=T0 + 30)
        it, _ = self.item(w.spec)
        self.assertEqual((it['project_id'], it['requirement']['how']), ('p_other', 'manual'))
        w.store.link_found_doc(did, 'issue:i_b')
        it, _ = self.item(w.spec)
        self.assertEqual((it['project_id'], it['ref_count']), ('p_third', 2))
        w.store.link_found_doc(did, 'inbox')
        self.assertEqual(self.item(w.spec)[0]['project_id'], None)
        w.store.unlink_doc(did)
        self.assertEqual(self.item(w.spec)[0]['project_id'], 'p_ACME-7')

    def test_detail_shape(self):
        w = self.w
        did = w.by_path(w.spec)['id']
        d = A.detail(did, w.cfg, w.store, self.board)
        self.assertEqual(set(d), {'doc', 'body_html', 'frame_url', 'toc', 'linked_issues', 'siblings', 'history',
                                  'copies', 'links', 'types'})
        self.assertIn('trigramword', d['body_html'])
        self.assertEqual(d['toc'][0]['text'], 'Ignored heading')       # front matter title differs: heading kept
        self.assertEqual(d['frame_url'], f'http://127.0.0.1:18801/d/{did}/')
        self.assertEqual(d['linked_issues'], [{'id': 'i_a', 'title': 'Task A', 'column': '', 'project_id': 'p_other',
                                               'how': 'read'}])
        self.assertEqual(d['history'][0]['kind'], 'mtime')            # the fake repo has no commits
        h = A.detail(w.by_path(w.design)['id'], w.cfg, w.store, self.board)
        self.assertIsNone(h['body_html'])
        self.assertEqual(h['toc'], [{'level': 1, 'text': 'B', 'anchor': None}])
        self.assertIsNone(A.detail('f_000000000000', w.cfg, w.store, self.board))


def w_cwd(w):
    return os.path.join(w.repo, 'design')


class RootSafety(unittest.TestCase):
    def setUp(self):
        self.w = World()
        S.refresh(self.w.cfg, self.w.store, now=T0)

    def tearDown(self):
        self.w.close()

    def test_only_files_under_the_roots(self):
        w = self.w
        prog = w.by_path(w.prog_index)['id']
        self.assertEqual(A.content(prog, '', w.cfg, w.store), ('file', w.prog_index))
        self.assertEqual(A.content(prog, 'progress.jsonl', w.cfg, w.store)[0], 'file')
        meet = w.by_path(w.meeting)['id']
        kind, page = A.content(meet, '', w.cfg, w.store)
        self.assertEqual(kind, 'page')
        self.assertIn('<strong>Use D1</strong>', page)
        for rel in ('../private/secret.html', 'link.html', 'linkdir/secret.html', '.secret.md', '../../etc/passwd',
                    '%2e%2e/private/secret.html', '/etc/passwd'):
            res = A.content(meet, rel, w.cfg, w.store)
            self.assertEqual(res[0], 'error', rel)
            self.assertIn(res[1], (403, 404), rel)
        # a root taken out of the config: its docs are no longer served
        w.cfg['docs']['roots'] = ['@progress']
        self.assertEqual(A.content(meet, '', w.cfg, w.store)[:2], ('error', 403))
        self.assertEqual(A.content(prog, '', w.cfg, w.store)[0], 'file')

    def test_roots_setting(self):
        w = self.w
        os.makedirs(os.path.join(w.t, 'more'))
        before = list(w.cfg['docs']['roots'])
        roots = A.roots_add(w.cfg, os.path.join(w.t, 'more'))
        self.assertEqual(roots, before + [os.path.join(w.t, 'more')])
        with open(os.path.join(w.data, 'config.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f)['docs']['roots'], roots)
        w.cfg['docs']['roots'] = before                 # the server reads the config file again on every request
        for bad, msg in (('relative/dir', 'absolute path'), (os.path.join(w.t, 'nope'), 'not found'), ('/', 'The root'),
                         (os.path.expanduser('~'), 'home directory'), (w.reports, 'already'), ('@nope', 'Only @progress and @repos')):
            with self.assertRaises(ValueError) as e:
                A.roots_add(w.cfg, bad)
            self.assertIn(msg, str(e.exception), bad)
        self.assertEqual(A.roots_remove(w.cfg, '@repos'), [w.reports, '@progress'])
        w.cfg['docs']['roots'] = [w.reports, '@progress']
        with self.assertRaises(LookupError):
            A.roots_remove(w.cfg, '@repos')
        w.cfg['docs']['roots'] = before
        lst = A.roots_list(w.cfg, w.store)
        self.assertEqual([r['value'] for r in lst['roots']], [w.reports, '@progress', '@repos'])
        self.assertEqual(lst['roots'][1]['dirs'], [w.prog])
        self.assertGreater(lst['roots'][0]['docs'], 5)


class Blog(unittest.TestCase):
    def setUp(self):
        self.w = World()
        S.refresh(self.w.cfg, self.w.store, now=T0)
        st = self.w.store
        st.add_event('needs_attention', 'issue:i_a', 'Needs you · merge', ts=T0 - 3000)
        st.pr_put('https://github.com/o/app/pull/9', {'state': 'MERGED', 'title': 'Fix', 'updated_at': iso(T0 - 86400 * 3)})

    def tearDown(self):
        self.w.close()

    def test_days_meetings_and_paging(self):
        b = A.blog(self.w.cfg, self.w.store, {}, now=T0)
        kinds = [(p['kind'], p['date']) for p in b['posts']]
        day = A._day(T0 - 3600)
        self.assertEqual(kinds[0], ('daily', day))
        daily = b['posts'][0]
        self.assertEqual(daily['title'], 'What the agents did today' if A._day(T0) == day else daily['title'])
        self.assertEqual(daily['counts']['attention'], 1)
        self.assertEqual([p['label'] for p in daily['prs_opened']], ['app#12'])
        self.assertEqual([p['label'] for p in daily['prs_merged']], ['app#12'])
        meetings = [p for p in b['posts'] if p['kind'] == 'meeting']
        self.assertEqual([m['title'] for m in meetings], ['Meeting minutes · Hub'])         # not the seat answer in its folder
        self.assertEqual(meetings[0]['excerpt'], 'Use D1, blog later.')
        self.assertIn('wrote', daily['summary'])
        one = A.blog(self.w.cfg, self.w.store, {}, now=T0, days=1)
        self.assertEqual(one['next_before'], one['posts'][0]['date'])
        older = A.blog(self.w.cfg, self.w.store, {}, before=one['next_before'], now=T0)
        self.assertTrue(all(p['date'] < one['next_before'] for p in older['posts']))
        self.assertIn(A._day(T0 - 86400 * 3), [p['date'] for p in older['posts']])
        with self.assertRaises(ValueError):
            A.blog(self.w.cfg, self.w.store, {}, before='yesterday')


class Migration(unittest.TestCase):
    def test_v3_store_upgrades_and_keeps_data(self):
        with tempfile.TemporaryDirectory() as t:
            p = os.path.join(t, 'hub.db')
            db = sqlite3.connect(p, isolation_level=None)
            for i, step in enumerate(ST.SCHEMA[:3]):
                if callable(step):
                    step(db)
                else:
                    for stmt in [x for x in step.split(';') if x.strip()]:
                        db.execute(stmt)
                db.execute(f'PRAGMA user_version={i + 1}')
            db.execute("INSERT INTO doc(id, title, kind, path, format, created_at) VALUES ('d_1','t','note','index.html','md',1)")
            db.close()
            st = Store(p)
            try:
                self.assertEqual(st.version(), len(ST.SCHEMA))
                self.assertEqual(st.doc('d_1')['title'], 't')
                tables = {r[0] for r in st.db.execute("SELECT name FROM sqlite_master")}
                self.assertTrue({'doc_found', 'doc_touch', 'transcript_scan', 'pr_link'} <= tables)
                self.assertEqual(st.docs_count(), 1)
            finally:
                st.close()


ENV_KEYS = ('AGENT_HUB_DATA', 'AGENT_HUB_PORT', 'AGENT_HUB_CONTENT_PORT')


class Http(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.saved = {k: os.environ.get(k) for k in ENV_KEYS}
        cls.w = World()
        cfg = {k: v for k, v in cls.w.cfg.items() if k not in ('data_dir', 'ports')}
        cfg['discovery'] = {'sources': {'desktop': False, 'claude_cli': False, 'codex': False, 'manual': False,
                                        'progress_dirs': False, 'hub_runs': False}}
        write(os.path.join(cls.w.data, 'config.json'), json.dumps(cfg))
        cls.app, cls.content = free_ports(2)
        os.environ.update(AGENT_HUB_DATA=cls.w.data, AGENT_HUB_PORT=str(cls.app),
                          AGENT_HUB_CONTENT_PORT=str(cls.content))
        config.reset()
        board.set_pr_fetcher(lambda u: None)
        from agent_hub.server import writes as W
        from agent_hub.server.run import make_servers
        cls.W = W
        S.refresh(W.cfg(), W.get_store(), now=time.time())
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
        cls.w.close()

    @classmethod
    def req(cls, method, path, body=None, port=None):
        port = port or cls.app
        h = {'Host': f'127.0.0.1:{port}'}
        if method != 'GET':
            h.update({'X-Agent-Hub': '1', 'Content-Type': 'application/json'})
        c = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
        c.request(method, path, body=json.dumps(body).encode() if body is not None else None, headers=h)
        r = c.getresponse()
        b = r.read()
        hdrs = {k.lower(): v for k, v in r.getheaders()}
        c.close()
        if hdrs.get('content-type', '').startswith('application/json'):
            b = json.loads(b)
        return r.status, b, hdrs

    def test_tree_detail_link_blog_search_roots_and_content(self):
        st, tree, _ = self.req('GET', '/api/v2/docs')
        self.assertEqual(st, 200)
        self.assertEqual(set(tree), {'scan', 'types', 'total', 'groups', 'spaces'})
        st, small, _ = self.req('GET', '/api/v2/docs?counts=1')
        self.assertEqual((st, set(small), small['total']), (200, {'total', 'spaces', 'scan'}, tree['total']))
        self.assertEqual(small['spaces'], [{'key': x['key'], 'count': x['count']} for x in tree['spaces']])
        self.assertEqual([t['id'] for t in tree['types']],
                         ['prd', 'meeting', 'codex_review', 'report', 'design', 'spec', 'progress'])
        docs = {d['path']: d for g in tree['groups'] for d in g['docs']}
        spec = docs[self.w.spec]
        self.assertEqual(set(spec), {'id', 'title', 'type', 'type_label', 'source', 'path', 'rel', 'root', 'format',
                                     'date', 'url', 'author', 'project_id', 'requirement', 'ref_count', 'space', 'task'})
        self.assertEqual(set(spec['author']), {'name', 'model', 'session_title', 'session_id', 'source', 'at'})
        self.assertEqual(spec['url'], f"http://127.0.0.1:{self.content}/d/{spec['id']}/")
        st, d, _ = self.req('GET', f"/api/v2/docs/{spec['id']}")
        self.assertEqual((st, d['doc']['id']), (200, spec['id']))
        self.assertEqual(self.req('GET', '/api/v2/docs/f_ffffffffffff')[0], 404)
        # board count
        b = self.req('GET', '/api/v2/board')[1]
        self.assertEqual(b['docs_count'], tree['total'])
        # link: needs the write header, refuses unknown targets, pins to inbox, releases
        st, j, _ = self.req('POST', f"/api/v2/docs/{spec['id']}/link", {'project_id': 'p_none'})
        self.assertEqual(st, 404)
        st, j, _ = self.req('POST', f"/api/v2/docs/{spec['id']}/link", {'project_id': 'inbox'})
        self.assertEqual((st, j['target']), (200, 'inbox'))
        self.assertEqual(self.W.get_store().doc_links(spec['id'])[0]['target'], 'inbox')
        st, j, _ = self.req('POST', f"/api/v2/docs/{spec['id']}/link", {'unlink': True})
        self.assertEqual((st, self.W.get_store().doc_links(spec['id'])), (200, []))
        c = http.client.HTTPConnection('127.0.0.1', self.app, timeout=10)
        c.request('POST', f"/api/v2/docs/{spec['id']}/link", body=b'{"project_id":"inbox"}',
                  headers={'Host': f'127.0.0.1:{self.app}', 'Content-Type': 'application/json'})
        self.assertEqual(c.getresponse().status, 403)
        c.close()
        # blog and search
        st, blog, _ = self.req('GET', '/api/v2/blog')
        self.assertEqual((st, set(blog)), (200, {'posts', 'next_before'}))
        self.assertEqual(self.req('GET', '/api/v2/blog?before=bad')[0], 400)
        st, res, _ = self.req('GET', '/api/v2/search?q=trigramword')
        hits = [r for r in res['results'] if r['kind'] == 'doc']
        self.assertEqual([r['id'] for r in hits], [spec['id']])
        self.assertEqual(hits[0]['href'], f"#/d/{spec['id']}")
        # content port: sandboxed page in place, escapes refused, no API there
        st, body, h = self.req('GET', f"/d/{spec['id']}/", port=self.content)
        self.assertEqual(st, 200)
        self.assertIn('sandbox', h['content-security-policy'])
        self.assertIn('trigramword', body.decode())
        meet = docs[self.w.meeting]['id']
        self.assertEqual(self.req('GET', f'/d/{meet}/..%2Fprivate%2Fsecret.html', port=self.content)[0], 403)
        self.assertEqual(self.req('GET', f'/d/{meet}/link.html', port=self.content)[0], 403)
        self.assertEqual(self.req('GET', f'/d/{meet}', port=self.content)[0], 302)
        self.assertEqual(self.req('GET', '/api/v2/docs', port=self.content)[0], 404)
        # roots setting over HTTP
        st, roots, _ = self.req('GET', '/api/v2/settings/docs-roots')
        self.assertEqual([r['value'] for r in roots['roots']], [self.w.reports, '@progress', '@repos'])
        st, j, _ = self.req('DELETE', '/api/v2/settings/docs-roots', {'path': '@repos'})
        self.assertEqual((st, j['roots']), (200, [self.w.reports, '@progress']))
        st, j, _ = self.req('POST', '/api/v2/settings/docs-roots', {'path': '@repos'})
        self.assertEqual((st, j['roots'][-1]), (200, '@repos'))
        self.assertEqual(self.req('POST', '/api/v2/settings/docs-roots', {'path': '/'})[0], 400)
        end = time.time() + 30                           # let the rescan the writes started finish
        while S.scanning(self.W.get_store()) and time.time() < end:
            time.sleep(0.05)


if __name__ == '__main__':
    unittest.main()
