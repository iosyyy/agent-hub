"""Docs space fixtures for the dev mock (scripts/dev/mock_api.py): GET /api/v2/docs, /docs/<f_id>, POST /docs/<f_id>/link,
GET /api/v2/blog (two pages), GET / POST / DELETE /api/v2/settings/docs-roots. Shapes as docs/api-v2.md "Docs space".
In memory, lost on exit; nothing reads the disk."""

import copy
import html
import time

UNHANDLED = object()

TYPES = [
    ('prd', 'PRD', '#1c3329', '#7ee2b8'),
    ('meeting', 'Meeting notes', '#2a2440', '#b8acf6'),
    ('codex_review', 'Codex reviews', '#3d2a1a', '#fea362'),
    ('report', 'Report', '#1c2b41', '#85b8ff'),
    ('design', 'Design', '#3a1f2c', '#f797d2'),
    ('spec', 'Spec', '#2e2f32', '#cecfd2'),
    ('progress', 'Progress pages', '#13302f', '#6cc3e0'),
]
LABEL = {t[0]: t[1] for t in TYPES}
SPACES = {
    'SHOP': {'key': 'SHOP', 'name': 'Shop', 'color': '#4c9aff'},
    'HUB': {'key': 'HUB', 'name': 'Agent Hub', 'color': '#6cc3e0'},
    'MISC': {'key': 'MISC', 'name': 'Other', 'color': '#8c8f94'},
}
PROJECT_SPACE = {'p_ACME-1949': 'SHOP', 'p_SHOP-033': 'SHOP', 'p_agent-hub': 'HUB'}
HOME = '/Users/dev'


def _ts(day, hh=10, mm=0):
    return time.mktime(time.strptime(f'{day} {hh:02d}:{mm:02d}', '%Y-%m-%d %H:%M'))


OPUS = {'name': 'Opus 5.5', 'model': 'Opus 5.5', 'session_title': 'Local agent dashboard',
        'session_id': 'desktop:local_mock_1', 'source': 'desktop'}
CODEX = {'name': 'gpt-6.3-astra', 'model': 'gpt-6.3-astra', 'session_title': 'Codex review · board B',
         'session_id': 'codex:mock_2', 'source': 'codex'}
YOU = {'name': 'you', 'model': '', 'session_title': '', 'session_id': '', 'source': ''}

# the task whose conversation wrote a doc (the ones an agent wrote), as the board shows its ID
TASKS = {'p_agent-hub': {'id': 'i_hub12', 'key': 'HUB-12'}, 'p_ACME-1949': {'id': 'i_be3150', 'key': 'ACME-1949'},
         'p_SHOP-033': {'id': 'i_shop033', 'key': 'SHOP-033'}}
NEWEST = '2026-12-20'          # the seed's last day: the tree and the reader show it as today, so "Last 7 days" has docs

MEETING_MD = """<h2 id="sec-1">Conclusion</h2>
<p>Make it a project of its own, <code>~/code/agent-hub</code>: one local Python process + SQLite + one page per view. Data layers: requirement (= project) → task (board card) → run workspace → conversation.</p>
<ul><li>requirement = project; cards go under requirements</li><li>automatic dispatch needs your go-ahead</li><li>docs become web pages; per-task progress pages stay</li></ul>
<h2 id="sec-2">Who does what</h2>
<table><thead><tr><th>Who</th><th>Does what</th></tr></thead><tbody><tr><td>Opus</td><td>backend and board</td></tr><tr><td>Codex</td><td>review</td></tr></tbody></table>
<h3 id="sec-3">Open</h3>
<p>The docs space goes after "Unsorted" in the sidebar, see <a href="#sec-1">Conclusion</a>.</p>
<pre><code>python3 -m agent_hub serve --port 18800</code></pre>
<h2 id="sec-4">Next</h2>
<p>""" + 'Example next step. ' * 40 + '</p>'


def _doc(i, did, title, typ, path, day, author, project_id, fmt='md', refs=0, how=None, hh=10):
    space = PROJECT_SPACE.get(project_id) or ('HUB' if 'agent-hub' in path else 'SHOP' if '/code/' in path else 'MISC')
    at = _ts(day, hh, i % 60)
    return {
        'id': did, 'title': title, 'type': typ, 'type_label': LABEL[typ], 'source': 'found', 'path': path,
        'rel': path.rsplit('/', 1)[-1], 'root': path.rsplit('/', 1)[0], 'format': fmt, 'date': at + 600,
        'url': '', 'author': dict(author, at=at if author is not YOU else None), 'project_id': project_id,
        'requirement': {'how': how or ('ticket' if project_id else None), 'evidence': 'ticket ' + project_id[2:] if project_id else ''},
        'ref_count': refs, 'space': space, 'task': TASKS.get(project_id) if author is not YOU else None,
    }


def seed():
    d = []
    R = HOME + '/.claude/reports/'
    P = HOME + '/Documents/specs/'
    H = HOME + '/code/agent-hub/'
    d.append(_doc(1, 'f_meet_hub', 'Meeting notes · Agent Hub (local agent workspace) · 2026-12-18', 'meeting',
                  R + '2026-12-18-meeting-agent-hub.md', '2026-12-18', OPUS, 'p_agent-hub', refs=2, how='author'))
    d.append(_doc(2, 'f_codex_b', 'Codex review · board direction B', 'codex_review', R + '2026-12-20-codex-board-b.md',
                  '2026-12-20', CODEX, 'p_agent-hub', how='author'))
    d.append(_doc(3, 'f_design_m3', 'Agent Hub design · Material 3 skin', 'design', H + 'design/board-m3.dc.html',
                  '2026-12-19', OPUS, 'p_agent-hub', fmt='html', how='author'))
    d.append(_doc(4, 'f_api_v2', 'API v2 contract (phase 1)', 'report', H + 'docs/api-v2.md', '2026-12-18', OPUS,
                  'p_agent-hub', how='author'))
    d.append(_doc(5, 'f_prd_landing', 'Landing, Navigation and Catalog PRD', 'prd',
                  P + 'landing-catalog-prd.md', '2026-12-09', YOU, 'p_ACME-1949'))
    d.append(_doc(6, 'f_prd_assistant', 'Checkout Assistant PRD', 'prd', P + 'assistant-prd.md', '2026-12-09', YOU,
                  'p_ACME-1949'))
    d.append(_doc(7, 'f_spec_p3', 'V3 implementation plan', 'spec', HOME + '/code/v3/docs/plans/v3.md',
                  '2026-12-10', OPUS, 'p_ACME-1949'))
    d.append(_doc(8, 'f_meet_p3', 'V3 design review', 'meeting', R + '2026-12-16-meeting-v3-review.md',
                  '2026-12-16', OPUS, 'p_ACME-1949', refs=1))
    d.append(_doc(9, 'f_meet_product', 'Product detail page data + AI summary', 'meeting',
                  R + '2026-12-16-meeting-alpha-detail.md', '2026-12-16', OPUS, 'p_ACME-1949', hh=15))
    d.append(_doc(10, 'f_prog_033', 'SHOP-033 · EUR orders turn into USD in the checkout config', 'progress',
                  HOME + '/code/acme-h5-wt-shop-033/.live-progress/index.html', '2026-12-17', YOU,
                  'p_SHOP-033', fmt='html'))
    for n in range(1, 46):
        day = f'2026-12-{(n % 9) + 1:02d}'
        d.append(_doc(20 + n, f'f_rep_{n:02d}', f'Report {n:02d} · DATA read latency investigation', 'report',
                      f'{HOME}/code/warehouse/docs/reports/r{n:02d}.md', day, OPUS if n % 3 else YOU, None))
    d.append(_doc(80, 'f_hub_note', 'Agent Hub install notes', 'report', H + 'docs/install.md', '2026-12-19', YOU, None))
    d.append(_doc(81, 'f_hub_spec', 'Docs space, design D1', 'spec', H + 'docs/design-d1.md', '2026-12-20', OPUS, None))
    d.append(_doc(82, 'f_misc_txt', 'notes', 'report', HOME + '/notes/today.txt', '2026-12-15', YOU, None, fmt='txt'))
    return d


class DocsMock:
    def __init__(self, mock):
        self.mock = mock
        self.items = seed()
        self.place = {}  # doc id -> project id / None (manual)
        port = mock.content_port
        for it in self.items:
            it['url'] = f'http://127.0.0.1:{port}/d/{it["id"]}/'
            if it['format'] == 'html':
                page = (f'<!DOCTYPE html><meta charset="utf-8"><body style="font:15px/1.6 system-ui;padding:24px;'
                        f'background:#fff;color:#172b4d"><h1 id="top">{html.escape(it["title"])}</h1>'
                        '<p>Sample HTML doc (mock, read-only content port).</p><h2 id="more">More</h2><p>…</p>')
            else:
                page = self.body(it) or ''
            mock.docs[it['id']] = {'id': it['id'], 'title': it['title'], 'kind': it['type'], 'url': it['url'],
                                   'html': page}
        self.roots = ['~/.claude/reports', '~/Documents/specs', '@progress', '@repos']
        self.defaults = list(self.roots)

    # ---- helpers ------------------------------------------------------------------------------------------
    def find(self, did):
        return next((x for x in self.items if x['id'] == did), None)

    def view(self, it):
        out = copy.deepcopy(it)
        days = round((_ts(time.strftime('%Y-%m-%d')) - _ts(NEWEST)) / 86400)
        out['date'] += days * 86400
        if out['author']['at']:
            out['author']['at'] += days * 86400
        if it['id'] in self.place:
            out['project_id'] = self.place[it['id']]
            out['requirement'] = {'how': 'manual', 'evidence': 'linked by hand'}
            if out['project_id']:
                out['space'] = PROJECT_SPACE.get(out['project_id'], out['space'])
        return out

    def body(self, it):
        if it['format'] == 'html':
            return None
        if it['format'] == 'txt':
            return '<pre class="txt">' + html.escape("Today's notes\n- one\n- two") + '</pre>'
        if it['id'] == 'f_meet_hub':
            return MEETING_MD
        return (f'<h2 id="sec-1">Background</h2><p>{html.escape(it["title"])} body (mock).</p>'
                '<h2 id="sec-2">Approach</h2><ol><li>Step one</li><li>Step two</li></ol>')

    def toc(self, it):
        if it['format'] == 'html':
            return [{'level': 1, 'text': it['title'], 'anchor': 'top'}, {'level': 2, 'text': 'More', 'anchor': 'more'}]
        if it['format'] == 'txt':
            return []
        if it['id'] == 'f_meet_hub':
            return [{'level': 2, 'text': 'Conclusion', 'anchor': 'sec-1'}, {'level': 2, 'text': 'Who does what', 'anchor': 'sec-2'},
                    {'level': 3, 'text': 'Open', 'anchor': 'sec-3'}, {'level': 2, 'text': 'Next', 'anchor': 'sec-4'}]
        return [{'level': 2, 'text': 'Background', 'anchor': 'sec-1'}, {'level': 2, 'text': 'Approach', 'anchor': 'sec-2'}]

    def tree(self):
        b = self.mock.b
        order = [p['id'] for p in b['projects']]
        items = [self.view(x) for x in self.items]
        groups = {}
        for it in items:
            groups.setdefault((it['project_id'], None if it['project_id'] else it['space']), []).append(it)
        keys = [(p, None) for p in order if (p, None) in groups]
        keys += sorted((g for g in groups if g[0] is None), key=lambda g: g[1])
        out = []
        for pid, sp in keys:
            docs = sorted(groups[(pid, sp)], key=lambda d: -d['date'])
            p = self.mock.project(pid) or {}
            out.append({'project_id': pid, 'key': p.get('key') or '', 'title': p.get('title') or 'No requirement',
                        'color': p.get('color') or '', 'count': len(docs), 'docs': docs,
                        'space': sp if pid is None else PROJECT_SPACE.get(pid, 'MISC')})
        cnt = {}
        for g in out:
            cnt[g['space']] = cnt.get(g['space'], 0) + g['count']
        spaces = [dict(SPACES[k], count=cnt[k]) for k in ('SHOP', 'HUB', 'MISC') if k in cnt]
        return {'scan': self.scan(), 'types': self.types(), 'total': len(items), 'groups': out, 'spaces': spaces}

    def scan(self):
        return {'at': _ts('2026-12-20', 9), 'took_s': 0.2, 'docs': len(self.items), 'error': '', 'scanning': False}

    @staticmethod
    def types():
        return [{'id': t[0], 'label': t[1], 'bg': t[2], 'fg': t[3]} for t in TYPES]

    def detail(self, did):
        it = self.find(did)
        if not it:
            return None
        v = self.view(it)
        linked = []
        if did == 'f_meet_hub':
            linked = [{'id': 'i_hub12', 'title': 'Agent Hub: split the P0 core into modules + security baseline', 'column': 'progress',
                       'project_id': 'p_agent-hub', 'how': 'linked'},
                      {'id': 'i_hub14', 'title': 'Catalog card title shrinks to one line at 390px', 'column': 'todo',
                       'project_id': 'p_ACME-1924', 'how': 'read'}]
        sib = []
        if v['project_id']:
            sib = [self.view(x) for x in self.items if x['id'] != did and self.view(x)['project_id'] == v['project_id']]
            sib.sort(key=lambda x: -x['date'])
        hist = ([{'kind': 'git', 'at': it['date'], 'sha': 'a1b2c3d4e5f6', 'who': 'dev', 'text': 'docs: meeting conclusion'},
                 {'kind': 'git', 'at': it['date'] - 86400, 'sha': '0f9e8d7c6b5a', 'who': 'dev', 'text': 'docs: first draft'}]
                if '/code/' in it['path'] else
                [{'kind': 'mtime', 'at': it['date'], 'sha': '', 'who': '', 'text': 'last modified'}])
        links = [{'doc_id': did, 'target': f'project:{self.place[did] or "inbox"}', 'created_at': None}] if did in self.place else []
        return {'doc': v, 'body_html': self.body(it), 'frame_url': it['url'], 'toc': self.toc(it),
                'linked_issues': linked, 'siblings': sib[:8], 'history': hist, 'copies': [], 'links': links,
                'types': self.types()}

    def blog(self, before):
        def daily(day, title, docs, opened=(), merged=(), att=()):
            ds = [{'id': x['id'], 'title': x['title'], 'type': x['type'], 'type_label': x['type_label'],
                   'author': x['author']['name'], 'session_title': x['author']['session_title'], 'ts': x['date'],
                   'url': x['url'], 'project_id': x['project_id']} for x in (self.find(i) for i in docs) if x]
            prs_o = [{'url': f'https://github.com/o/{u}', 'label': u.replace('/pull/', '#'), 'title': t, 'ts': _ts(day, 12)}
                     for u, t in opened]
            prs_m = [{'url': f'https://github.com/o/{u}', 'label': u.replace('/pull/', '#'), 'title': t, 'ts': _ts(day, 16)}
                     for u, t in merged]
            at = [{'id': n, 'text': t, 'ref': 'i_hub12', 'ts': _ts(day, 11)} for n, t in enumerate(att, 1)]
            bits = [f'wrote {len(ds)} docs' if ds else '', f'opened {len(prs_o)} PRs' if prs_o else '',
                    f'merged {len(prs_m)} PRs' if prs_m else '', f'needed you {len(at)} times' if at else '']
            return {'kind': 'daily', 'id': 'day:' + day, 'date': day, 'ts': _ts(day, 0), 'title': title,
                    'summary': ' · '.join(b for b in bits if b),
                    'counts': {'docs': len(ds), 'prs_opened': len(prs_o), 'prs_merged': len(prs_m), 'attention': len(at)},
                    'docs': ds, 'prs_opened': prs_o, 'prs_merged': prs_m, 'attention': at}

        def meeting(did, excerpt):
            x = {**self.view(self.find(did)), 'date': self.find(did)['date']}
            day = time.strftime('%Y-%m-%d', time.localtime(x['date']))
            return {'kind': 'meeting', 'id': 'meeting:' + did, 'date': day, 'ts': x['date'], 'title': x['title'],
                    'doc_id': did, 'url': x['url'], 'author': x['author'], 'project_id': x['project_id'],
                    'excerpt': excerpt}

        if not before:
            return {'posts': [
                daily('2026-12-20', 'What the agents did on Dec 20', ['f_codex_b', 'f_hub_spec'],
                      att=['Board direction B waits for your pick', 'The Codex review is done and waits for you']),
                daily('2026-12-19', 'What the agents did on Dec 19', ['f_design_m3', 'f_hub_note'],
                      merged=[('acme-h5/pull/3145', 'fix(catalog): open the preview from the product card')]),
                meeting('f_meet_hub', 'Make it a project of its own, ~/code/agent-hub: one local Python process + SQLite + one page per view.'),
                daily('2026-12-18', 'What the agents did on Dec 18', ['f_meet_hub', 'f_api_v2'],
                      opened=[('acme-backend/pull/3081', 'feat(catalog,assistant): defaults on')]),
            ], 'next_before': '2026-12-18'}
        if before == '2026-12-18':
            return {'posts': [
                daily('2026-12-17', 'What the agents did on Dec 17', ['f_prog_033']),
                meeting('f_meet_p3', 'A Catalog card opens its detail page, not a dialog.'),
                daily('2026-12-16', 'What the agents did on Dec 16', ['f_meet_p3', 'f_meet_product']),
            ], 'next_before': None}
        return {'posts': [], 'next_before': None}

    def roots_reply(self):
        rows = []
        for r in self.roots:
            kind = {'@progress': 'progress', '@repos': 'repos'}.get(r, 'path')
            label = {'@progress': 'known progress page directories', '@repos': 'docs/ and design/ of the repos agents worked in'}.get(r, r)
            dirs = [r.replace('~', HOME)] if kind == 'path' else [HOME + '/code/agent-hub/docs', HOME + '/code/agent-hub/design']
            n = sum(1 for x in self.items if any(x['path'].startswith(d) for d in dirs))
            rows.append({'value': r, 'kind': kind, 'label': label, 'exists': not r.startswith('~/gone'),
                         'default': r in self.defaults, 'dirs': dirs, 'docs': n})
        return {'roots': rows, 'defaults': self.defaults, 'scan': self.scan()}

    # ---- routes -----------------------------------------------------------------------------------------
    def handle(self, method, seg, q, body):
        if method == 'GET' and seg == ['docs']:
            return self.tree()
        if method == 'GET' and len(seg) == 2 and seg[0] == 'docs' and seg[1].startswith('f_'):
            d = self.detail(seg[1])
            if d is None:
                raise self.mock.err(404, 'No such doc')
            return d
        if method == 'POST' and len(seg) == 3 and seg[0] == 'docs' and seg[2] == 'link' and seg[1].startswith('f_'):
            if not self.find(seg[1]):
                raise self.mock.err(404, 'No such doc')
            if body.get('unlink') and not body.get('project_id') and not body.get('issue_id'):
                self.place.pop(seg[1], None)
            elif body.get('project_id') == 'inbox':
                self.place[seg[1]] = None
            elif body.get('project_id'):
                if not self.mock.project(body['project_id']):
                    raise self.mock.err(404, 'No such requirement')
                self.place[seg[1]] = body['project_id']
            elif body.get('issue_id'):
                i = self.mock.issue(body['issue_id']) or self.mock.missing('task')
                self.place[seg[1]] = i.get('project_id')
            else:
                raise self.mock.err(400, 'Give project_id or issue_id')
            return {'ok': True}
        if method == 'GET' and seg == ['blog']:
            return self.blog((q.get('before') or [''])[0])
        if seg == ['settings', 'docs-roots']:
            if method == 'GET':
                return self.roots_reply()
            p = (body.get('path') or '').strip()
            if method == 'POST':
                if not p:
                    raise self.mock.err(400, 'Give a directory')
                if not (p.startswith('/') or p.startswith('~/') or p in ('@progress', '@repos')):
                    raise self.mock.err(400, 'The directory must be an absolute path')
                if p in ('/', '~', '~/'):
                    raise self.mock.err(400, 'The root or the whole home directory cannot be a docs directory')
                if p in self.roots:
                    raise self.mock.err(400, 'This directory is already in the list')
                self.roots.append(p)
                return {'ok': True, 'roots': list(self.roots)}
            if method == 'DELETE':
                if p not in self.roots:
                    raise self.mock.err(404, 'This entry is not in the list')
                self.roots.remove(p)
                return {'ok': True, 'roots': list(self.roots)}
        return UNHANDLED
