"""The old hub's data and its /api/state payload, with behaviour parity.

Stores (JSON for now, the live proxy reads registry.json):
  <data>/registry.json   progress pages and manual cards
  <data>/overrides.json  {session_id: 'keep' | 'archive'} set by hand
Every load-modify-save goes through edit_registry() / edit_overrides(), which hold an fcntl lock on
<data>/<name>.lock (and a process lock, so threads and the CLI do not lose each other's writes).

state_payload() returns exactly what the old hub's GET /api/state returned.
"""
from __future__ import annotations

import contextlib
import fcntl
import glob
import json
import os
import re
import socket
import threading
import time

from . import config, github
from . import locale_zh_matchers as ZHM

# ---------------------------------------------------------------- small helpers


def now():
    return time.strftime('%Y-%m-%dT%H:%M:%S%z')


def read_json(f):
    try:
        with open(f, encoding='utf-8') as fh:
            return json.load(fh)
    except Exception:
        return None


def listening(port, host='127.0.0.1', t=0.3):
    with socket.socket() as s:
        s.settimeout(t)
        return s.connect_ex((host, port)) == 0


# ---------------------------------------------------------------- locked JSON stores

_plock = threading.RLock()
_depth = {}


@contextlib.contextmanager
def locked(name):
    """Exclusive lock across threads and processes. Re-entrant within one thread."""
    with _plock:
        key = name
        if key not in _depth:
            d = config.get().data_dir
            os.makedirs(d, exist_ok=True)
            fd = os.open(os.path.join(d, name + '.lock'), os.O_RDWR | os.O_CREAT, 0o644)
            fcntl.flock(fd, fcntl.LOCK_EX)
            _depth[key] = (1, fd)
            try:
                yield
            finally:
                _depth.pop(key, None)
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                finally:
                    os.close(fd)
        else:
            n, fd = _depth[key]
            _depth[key] = (n + 1, fd)
            try:
                yield
            finally:
                _depth[key] = (n, fd)


def _write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def load():
    try:
        with open(config.get().registry_path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return []


def save(items):
    with locked('registry'):
        _write_json(config.get().registry_path, items)


@contextlib.contextmanager
def edit_registry():
    """with edit_registry() as items: ...  -> saved on exit (unless an exception escapes)."""
    with locked('registry'):
        items = load()
        before = json.dumps(items, sort_keys=True)
        yield items
        if json.dumps(items, sort_keys=True) != before or not os.path.exists(config.get().registry_path):
            _write_json(config.get().registry_path, items)


def load_ovr():
    try:
        with open(config.get().overrides_path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {}


def save_ovr(o):
    with locked('overrides'):
        _write_json(config.get().overrides_path, o)


@contextlib.contextmanager
def edit_overrides():
    with locked('overrides'):
        o = load_ovr()
        before = json.dumps(o, sort_keys=True)
        yield o
        if json.dumps(o, sort_keys=True) != before or not os.path.exists(config.get().overrides_path):
            _write_json(config.get().overrides_path, o)


def assign_ports(items):
    """Give every item with a progress dir a fixed live port; one dir keeps one port."""
    used = {i.get('live_port') for i in items if i.get('live_port')}
    changed = False
    for i in items:
        if i.get('live_port') or not i.get('dir'):
            continue
        same = next((j for j in items if j.get('live_port') and j.get('dir') == i['dir']), None)
        if same:
            i['live_port'] = same['live_port']
            changed = True
            continue
        for p in config.get().live_ports:
            if p not in used and not listening(p):
                i['live_port'] = p
                used.add(p)
                changed = True
                break
    return changed


# ---------------------------------------------------------------- progress pages


def summary(it):
    from . import live
    cfg_ = config.get()
    d = it.get('dir') or '/nonexistent'
    out = dict(it)
    steps = []
    try:
        with open(os.path.join(d, 'progress.jsonl'), encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        steps.append(json.loads(line))
                    except Exception:
                        pass
    except Exception:
        out['missing'] = True
    c = {'PASS': 0, 'FAIL': 0, 'RUNNING': 0, 'DONE': 0}
    latest = {}
    for s in steps:
        latest[s.get('step', '')] = s.get('status', '')   # one count per step, its latest status
    for st in latest.values():
        c[st] = c.get(st, 0) + 1
    out['counts'] = c
    out['total'] = len(latest)
    out['last'] = steps[-1] if steps else None
    out['recent'] = steps[-4:][::-1]
    try:
        out['mtime'] = os.path.getmtime(os.path.join(d, 'progress.jsonl'))
    except Exception:
        out['mtime'] = 0
    try:
        with open(os.path.join(d, 'shots', 'manifest.json'), encoding='utf-8') as f:
            m = json.load(f)
        out['shots'] = len(m)
        out['diffs'] = sum(1 for x in m if (x.get('diff') or 'none') not in ('none', *ZHM.NO_DIFF_WORDS))
        last = m[-1] if m else None
        out['thumb'] = (last.get('actual') or last.get('design')) if last else None
    except Exception:
        out['shots'] = 0
        out['diffs'] = 0
        out['thumb'] = None
    cfg = read_json(os.path.join(d, 'config.json')) or {}
    out['kind'] = cfg.get('kind') or 'ui'
    if out['kind'] != 'ui':
        rep = read_json(os.path.join(d, 'report.json')) or {}
        rows = [r for sec in rep.get('sections', []) for r in sec.get('rows', [])]
        out['report'] = {'has': bool(rep), 'pass': sum(1 for r in rows if r.get('status') in ('PASS', 'DONE')),
                         'fail': sum(1 for r in rows if r.get('status') == 'FAIL'),
                         'warn': sum(1 for r in rows if r.get('status') in ('WARN', 'PENDING'))}
    out['livestat'] = live.live_status(it)
    o = it.get('owner') or {}
    out['owner'] = {'session': o.get('session') or it.get('session') or '', 'session_id': o.get('session_id') or '',
                    'model': o.get('model') or ''}
    last = out['last'] or {}
    if it.get('manual') and not os.path.isfile(os.path.join(d, 'progress.jsonl')):
        try:
            out['mtime'] = time.mktime(time.strptime((it.get('touched') or it.get('added') or '')[:19],
                                                     '%Y-%m-%dT%H:%M:%S'))
        except Exception:
            out['mtime'] = 0
        if it.get('note'):
            out['last'] = last = {'step': 'Registered', 'status': 'RUNNING', 'text': it['note']}
    out['kept'] = bool(it.get('keep'))
    if it.get('keep'):
        out['archived'] = None
    elif it.get('archived'):
        out['archived'] = 'pinned'
    elif last.get('status') == 'DONE':
        out['archived'] = 'done'
    elif out['mtime'] and time.time() - out['mtime'] > cfg_.archive_idle_s:
        out['archived'] = 'idle'
    else:
        out['archived'] = None
    return out


# ---------------------------------------------------------------- Claude Desktop sessions


def model_name(m):
    x = re.match(r'claude-([a-z]+)-(\d+)-(\d+)', m or '')
    return f"{x.group(1).capitalize()} {x.group(2)}.{x.group(3)}" if x else (m or '')


_sess_cache = {}


def read_session(f):
    try:
        mt = os.path.getmtime(f)
    except Exception:
        return None
    hit = _sess_cache.get(f)
    if hit and hit[0] == mt:
        return hit[1]
    d = read_json(f)
    _sess_cache[f] = (mt, d)
    return d


_turn_cache = {}


def turn_open(cli):
    """True while the session's CLI transcript ends inside a turn (its last message is not a finished reply)."""
    if not cli:
        return None
    hits = glob.glob(os.path.join(config.get().claude_projects, '*', cli + '.jsonl'))
    if not hits:
        return None
    f = hits[0]
    try:
        mt = os.path.getmtime(f)
    except Exception:
        return None
    if time.time() - mt > config.get().running_max_s:
        return False
    hit = _turn_cache.get(f)
    if hit and hit[0] == mt:
        return hit[1]
    try:
        with open(f, 'rb') as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - 262144))
            tail = fh.read().splitlines()
    except Exception:
        return None
    res = None
    for line in reversed(tail):
        try:
            j = json.loads(line)
        except Exception:
            continue
        if j.get('type') not in ('assistant', 'user'):
            continue
        m = j.get('message') or {}
        res = not (j['type'] == 'assistant' and m.get('stop_reason') == 'end_turn')
        break
    _turn_cache[f] = (mt, res)
    return res


def session_title(d):
    t = (d.get('title') or '').strip()
    if t.startswith('/'):                      # an auto title that is only the slash command typed first
        t = t.split(' ', 1)[1].strip() if ' ' in t else ''
    if not t:
        w = (d.get('turnWrapUp') or {}).get('description') or ''
        t = (w[:48] + '…') if len(w) > 48 else w
    return t or d.get('worktreeName') or os.path.basename(d.get('cwd') or '') or d.get('sessionId', '')


def session_list():
    cfg = config.get()
    now_ms = time.time() * 1000
    out = []
    for f in glob.glob(os.path.join(cfg.sessions_root, '*', '*', 'local_*.json')):
        d = read_session(f)
        if not isinstance(d, dict) or d.get('recordKind', 'ccd') != 'ccd':
            continue
        la = d.get('lastActivityAt') or d.get('createdAt') or 0
        if now_ms - la > cfg.session_window_s * 1000:
            continue
        running = bool(turn_open(d.get('lastAssistantCliSessionId') or d.get('cliSessionId'))) and not d.get('isArchived')
        pts = d.get('postTurnSummary') or {}
        fresh = not d.get('postTurnSummaryFor') or d.get('postTurnSummaryFor') == d.get('lastAssistantUuid')
        waiting = (not running and fresh and (pts.get('status_category') == 'blocked' or bool(pts.get('needs_action')))
                   and not d.get('isArchived')) or bool(d.get('interruptedAwaitingPerson'))
        state = ('running' if running else 'waiting' if waiting else 'archived' if d.get('isArchived')
                 else (pts.get('status_category') or 'idle'))
        report = (d.get('turnWrapUp') or {}).get('description') or pts.get('status_detail') or ''
        sp = d.get('spawnedFrom') or {}
        cwd = d.get('cwd') or ''
        prog = os.path.join(cwd, '.live-progress')
        out.append({'id': d.get('sessionId'), 'title': session_title(d), 'model': model_name(d.get('model')),
                    'effort': d.get('effort') or '', 'cwd': cwd, 'branch': d.get('branch') or '',
                    'worktree': d.get('worktreeName') or '', 'state': state, 'live': state in ('running', 'waiting'),
                    'needs': pts.get('needs_action') or '', 'report': report, 'last': la / 1000,
                    'parent': sp.get('sessionId') or '', 'archived': bool(d.get('isArchived')),
                    'root': (d.get('startChain') or {}).get('firstSessionId') or sp.get('sessionId') or d.get('sessionId'),
                    'prs': [{'url': p.get('url'), 'repo': p.get('repo'), 'number': p.get('prNumber')}
                            for p in (d.get('prs') or []) if p.get('url')],
                    'progress': prog if os.path.isfile(os.path.join(prog, 'progress.jsonl')) else None})
    ovr = load_ovr()
    for x in out:
        x['override'] = ovr.get(x['id'])
    titles = {s['id']: s['title'] for s in out}
    for s in out:
        s['parent_title'] = titles.get(s['parent'], '')
    out.sort(key=lambda s: s['last'], reverse=True)
    return out


def auto_pages(sessions):
    """Register each session's .live-progress folder (once), so it gets a live port and a detail page."""
    known = load()
    have = {i.get('dir') for i in known}
    if not any(s.get('progress') and s['progress'] not in have for s in sessions):
        return {i.get('dir'): i['id'] for i in known}
    with edit_registry() as items:
        dirs = {i.get('dir') for i in items}
        changed = False
        for s in sessions:
            d = s.get('progress')
            if not d or d in dirs:
                continue
            cfg = read_json(os.path.join(d, 'config.json')) or {}
            base = re.sub(r'[^a-z0-9-]+', '-', (s['worktree'] or s['id']).lower()).strip('-')[:40] or 'page'
            pid = base
            n = 2
            while any(i['id'] == pid for i in items):
                pid = f'{base}-{n}'
                n += 1
            items.append({'id': pid, 'title': cfg.get('title') or s['title'], 'dir': d, 'session': s['title'],
                          'added': now(), 'auto': True,
                          'owner': {'session': s['title'], 'session_id': s['id'], 'model': s['model']}})
            dirs.add(d)
            changed = True
        if changed:
            assign_ports(items)
        result = {i.get('dir'): i['id'] for i in items}
    return result


# ---------------------------------------------------------------- requirements

TICKET = re.compile(r'\b([A-Z][A-Z0-9]+-\d+)\b')
URGENCY = {'waiting': 0, 'failed': 1, 'running': 2, 'page': 3, 'review_ready': 4, 'completed': 5, 'idle': 6, 'archived': 7}


def side_of(path, kind=None):
    p = (path or '').lower()
    if kind in ('backend',):
        return 'Backend'
    if kind in ('e2e',):
        return 'E2E'
    if 'h5' in p or 'frontend' in p or '/fe-' in p:
        return 'Frontend'
    if 'backend' in p or '/be-' in p or 'worker' in p or 'knowledge-base' in p or 'warehouse' in p:
        return 'Backend'
    return ''


# PRs named in a progress page ("#3078", "h5 #3123", "DATA #709"): read their real state so a page an
# agent stopped updating is flagged as out of date instead of being trusted.
# Example hints for the phase-1 page (repo word before '#123' -> owner/repo); real repos come from config.repos.
REPO_HINTS = [(re.compile(r'\bh5\b', re.I), 'acme/acme-h5'),
              (re.compile(r'\b(data|dwh|acme-data|warehouse)\b', re.I), 'acme/acme-data')]
DEFAULT_REPO = 'acme/acme-backend'
PR_REF = re.compile(r'(?:\b([A-Za-z][\w-]*)\s+)?#(\d{2,5})\b')
OPEN_WORDS = ('PENDING', 'WARN', 'RUNNING', 'open') + ZHM.OPEN_WORDS


def page_pr_refs(pg, known):
    """known: {(repo, number): url} from the requirement's sessions."""
    rep = read_json(os.path.join(pg.get('dir') or '/nonexistent', 'report.json')) or {}
    refs = []
    seen = set()
    for sec in rep.get('sections', []):
        for row in sec.get('rows', []):
            text = ' '.join(str(row.get(k) or '') for k in ('name', 'value', 'note'))
            for m in PR_REF.finditer(text):
                hint, num = m.group(1) or '', int(m.group(2))
                repo = (next((r for rx, r in REPO_HINTS if rx.search(hint)), None)
                        or next((r for rx, r in REPO_HINTS if rx.search(row.get('name') or '')), None) or DEFAULT_REPO)
                url = known.get((repo, num)) or f'https://github.com/{repo}/pull/{num}'
                if url in seen:
                    continue
                seen.add(url)
                info = github.pr_info(url)
                said = (row.get('status') or '') + ' ' + text
                claims_open = any(w.lower() in said.lower() for w in OPEN_WORDS) and row.get('status') not in ('PASS', 'DONE')
                state = (info or {}).get('state')
                refs.append({'label': f"{repo.split('/')[-1]}#{num}", 'url': url, 'state': state, 'row': row.get('name'),
                             'says': row.get('value') or row.get('status'),
                             'stale': bool(state in ('MERGED', 'CLOSED') and claims_open)})
    return refs


def state_payload():
    sessions = session_list()
    auto_pages(sessions)
    pages = [summary(i) for i in load()]
    byid = {x['id']: x for x in sessions}

    # requirement key: spawn root, unless the session names a ticket the root does not
    def key_of(x):
        root = byid.get(x['root'])
        t = TICKET.findall(x['title'])
        rt = TICKET.findall(root['title']) if root else []
        if root and x['id'] != root['id'] and t and not set(t) & set(rt):
            return x['id']
        return x['root'] if root else x['id']

    reqs = {}
    for x in sessions:
        k = key_of(x)
        r = reqs.setdefault(k, {'key': k, 'sessions': [], 'pages': [], 'prs': []})
        repos = {(p.get('repo') or '').lower() for p in x['prs']}
        x['side'] = next((side_of('/' + rp) for rp in sorted(repos) if side_of('/' + rp)), '') or side_of(x['cwd'])
        if not x['title'] or x['title'] == x['worktree']:
            for p in x['prs']:
                info = github.cached(p['url'])
                if info and info.get('title'):
                    x['title'] = info['title']
                    break
        r['sessions'].append(x)
    # pages: by owner session id, else by the deepest session cwd that contains the page dir
    for pg in pages:
        sid = (pg.get('owner') or {}).get('session_id')
        target = byid.get(sid)
        if not target:
            best = None
            for x in sessions:
                c = x['cwd'].rstrip('/')
                if (c and pg.get('dir') and (pg['dir'] == c or pg['dir'].startswith(c + '/'))
                        and (not best or len(c) > len(best['cwd'])
                             or (len(c) == len(best['cwd']) and x['last'] > best['last']))):
                    best = x
            target = best
        pg['side'] = side_of((pg.get('dir') or '') + '/' + pg['id'], pg.get('kind'))
        if target:
            reqs[key_of(target)]['pages'].append(pg)
        else:
            reqs.setdefault('page:' + pg['id'], {'key': 'page:' + pg['id'], 'sessions': [], 'pages': [pg], 'prs': []})
    # PRs
    seen = set()
    for r in reqs.values():
        for x in r['sessions']:
            for pr in x['prs']:
                info = github.pr_info(pr['url']) if not x['archived'] else github.cached(pr['url'])
                pr['state'] = (info or {}).get('state') or ('LOADING' if not x['archived'] else None)
                if pr['url'] in seen:
                    continue
                seen.add(pr['url'])
                if info and info.get('state') == 'OPEN':
                    r['prs'].append({**info, 'repo': pr['repo'],
                                     'owner': {'id': x['id'], 'title': x['title'], 'model': x['model']}})
    out = []
    for r in reqs.values():
        ss, pgs = r['sessions'], r['pages']
        root = next((x for x in ss if x['id'] == r['key']), None) or (ss[0] if ss else None)
        r['title'] = root['title'] if root else (pgs[0]['title'] if pgs else r['key'])
        t = TICKET.findall(r['title'])
        r['tickets'] = sorted({tk for x in ss for tk in TICKET.findall(x['title'])} | set(t))
        states = [x['state'] for x in ss] + ['page' for p in pgs if not p.get('archived')]
        if any(p.get('last') and p['last'].get('status') == 'FAIL' and not p.get('archived') for p in pgs):
            states.append('failed')
        r['state'] = min(states, key=lambda st: URGENCY.get(st, 9)) if states else 'idle'
        r['live'] = r['state'] in ('waiting', 'failed', 'running', 'page') or bool(r['prs'])
        r['kept'] = any(x.get('override') == 'keep' for x in ss) or any(p.get('kept') for p in pgs)
        r['dropped'] = not r['kept'] and any(x.get('override') == 'archive' for x in ss
                                             if x['id'] == r['key'] or len(ss) == 1)
        if r['kept']:
            r['live'] = True          # set by hand: beats the automatic rules
        elif r['dropped']:
            r['live'] = False
        r['manual'] = any(p.get('manual') for p in pgs)
        r['last'] = max([x['last'] for x in ss] + [p.get('mtime') or 0 for p in pgs] + [0])
        r['needs'] = [{'id': x['id'], 'title': x['title'], 'needs': x['needs'] or x['report']}
                      for x in ss if x['state'] == 'waiting']
        r['models'] = sorted({x['model'] for x in ss if x['model']})
        r['sides'] = sorted({x.get('side') for x in ss + pgs if x.get('side')})
        known = {(p.get('repo'), p.get('number')): p.get('url') for x in ss for p in x['prs']}
        for pg in pgs:
            pg['prrefs'] = page_pr_refs(pg, known) if not pg.get('archived') else []
            pg['stale_prs'] = sum(1 for x in pg['prrefs'] if x['stale'])
            pg['idle_h'] = round((time.time() - (pg.get('mtime') or time.time())) / 3600, 1)
        ss.sort(key=lambda x: (URGENCY.get(x['state'], 9), -x['last']))
        pgs.sort(key=lambda p: (bool(p.get('archived')), -(p.get('mtime') or 0)))
        out.append(r)
    out.sort(key=lambda r: (not r['live'], URGENCY.get(r['state'], 9), -r['last']))
    prs = sorted([pr for r in out for pr in r['prs']], key=lambda p: p.get('updatedAt') or '', reverse=True)
    loading = sum(1 for u in seen if github.cached(u) is None)
    return {'requirements': out, 'prs': prs, 'now': time.time(), 'prs_loading': loading}
