"""Docs space fixtures for the dev mock (scripts/dev/mock_api.py): GET /api/v2/docs, /docs/<f_id>, POST /docs/<f_id>/link,
GET /api/v2/blog (two pages), GET / POST / DELETE /api/v2/settings/docs-roots. Shapes as docs/api-v2.md "Docs space".
In memory, lost on exit; nothing reads the disk."""

import copy
import html
import time

UNHANDLED = object()

TYPES = [
    ('prd', 'PRD', '#1c3329', '#7ee2b8'),
    ('meeting', '会议纪要', '#2a2440', '#b8acf6'),
    ('codex_review', 'Codex 评审', '#3d2a1a', '#fea362'),
    ('report', '报告', '#1c2b41', '#85b8ff'),
    ('design', '设计稿', '#3a1f2c', '#f797d2'),
    ('spec', '规格', '#2e2f32', '#cecfd2'),
    ('progress', '进度页', '#13302f', '#6cc3e0'),
]
LABEL = {t[0]: t[1] for t in TYPES}
SPACES = {
    'SHOP': {'key': 'SHOP', 'name': 'Shop', 'color': '#4c9aff'},
    'HUB': {'key': 'HUB', 'name': 'Agent Hub', 'color': '#6cc3e0'},
    'MISC': {'key': 'MISC', 'name': '其他', 'color': '#8c8f94'},
}
PROJECT_SPACE = {'p_ACME-1949': 'SHOP', 'p_SHOP-033': 'SHOP', 'p_agent-hub': 'HUB'}
HOME = '/Users/dev'


def _ts(day, hh=10, mm=0):
    return time.mktime(time.strptime(f'{day} {hh:02d}:{mm:02d}', '%Y-%m-%d %H:%M'))


OPUS = {'name': 'Opus 5.5', 'model': 'Opus 5.5', 'session_title': '本地agent- dashboard',
        'session_id': 'desktop:local_mock_1', 'source': 'desktop'}
CODEX = {'name': 'gpt-6.3-astra', 'model': 'gpt-6.3-astra', 'session_title': 'Codex 评审 · 看板 B',
         'session_id': 'codex:mock_2', 'source': 'codex'}
YOU = {'name': '你', 'model': '', 'session_title': '', 'session_id': '', 'source': ''}

MEETING_MD = """<h2 id="sec-1">结论</h2>
<p>做成独立项目 <code>~/code/agent-hub</code>：一个本地 Python 进程 + SQLite + 每个视图一张页。数据分层：需求（= 项目）→ 任务（看板卡）→ 执行 Workspace → 对话。</p>
<ul><li>需求 = 项目，卡片归到需求下</li><li>自动派发要你点头</li><li>文档变成网页，单独进度页保留</li></ul>
<h2 id="sec-2">分工</h2>
<table><thead><tr><th>谁</th><th>做什么</th></tr></thead><tbody><tr><td>Opus</td><td>后端与看板</td></tr><tr><td>Codex</td><td>评审</td></tr></tbody></table>
<h3 id="sec-3">待定</h3>
<p>文档空间放在侧栏「未归类」后面，见 <a href="#sec-1">结论</a>。</p>
<pre><code>python3 -m agent_hub serve --port 18800</code></pre>
<h2 id="sec-4">下一步</h2>
<p>""" + '后续步骤示例。' * 40 + '</p>'


def _doc(i, did, title, typ, path, day, author, project_id, fmt='md', refs=0, how=None, hh=10):
    space = PROJECT_SPACE.get(project_id) or ('HUB' if 'agent-hub' in path else 'SHOP' if '/code/' in path else 'MISC')
    at = _ts(day, hh, i % 60)
    return {
        'id': did, 'title': title, 'type': typ, 'type_label': LABEL[typ], 'source': 'found', 'path': path,
        'rel': path.rsplit('/', 1)[-1], 'root': path.rsplit('/', 1)[0], 'format': fmt, 'date': at + 600,
        'url': '', 'author': dict(author, at=at if author is not YOU else None), 'project_id': project_id,
        'requirement': {'how': how or ('ticket' if project_id else None), 'evidence': '单号 ' + project_id[2:] if project_id else ''},
        'ref_count': refs, 'space': space,
    }


def seed():
    d = []
    R = HOME + '/.claude/reports/'
    P = HOME + '/Documents/specs/'
    H = HOME + '/code/agent-hub/'
    d.append(_doc(1, 'f_meet_hub', '会议纪要 · Agent Hub（本地 agent 工作台）· 2026-12-18', 'meeting',
                  R + '2026-12-18-meeting-agent-hub.md', '2026-12-18', OPUS, 'p_agent-hub', refs=2, how='author'))
    d.append(_doc(2, 'f_codex_b', 'Codex 评审 · 看板方向 B', 'codex_review', R + '2026-12-20-codex-board-b.md',
                  '2026-12-20', CODEX, 'p_agent-hub', how='author'))
    d.append(_doc(3, 'f_design_m3', 'Agent Hub 设计稿 · Material 3 皮肤', 'design', H + 'design/board-m3.dc.html',
                  '2026-12-19', OPUS, 'p_agent-hub', fmt='html', how='cwd'))
    d.append(_doc(4, 'f_api_v2', 'API v2 contract (phase 1)', 'report', H + 'docs/api-v2.md', '2026-12-18', OPUS,
                  'p_agent-hub', how='cwd'))
    d.append(_doc(5, 'f_prd_landing', 'Landing, Navigation and Catalog PRD', 'prd',
                  P + 'landing-catalog-prd.md', '2026-12-09', YOU, 'p_ACME-1949'))
    d.append(_doc(6, 'f_prd_assistant', 'Checkout Assistant PRD', 'prd', P + 'assistant-prd.md', '2026-12-09', YOU,
                  'p_ACME-1949'))
    d.append(_doc(7, 'f_spec_p3', 'V3 实施计划', 'spec', HOME + '/code/v3/docs/plans/v3.md',
                  '2026-12-10', OPUS, 'p_ACME-1949'))
    d.append(_doc(8, 'f_meet_p3', 'V3 design review', 'meeting', R + '2026-12-16-meeting-v3-review.md',
                  '2026-12-16', OPUS, 'p_ACME-1949', refs=1))
    d.append(_doc(9, 'f_meet_product', 'Product detail page data + AI summary', 'meeting',
                  R + '2026-12-16-meeting-alpha-detail.md', '2026-12-16', OPUS, 'p_ACME-1949', hh=15))
    d.append(_doc(10, 'f_prog_033', 'SHOP-033 · EUR 订单进结算配置变 USD', 'progress',
                  HOME + '/code/acme-h5-wt-shop-033/.live-progress/index.html', '2026-12-17', YOU,
                  'p_SHOP-033', fmt='html'))
    for n in range(1, 46):
        day = f'2026-12-{(n % 9) + 1:02d}'
        d.append(_doc(20 + n, f'f_rep_{n:02d}', f'报告 {n:02d} · DATA 读取延迟排查', 'report',
                      f'{HOME}/code/warehouse/docs/reports/r{n:02d}.md', day, OPUS if n % 3 else YOU, None))
    d.append(_doc(80, 'f_hub_note', 'Agent Hub 安装说明', 'report', H + 'docs/install.md', '2026-12-19', YOU, None))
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
                        '<p>示例 HTML 文档（模拟接口，只读内容端口）。</p><h2 id="more">更多</h2><p>…</p>')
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
        if it['id'] in self.place:
            out['project_id'] = self.place[it['id']]
            out['requirement'] = {'how': 'manual', 'evidence': '手动挂的'}
            if out['project_id']:
                out['space'] = PROJECT_SPACE.get(out['project_id'], out['space'])
        return out

    def body(self, it):
        if it['format'] == 'html':
            return None
        if it['format'] == 'txt':
            return '<pre class="txt">' + html.escape('今天的笔记\n- 一\n- 二') + '</pre>'
        if it['id'] == 'f_meet_hub':
            return MEETING_MD
        return (f'<h2 id="sec-1">背景</h2><p>{html.escape(it["title"])} 的正文（模拟接口）。</p>'
                '<h2 id="sec-2">做法</h2><ol><li>第一步</li><li>第二步</li></ol>')

    def toc(self, it):
        if it['format'] == 'html':
            return [{'level': 1, 'text': it['title'], 'anchor': 'top'}, {'level': 2, 'text': '更多', 'anchor': 'more'}]
        if it['format'] == 'txt':
            return []
        if it['id'] == 'f_meet_hub':
            return [{'level': 2, 'text': '结论', 'anchor': 'sec-1'}, {'level': 2, 'text': '分工', 'anchor': 'sec-2'},
                    {'level': 3, 'text': '待定', 'anchor': 'sec-3'}, {'level': 2, 'text': '下一步', 'anchor': 'sec-4'}]
        return [{'level': 2, 'text': '背景', 'anchor': 'sec-1'}, {'level': 2, 'text': '做法', 'anchor': 'sec-2'}]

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
            out.append({'project_id': pid, 'key': p.get('key') or '', 'title': p.get('title') or '未归类',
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
            linked = [{'id': 'i_hub12', 'title': 'Agent Hub：P0 底座拆模块 + 安全底线', 'column': 'progress',
                       'project_id': 'p_agent-hub', 'how': 'linked'},
                      {'id': 'i_hub14', 'title': 'Catalog 卡片在 390px 宽时标题只剩一行', 'column': 'todo',
                       'project_id': 'p_ACME-1924', 'how': 'read'}]
        sib = []
        if v['project_id']:
            sib = [self.view(x) for x in self.items if x['id'] != did and self.view(x)['project_id'] == v['project_id']]
            sib.sort(key=lambda x: -x['date'])
        hist = ([{'kind': 'git', 'at': it['date'], 'sha': 'a1b2c3d4e5f6', 'who': 'dev', 'text': 'docs: 会议结论'},
                 {'kind': 'git', 'at': it['date'] - 86400, 'sha': '0f9e8d7c6b5a', 'who': 'dev', 'text': 'docs: 初稿'}]
                if '/code/' in it['path'] else
                [{'kind': 'mtime', 'at': it['date'], 'sha': '', 'who': '', 'text': '最后修改'}])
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
            bits = [f'写了 {len(ds)} 份文档' if ds else '', f'开了 {len(prs_o)} 个 PR' if prs_o else '',
                    f'合并 {len(prs_m)} 个 PR' if prs_m else '', f'{len(at)} 次等你处理' if at else '']
            return {'kind': 'daily', 'id': 'day:' + day, 'date': day, 'ts': _ts(day, 0), 'title': title,
                    'summary': ' · '.join(b for b in bits if b),
                    'counts': {'docs': len(ds), 'prs_opened': len(prs_o), 'prs_merged': len(prs_m), 'attention': len(at)},
                    'docs': ds, 'prs_opened': prs_o, 'prs_merged': prs_m, 'attention': at}

        def meeting(did, excerpt):
            x = self.view(self.find(did))
            day = time.strftime('%Y-%m-%d', time.localtime(x['date']))
            return {'kind': 'meeting', 'id': 'meeting:' + did, 'date': day, 'ts': x['date'], 'title': x['title'],
                    'doc_id': did, 'url': x['url'], 'author': x['author'], 'project_id': x['project_id'],
                    'excerpt': excerpt}

        if not before:
            return {'posts': [
                daily('2026-12-20', '12 月 20 日 agent 做了什么', ['f_codex_b', 'f_hub_spec'],
                      att=['看板方向 B 等你选', 'Codex 评审完了等你看']),
                daily('2026-12-19', '12 月 19 日 agent 做了什么', ['f_design_m3', 'f_hub_note'],
                      merged=[('acme-h5/pull/3145', 'fix(catalog): open the preview from the product card')]),
                meeting('f_meet_hub', '做成独立项目 ~/code/agent-hub：一个本地 Python 进程 + SQLite + 每个视图一张页。'),
                daily('2026-12-18', '12 月 18 日 agent 做了什么', ['f_meet_hub', 'f_api_v2'],
                      opened=[('acme-backend/pull/3081', 'feat(catalog,assistant): defaults on')]),
            ], 'next_before': '2026-12-18'}
        if before == '2026-12-18':
            return {'posts': [
                daily('2026-12-17', '12 月 17 日 agent 做了什么', ['f_prog_033']),
                meeting('f_meet_p3', 'Catalog 卡片点开进详情页，不弹框。'),
                daily('2026-12-16', '12 月 16 日 agent 做了什么', ['f_meet_p3', 'f_meet_product']),
            ], 'next_before': None}
        return {'posts': [], 'next_before': None}

    def roots_reply(self):
        rows = []
        for r in self.roots:
            kind = {'@progress': 'progress', '@repos': 'repos'}.get(r, 'path')
            label = {'@progress': '已知的进度页目录', '@repos': 'agent 用过的仓库的 docs/ 和 design/'}.get(r, r)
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
                raise self.mock.err(404, '找不到这篇文档')
            return d
        if method == 'POST' and len(seg) == 3 and seg[0] == 'docs' and seg[2] == 'link' and seg[1].startswith('f_'):
            if not self.find(seg[1]):
                raise self.mock.err(404, '找不到这篇文档')
            if body.get('unlink') and not body.get('project_id') and not body.get('issue_id'):
                self.place.pop(seg[1], None)
            elif body.get('project_id') == 'inbox':
                self.place[seg[1]] = None
            elif body.get('project_id'):
                if not self.mock.project(body['project_id']):
                    raise self.mock.err(404, '没有这个需求')
                self.place[seg[1]] = body['project_id']
            elif body.get('issue_id'):
                i = self.mock.issue(body['issue_id']) or self.mock.missing('任务')
                self.place[seg[1]] = i.get('project_id')
            else:
                raise self.mock.err(400, '要给 project_id 或 issue_id')
            return {'ok': True}
        if method == 'GET' and seg == ['blog']:
            return self.blog((q.get('before') or [''])[0])
        if seg == ['settings', 'docs-roots']:
            if method == 'GET':
                return self.roots_reply()
            p = (body.get('path') or '').strip()
            if method == 'POST':
                if not p:
                    raise self.mock.err(400, '要给一个目录')
                if not (p.startswith('/') or p.startswith('~/') or p in ('@progress', '@repos')):
                    raise self.mock.err(400, '目录要写绝对路径')
                if p in ('/', '~', '~/'):
                    raise self.mock.err(400, '不能把根目录或整个主目录当文档目录')
                if p in self.roots:
                    raise self.mock.err(400, '这个目录已经在列表里')
                self.roots.append(p)
                return {'ok': True, 'roots': list(self.roots)}
            if method == 'DELETE':
                if p not in self.roots:
                    raise self.mock.err(404, '列表里没有这一项')
                self.roots.remove(p)
                return {'ok': True, 'roots': list(self.roots)}
        return UNHANDLED
