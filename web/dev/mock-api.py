#!/usr/bin/env python3
"""Development-only mock of the Agent Hub API (docs/api-v2.md, phase 2), for clicking every board action.

NOT part of the product: the real server never imports or serves this file. It serves web/ as the board,
fake /api/v2/* replies seeded from web/fixtures/board-v2.json (kept in memory, lost on exit), and a tiny
read-only "content port" with /d/<id>/ pages.

    python3 web/dev/mock-api.py [--port 18962] [--content-port 18963]

Then open http://127.0.0.1:18962/ . Writes follow the real rules: header X-Agent-Hub: 1 and a same-origin
Origin, else 403; errors are {"ok": false, "error": "<message>"}.
"""
import argparse
import copy
import html
import json
import os
import threading
import time
import urllib.parse
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

WEB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXTURE = os.path.join(WEB, 'fixtures', 'board-v2.json')
TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
         '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png'}
COLS = ('todo', 'attention', 'running', 'review', 'done')
LOCK = threading.Lock()
RUN_SECONDS = 25  # a dispatched or messaged run finishes on its own after this long


class Mock:
    def __init__(self, content_port):
        b = json.load(open(FIXTURE, encoding='utf-8'))
        b['_note'] = 'Mock API (web/dev/mock-api.py), not real data'
        b['capabilities']['content_port'] = content_port
        for i in b['issues']:
            for d in i['docs']:
                d['url'] = f'http://127.0.0.1:{content_port}/d/{d["id"]}/'
        for p in b['projects']:
            for d in p.get('docs', []):
                d['url'] = f'http://127.0.0.1:{content_port}/d/{d["id"]}/'
        self.b = b
        self.content_port = content_port
        self.seq = 100
        self.logs = {}
        self.docs = {}
        for i in b['issues']:
            for w in i['workspaces']:
                r = w.get('run')
                if r:
                    self.logs[r['id']] = self.seed_log(r)
                    if r['state'] == 'running':
                        r['_until'] = time.time() + RUN_SECONDS
        for d in self.all_docs():
            self.docs[d['id']] = {'id': d['id'], 'title': d['title'], 'kind': d['kind'], 'url': d['url'],
                                  'html': f'<h1>{html.escape(d["title"])}</h1><p>Sample doc (mock).</p>'}

    # ---- helpers ------------------------------------------------------------------------------
    def nid(self, prefix):
        self.seq += 1
        return f'{prefix}{self.seq}'

    def issue(self, iid):
        return next((i for i in self.b['issues'] if i['id'] == iid), None)

    def project(self, pid):
        return next((p for p in self.b['projects'] if p['id'] == pid), None)

    def all_docs(self):
        seen = {}
        for i in self.b['issues']:
            for d in i['docs']:
                seen.setdefault(d['id'], d)
        for p in self.b['projects']:
            for d in p.get('docs', []):
                seen.setdefault(d['id'], d)
        return list(seen.values())

    def seed_log(self, r):
        t = r.get('started_at') or time.time()
        out = [{'ts': t, 'kind': 'system', 'text': f'Start: {r["model"]} · permissions {r["permission_mode"]} · budget ${r["budget_usd"]}'},
               {'ts': t + 5, 'kind': 'text', 'text': 'Reading the task description and the related files first.'},
               {'ts': t + 9, 'kind': 'tool', 'text': 'Read web/js/views/panel.js'},
               {'ts': t + 12, 'kind': 'tool', 'text': 'Bash git status --short'},
               {'ts': t + 14, 'kind': 'result', 'text': 'Workspace clean, on ' + (r.get('branch') or 'hub/…') + ''}]
        if r['state'] == 'failed':
            out.append({'ts': t + 900, 'kind': 'error', 'text': r.get('error') or 'Run failed'})
        if r['state'] in ('done', 'stopped'):
            out.append({'ts': t + 600, 'kind': 'system', 'text': 'Stopped' if r['state'] == 'stopped' else 'Done'})
        return out

    def derive(self, i):
        if i.get('column_source') == 'manual':
            return
        ws = i['workspaces']
        if any(w.get('state') == 'waiting' for w in ws) or i.get('ci_red'):
            c = 'attention'
        elif any(w.get('live') or (w.get('run') or {}).get('state') in ('running', 'queued') for w in ws):
            c = 'running'
        elif any(p.get('state') == 'OPEN' for w in ws for p in w.get('prs', [])):
            c = 'review'
        elif not ws:
            c = 'todo'
        else:
            c = 'done'
        i['column'] = c

    def profile(self, name):
        return next((p for p in self.b['capabilities']['profiles'] if p['name'] == name), None)

    def recount(self):
        caps = self.b['capabilities']
        for p in caps['profiles']:
            p['running'] = p['queued'] = 0
        for i in self.b['issues']:
            for w in i['workspaces']:
                r = w.get('run')
                if r and r['state'] in ('running', 'queued'):
                    p = self.profile(r['profile'])
                    if p:
                        p['running' if r['state'] == 'running' else 'queued'] += 1
        for a in self.b['agents']:
            p = self.profile(a['profile'])
            if p:
                a['running'] = p['running']
        for p in self.b['projects']:
            p['issue_count'] = sum(1 for i in self.b['issues'] if i.get('project_id') == p['id'] and not i.get('archived'))

    def tick(self):
        now = time.time()
        for i in self.b['issues']:
            for w in i['workspaces']:
                r = w.get('run')
                if not r:
                    continue
                if r['state'] == 'running':
                    r['cost_usd'] = round(min(r['budget_usd'], r['cost_usd'] + 0.03), 2)
                    log = self.logs.setdefault(r['id'], [])
                    if len(log) < 60:
                        n = len(log)
                        log.append({'ts': now, 'kind': ('tool', 'text', 'result')[n % 3],
                                    'text': (f'Edit web/js/file{n}.js', f'Step {n}: one place done, on to the next.', 'ok')[n % 3]})
                    if r.get('_until') and now > r['_until']:
                        r['state'] = 'done'
                        r['ended_at'] = now
                        w['live'] = False
                        w['state'] = 'done'
                        log.append({'ts': now, 'kind': 'system', 'text': 'Done'})
                        self.event('run_done', i, f'{i["title"]} · run finished')
                        self.start_queued()
        for i in self.b['issues']:
            self.derive(i)
        self.recount()
        self.b['now'] = now

    def start_queued(self):
        for i in self.b['issues']:
            for w in i['workspaces']:
                r = w.get('run')
                if r and r['state'] == 'queued' and not self.busy(r['profile'], exclude=r['id']):
                    r['state'] = 'running'
                    r['started_at'] = time.time()
                    r['_until'] = time.time() + RUN_SECONDS
                    w['live'] = True
                    w['state'] = 'running'
                    self.logs[r['id']] = self.seed_log(r)
                    return

    def busy(self, profile, exclude=''):
        p = self.profile(profile)
        n = sum(1 for i in self.b['issues'] for w in i['workspaces']
                if (w.get('run') or {}).get('profile') == profile and w['run']['state'] == 'running' and w['run']['id'] != exclude)
        return n >= (p or {}).get('cap', 1)

    def event(self, kind, i, text):
        self.b['events'].append({'id': int(time.time() * 1000) % 10_000_000, 'ts': time.time(), 'kind': kind,
                                 'ref': f'issue:{i["id"]}', 'text': text, 'major': False, 'seen': False})

    def start_run(self, i, profile, budget, mode, repo=None):
        p = self.profile(profile)
        if not p:
            raise ApiErr(400, f'No such profile: {profile}')
        if mode == 'bypassPermissions':
            raise ApiErr(400, 'bypassPermissions is not allowed')
        repo = repo or i.get('repo')
        caps_repo = next((r for r in self.b['capabilities']['repos'] if r['name'] == repo or r['short'] == repo), None)
        if not caps_repo or not caps_repo.get('path'):
            raise ApiErr(400, f'No local checkout of {repo or "(no repo chosen)"} found')
        rid = self.nid('r_')
        slug = (i.get('key') or i['id']).lower()
        queued = self.busy(profile)
        r = {'id': rid, 'state': 'queued' if queued else 'running', 'profile': profile, 'model': p['model'],
             'cost_usd': 0.0, 'budget_usd': budget, 'permission_mode': mode,
             'worktree': f'{caps_repo["short"]}/.claude/worktrees/hub-{slug}', 'branch': f'hub/{slug}',
             'started_at': None if queued else time.time(), 'ended_at': None, 'error': '', 'session_id': rid + '-sess'}
        if not queued:
            r['_until'] = time.time() + RUN_SECONDS
        label = {'opus': 'Opus 5.5', 'sonnet': 'Sonnet 5.5', 'codex': 'Codex gpt-6.3'}.get(profile, p['label'])
        w = {'id': 'w_' + rid, 'source': 'hub-run', 'native_id': rid, 'model': label, 'state': r['state'],
             'live': not queued, 'branch': r['branch'], 'worktree': r['worktree'], 'open_url': '', 'progress': None,
             'prs': [], 'report': '', 'last_at': time.time(), 'run': r}
        i['workspaces'].append(w)
        i.setdefault('runs', []).append(r)
        self.logs[rid] = self.seed_log(r) if not queued else [{'ts': time.time(), 'kind': 'system', 'text': 'Queued, waiting for a free slot'}]
        self.event('run_start', i, f'{i["title"]} · sent to {p["label"]}')
        return r

    # ---- routes -------------------------------------------------------------------------------
    def handle(self, method, path, q, body):
        self.tick()
        b = self.b
        seg = [urllib.parse.unquote(s) for s in path.split('/') if s][2:]  # after api/v2
        if method == 'GET' and seg == ['board']:
            out = copy.deepcopy(b)
            for i in out['issues']:
                for w in i['workspaces']:
                    if w.get('run'):
                        w['run'].pop('_until', None)
                for r in i.get('runs', []):
                    r.pop('_until', None)
            return out
        if method == 'GET' and seg == ['search']:
            t = (q.get('q', [''])[0]).strip().lower()
            res = []
            if t:
                for i in b['issues']:
                    hay = ' '.join(filter(None, [i['title'], i.get('key'), i.get('body')] + [w.get('report') or '' for w in i['workspaces']])).lower()
                    if t in hay:
                        hit = next((w['report'] for w in i['workspaces'] if t in (w.get('report') or '').lower()), '')
                        res.append({'kind': 'issue', 'id': i['id'], 'title': i['title'], 'sub': 'mock search', 'hit': hit, 'href': f'#/i/{i["id"]}'})
                for d in self.docs.values():
                    if t in d['title'].lower() or t in d['html'].lower():
                        res.append({'kind': 'doc', 'id': d['id'], 'title': d['title'], 'sub': 'doc body', 'hit': '', 'href': f'#/d/{d["id"]}'})
            return {'results': res[:30]}
        if method == 'GET' and len(seg) == 2 and seg[0] == 'runs':
            r = self.find_run(seg[1])
            tail = int(q.get('tail', ['200'])[0])
            return {'run': {k: v for k, v in r.items() if k != '_until'}, 'log': self.logs.get(r['id'], [])[-tail:]}
        if method == 'GET' and len(seg) == 2 and seg[0] == 'docs':
            d = self.docs.get(seg[1])
            if not d:
                raise ApiErr(404, 'No such doc')
            links = [{'issue_id': i['id']} for i in b['issues'] if any(x['id'] == d['id'] for x in i['docs'])]
            links += [{'project_id': p['id']} for p in b['projects'] if any(x['id'] == d['id'] for x in p.get('docs', []))]
            return {'doc': {k: v for k, v in d.items() if k != 'html'}, 'links': links}
        if method == 'POST' and seg == ['issues']:
            title = (body.get('title') or '').strip()
            if not title:
                raise ApiErr(400, 'The title cannot be empty')
            pid = body.get('project_id')
            if pid and not self.project(pid):
                raise ApiErr(404, 'No such requirement')
            iid = self.nid('i_user_')
            i = {'id': iid, 'key': '', 'title': title, 'type': 'task', 'project_id': pid, 'repo': self.short(body.get('repo')),
                 'column': 'todo', 'column_source': 'derived', 'needs': '', 'ci_red': False, 'last_step': '', 'context': None,
                 'membership': {'source': 'manual' if pid else 'inbox', 'evidence': 'created by hand', 'locked': bool(pid)},
                 'state_guessed': False, 'workspaces': [], 'docs': [], 'runs': [], 'archived': False,
                 'created_by': 'user', 'body': body.get('body') or '', 'last_at': time.time()}
            out = {'ok': True, 'issue_id': iid}
            if body.get('then') == 'dispatch':
                if not body.get('profile'):
                    raise ApiErr(400, 'Choose a profile to dispatch')
                b['issues'].append(i)
                try:
                    out['run'] = self.start_run(i, body['profile'], float(body.get('budget_usd') or 3), body.get('permission_mode') or 'acceptEdits', body.get('repo'))
                except ApiErr:
                    b['issues'].remove(i)
                    raise
            else:
                b['issues'].append(i)
            self.derive(i)
            return out
        if method == 'PATCH' and len(seg) == 2 and seg[0] == 'issues':
            i = self.issue(seg[1]) or self.missing('task')
            if 'title' in body:
                i['title'] = body['title']
            if 'body' in body:
                i['body'] = body['body']
            if 'column' in body:
                c = body['column']
                if c is None:
                    i['column_source'] = 'derived'
                    self.derive(i)
                elif c in COLS:
                    i['column'] = c
                    i['column_source'] = 'manual'
                else:
                    raise ApiErr(400, f'No such column: {c}')
            if 'archived' in body:
                i['archived'] = bool(body['archived'])
            if 'project_id' in body:
                self.set_project(i, body['project_id'])
            return {'ok': True}
        if method == 'POST' and seg == ['sessions', 'move']:
            src, _, native = (body.get('session') or '').partition(':')
            target = body.get('target')
            owner = next((i for i in b['issues'] for w in i['workspaces'] if w['source'] == src and w['native_id'] == native), None)
            if not owner:
                raise ApiErr(404, 'No such conversation')
            w = next(w for w in owner['workspaces'] if w['source'] == src and w['native_id'] == native)
            if target and target.startswith('issue:'):
                dest = self.issue(target[6:]) or self.missing('task')
                owner['workspaces'].remove(w)
                dest['workspaces'].append(w)
                self.derive(dest)
            elif target and target.startswith('project:'):
                if len(owner['workspaces']) > 1:
                    owner['workspaces'].remove(w)
                    ni = copy.deepcopy(owner)
                    ni.update({'id': self.nid('i_moved_'), 'workspaces': [w], 'docs': [], 'runs': [], 'column_source': 'derived'})
                    b['issues'].append(ni)
                    owner = ni
                self.set_project(owner, target[8:])
            elif target == 'inbox':
                self.set_project(owner, 'inbox')
            elif target is None:
                owner['membership']['locked'] = False
            else:
                raise ApiErr(400, 'Bad target')
            self.derive(owner)
            return {'ok': True}
        if method == 'POST' and seg == ['projects']:
            title = (body.get('title') or '').strip()
            if not title:
                raise ApiErr(400, 'The requirement name cannot be empty')
            pid = self.nid('p_user_')
            b['projects'].append({'id': pid, 'key': body.get('key') or '', 'title': title, 'color': '#6cc3e0', 'source': 'manual',
                                  'evidence': 'created by hand', 'pinned': True, 'issue_count': 0, 'repos': [], 'last_at': time.time(),
                                  'archived': False, 'docs': []})
            return {'ok': True, 'project_id': pid}
        if method == 'PATCH' and len(seg) == 2 and seg[0] == 'projects':
            p = self.project(seg[1]) or self.missing('requirement')
            for k in ('title', 'pinned', 'archived'):
                if k in body:
                    p[k] = body[k]
            return {'ok': True}
        if method == 'POST' and seg == ['inbox', 'accept']:
            i = self.issue(body.get('issue_id')) or self.missing('task')
            self.set_project(i, body.get('project_id'))
            b['inbox_suggestions'] = [s for s in b['inbox_suggestions'] if s['issue_id'] != i['id']]
            return {'ok': True}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'issues' and seg[2] == 'dispatch':
            i = self.issue(seg[1]) or self.missing('task')
            r = self.start_run(i, body.get('profile'), float(body.get('budget_usd') or 3), body.get('permission_mode') or 'acceptEdits', body.get('repo'))
            if body.get('note'):
                self.logs[r['id']].insert(1, {'ts': time.time(), 'kind': 'system', 'text': 'More details: ' + body['note']})
            self.derive(i)
            return {'ok': True, 'run': {k: v for k, v in r.items() if k != '_until'}}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'runs' and seg[2] == 'stop':
            r = self.find_run(seg[1])
            if r['state'] not in ('running', 'queued'):
                raise ApiErr(409, 'This run has already stopped')
            r['state'] = 'stopped'
            r['ended_at'] = time.time()
            for i in b['issues']:
                for w in i['workspaces']:
                    if w.get('run') is r:
                        w['live'] = False
                        w['state'] = 'stopped'
            self.logs.setdefault(r['id'], []).append({'ts': time.time(), 'kind': 'system', 'text': 'You stopped this run'})
            self.start_queued()
            return {'ok': True}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'runs' and seg[2] == 'message':
            r = self.find_run(seg[1])
            text = (body.get('text') or '').strip()
            if not text:
                raise ApiErr(400, 'The message cannot be empty')
            if r['state'] in ('running', 'queued'):
                raise ApiErr(409, 'It is still running; wait until it stops to send')
            r['state'] = 'running'
            r['ended_at'] = None
            r['error'] = ''
            r['_until'] = time.time() + RUN_SECONDS
            for i in b['issues']:
                for w in i['workspaces']:
                    if w.get('run') is r:
                        w['live'] = True
                        w['state'] = 'running'
                        w['report'] = ''
            self.logs.setdefault(r['id'], []).append({'ts': time.time(), 'kind': 'system', 'text': 'You said: ' + text})
            return {'ok': True}
        if method == 'POST' and seg == ['docs']:
            title = (body.get('title') or '').strip()
            if not title:
                raise ApiErr(400, 'The title cannot be empty')
            path = body.get('path') or ''
            content = body.get('content')
            if path:
                path = os.path.expanduser(path)
                if not os.path.isabs(path) or not os.path.isfile(path):
                    raise ApiErr(400, f'File not found: {path}')
                content = open(path, encoding='utf-8', errors='replace').read()
            if content is None:
                raise ApiErr(400, 'Give a file path or content')
            if body.get('format') == 'md':
                content = '<pre style="white-space:pre-wrap;font:14px/1.6 system-ui">' + html.escape(content) + '</pre>'
            did = self.nid('d_')
            url = f'http://127.0.0.1:{self.content_port}/d/{did}/'
            d = {'id': did, 'title': title, 'kind': body.get('kind') or 'note', 'url': url}
            self.docs[did] = dict(d, html=content)
            if body.get('issue_id'):
                (self.issue(body['issue_id']) or self.missing('task'))['docs'].append(d)
            elif body.get('project_id'):
                (self.project(body['project_id']) or self.missing('requirement')).setdefault('docs', []).append(d)
            return {'ok': True, 'doc_id': did, 'url': url}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'docs' and seg[2] == 'link':
            d = self.docs.get(seg[1]) or self.missing('doc')
            ref = {k: v for k, v in d.items() if k in ('id', 'title', 'kind', 'url')}
            owner = self.issue(body['issue_id']) if body.get('issue_id') else self.project(body.get('project_id'))
            if not owner:
                self.missing('task or requirement')
            lst = owner.setdefault('docs', [])
            if body.get('unlink'):
                owner['docs'] = [x for x in lst if x['id'] != d['id']]
            elif not any(x['id'] == d['id'] for x in lst):
                lst.append(ref)
            return {'ok': True}
        if method == 'POST' and seg == ['events', 'seen']:
            ids = set(body.get('ids') or [])
            for e in b['events']:
                if e['id'] in ids:
                    e['seen'] = True
            return {'ok': True}
        raise ApiErr(404, f'The mock API has no {method} {path}')

    def short(self, repo):
        r = next((x for x in self.b['capabilities']['repos'] if x['name'] == repo), None)
        return r['short'] if r else repo

    def set_project(self, i, pid):
        if pid is None:
            i['membership']['locked'] = False
            return
        if pid == 'inbox':
            i['project_id'] = None
        else:
            if not self.project(pid):
                raise ApiErr(404, 'No such requirement')
            i['project_id'] = pid
        i['membership'] = {'source': 'manual', 'evidence': 'put here by you', 'locked': True}

    def find_run(self, rid):
        for i in self.b['issues']:
            for w in i['workspaces']:
                if (w.get('run') or {}).get('id') == rid:
                    return w['run']
        raise ApiErr(404, 'No such run')

    def missing(self, what):
        raise ApiErr(404, f'No such {what}')


class ApiErr(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code
        self.msg = msg


def make_app(mock, port):
    class App(BaseHTTPRequestHandler):
        def log_message(self, fmt, *a):
            pass

        def send(self, code, data, ctype='application/json; charset=utf-8'):
            raw = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(raw)

        def api(self, method):
            u = urllib.parse.urlsplit(self.path)
            body = {}
            if method != 'GET':
                origin = self.headers.get('Origin')
                if self.headers.get('X-Agent-Hub') != '1' or (origin and origin not in (f'http://127.0.0.1:{port}', f'http://localhost:{port}')):
                    return self.send(403, {'ok': False, 'error': 'Writes must come from the board (missing X-Agent-Hub, or wrong origin)'})
                n = int(self.headers.get('Content-Length') or 0)
                try:
                    body = json.loads(self.rfile.read(n) or b'{}')
                except ValueError:
                    return self.send(400, {'ok': False, 'error': 'The request body is not JSON'})
            try:
                with LOCK:
                    out = mock.handle(method, u.path, urllib.parse.parse_qs(u.query), body)
                self.send(200, out)
            except ApiErr as e:
                self.send(e.code, {'ok': False, 'error': e.msg})

        def do_GET(self):
            u = urllib.parse.urlsplit(self.path)
            if u.path.startswith('/api/v2/'):
                return self.api('GET')
            rel = u.path.lstrip('/') or 'index.html'
            f = os.path.realpath(os.path.join(WEB, rel))
            if not f.startswith(WEB + os.sep) or not os.path.isfile(f) or '/dev/' in f[len(WEB):]:
                return self.send(404, b'not found', 'text/plain')
            self.send(200, open(f, 'rb').read(), TYPES.get(os.path.splitext(f)[1], 'application/octet-stream'))

        def do_POST(self):
            self.api('POST')

        def do_PATCH(self):
            self.api('PATCH')

    return App


def make_content(mock):
    class Content(BaseHTTPRequestHandler):
        def log_message(self, fmt, *a):
            pass

        def do_GET(self):
            parts = [p for p in self.path.split('/') if p]
            d = mock.docs.get(parts[1]) if len(parts) >= 2 and parts[0] == 'd' else None
            if not d:
                self.send_response(404)
                self.end_headers()
                return
            page = d['html'] if '<html' in d['html'].lower() else (
                '<!DOCTYPE html><meta charset="utf-8"><body style="font:15px/1.6 system-ui;padding:24px;color:#172b4d;background:#fff">'
                + d['html'])
            raw = page.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    return Content


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=18962)
    ap.add_argument('--content-port', type=int, default=18963)
    a = ap.parse_args()
    mock = Mock(a.content_port)
    content = ThreadingHTTPServer(('127.0.0.1', a.content_port), make_content(mock))
    threading.Thread(target=content.serve_forever, daemon=True).start()
    app = ThreadingHTTPServer(('127.0.0.1', a.port), make_app(mock, a.port))
    print(f'Mock API: http://127.0.0.1:{a.port}/  content port: {a.content_port}', flush=True)
    app.serve_forever()


if __name__ == '__main__':
    main()
