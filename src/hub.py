#!/usr/bin/env python3
"""One live hub for every UI build's live progress page.

Automatic since 2026-12-18:
  - Cards come from Claude Desktop's own session records (claude-code-sessions/*/*/local_*.json): title, model,
    running / waiting on you / history, the PRs each session is tied to. No agent registers anything.
  - A session whose working folder has .live-progress/progress.jsonl gets that folder as its detail page.
  - Open PRs of those sessions are listed with CI and review state (gh, cached 90 s, read in the background).
  - The hub (and the live proxy) exit after 10 minutes with no running session and no open page; a
    UserPromptSubmit hook runs `hub.py ensure` so the next turn brings it back. It never opens a browser.

  hub.py ensure                      # start hub (127.0.0.1:18800) + live proxy if not running, print URL
  hub.py serve                       # run the hub in the foreground
  hub.py register --id X --title T --dir D --session "<conversation name>" --model "<model>" [--session-id local_…]
                                     # also assigns a fixed live port (18810-18889)
  hub.py owner --id X [--session …] [--model …] [--session-id …]   # change the owner of a card
  hub.py archive --id X / hub.py unarchive --id X                  # pin a card to history / back to in progress

  Manual, optional: discovery covers Claude Desktop sessions. An agent
  that is not one (Codex, a CLI run, a script) can register itself without --dir:
    hub.py register --id X --title T --session "<conversation name/agent>" --model M [--session-id …] [--note "…"]
  and repeat `register` to refresh its note and time. Keep or drop is manual and beats the automatic rules:
    hub.py keep    (--id X | --session-id local_…)   # stays under In progress until released
    hub.py archive (--id X | --session-id local_…)   # goes to History now
    hub.py release (--id X | --session-id local_…)   # back to the automatic rules
    hub.py unregister --id X
  hub.py unregister --id X

  History is automatic: a card whose last step is DONE, or whose progress.jsonl has not
  changed for 24 hours, is listed under History; a new step brings it back to In progress. `archive` pins it there.

  # THE BUILDING AGENT RUNS THIS EVERY TIME IT STARTS / RESTARTS / MOVES ITS BUILD SERVER:
  hub.py live --dir D --upstream http://127.0.0.1:<port> [--source <repo dir>] [--commit <sha>]
              [--fallback http://127.0.0.1:<port>]... [--cmd "<start command>"] [--pid N] [--by <agent>] [--note "..."]
  hub.py live --dir D --stopped      # the build server was stopped on purpose
  hub.py check (--id X | --dir D)    # coordinator: is the live page up? exit 0 = up, 1 = not; prints each view

Each progress dir holds progress.jsonl / config.json / shots/manifest.json and live.json (this
contract). config.json "actual" may be a path such as "/__qa?to=home": the pages resolve it against the
page's fixed live URL http://127.0.0.1:<live_port>, served by live-proxy.cjs, which forwards to whatever
upstream live.json names right now and makes it framable by the hub.
"""
import json, os, sys, time, socket, subprocess, argparse, mimetypes, urllib.parse, urllib.request, urllib.error
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
import socketserver


def _zh_matchers():
    """Chinese status words agents write, from agent_hub/locale_zh_matchers.py next to this file (absent: none)."""
    try:
        import importlib.util
        p = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'agent_hub', 'locale_zh_matchers.py')
        spec = importlib.util.spec_from_file_location('_hub_locale_zh', p)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return tuple(mod.OPEN_WORDS), tuple(mod.NO_DIFF_WORDS)
    except Exception:
        return (), ()


_ZH_OPEN, _ZH_NO_DIFF = _zh_matchers()

HOME = os.path.expanduser('~/.claude/live-hub')
REG = os.path.join(HOME, 'registry.json')
HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get('LIVE_HUB_PORT', '18800'))
URL = f'http://127.0.0.1:{PORT}/'
LIVE_PORTS = range(18810, 18890)
ARCHIVE_IDLE_S = 24 * 3600   # no progress for this long -> history
SESSIONS_ROOT = os.environ.get('LIVE_HUB_SESSIONS_ROOT') or os.path.expanduser('~/Library/Application Support/Claude/claude-code-sessions')
SESSION_WINDOW_S = 7 * 86400    # sessions shown (running, waiting or history) are those active this recently
RUNNING_MAX_S = 45 * 60         # an open turn whose transcript has not been written for this long is treated as dead
IDLE_EXIT_S = int(os.environ.get('LIVE_HUB_IDLE_EXIT_S', '600'))
PR_TTL_S = 90
PROXY_PID = os.path.join(HOME, 'live-proxy.pid')

def now(): return time.strftime('%Y-%m-%dT%H:%M:%S%z')

OVR = os.path.join(HOME, 'overrides.json')   # {session_id: 'keep' | 'archive'} set by hand
def load_ovr():
    try:
        with open(OVR) as f: return json.load(f)
    except Exception: return {}
def save_ovr(o):
    os.makedirs(HOME, exist_ok=True); tmp = OVR + '.tmp'
    with open(tmp, 'w') as f: json.dump(o, f, ensure_ascii=False, indent=1)
    os.replace(tmp, OVR)

def load():
    try:
        with open(REG) as f: return json.load(f)
    except Exception: return []

def save(items):
    os.makedirs(HOME, exist_ok=True)
    tmp = REG + '.tmp'
    with open(tmp, 'w') as f: json.dump(items, f, ensure_ascii=False, indent=1)
    os.replace(tmp, REG)

def listening(port, host='127.0.0.1', t=0.3):
    with socket.socket() as s:
        s.settimeout(t)
        return s.connect_ex((host, port)) == 0

def assign_ports(items):
    used = {i.get('live_port') for i in items if i.get('live_port')}
    changed = False
    for i in items:
        if i.get('live_port'): continue
        same = next((j for j in items if j.get('live_port') and j['dir'] == i['dir']), None)
        if same: i['live_port'] = same['live_port']; changed = True; continue   # one dir, one live URL
        for p in LIVE_PORTS:
            if p not in used and not listening(p):
                i['live_port'] = p; used.add(p); changed = True; break
    return changed

def read_json(f):
    try:
        with open(f, encoding='utf-8') as fh: return json.load(fh)
    except Exception: return None

_head_cache = {}
def git_head(src):
    if not src: return None
    hit = _head_cache.get(src)
    if hit and time.time() - hit[0] < 20: return hit[1]
    try: h = subprocess.run(['git', '-C', src, 'rev-parse', '--short=9', 'HEAD'], capture_output=True, text=True, timeout=3).stdout.strip() or None
    except Exception: h = None
    _head_cache[src] = (time.time(), h); return h

def live_status(it):
    """State of the page's live build: none | stopped | up | fallback | down (+ stale info)."""
    d = it.get('dir') or '/nonexistent'; j = read_json(os.path.join(d, 'live.json'))
    port = it.get('live_port')
    out = {'url': f'http://127.0.0.1:{port}' if port else None, 'proxy': bool(port and listening(port)), 'live': j}
    if not j: out['state'] = 'none'; return out
    try: out['updated'] = os.path.getmtime(os.path.join(d, 'live.json'))
    except Exception: pass
    if j.get('state') == 'stopped': out['state'] = 'stopped'; return out
    ups = [j.get('upstream')] + [f if isinstance(f, str) else (f or {}).get('upstream') for f in (j.get('fallbacks') or [])]
    out['state'] = 'down'; out['used'] = None
    for n, u in enumerate(ups):
        try: p = urllib.parse.urlparse(u or '')
        except Exception: continue
        if p.hostname in ('127.0.0.1', 'localhost') and listening(p.port or 80, p.hostname, 0.5):
            out['state'] = 'up' if n == 0 else 'fallback'; out['used'] = f'{p.scheme}://{p.netloc}'; break
    head = git_head(j.get('source'))
    if head and j.get('commit') and not head.startswith(j['commit'][:7]) and not j['commit'].startswith(head[:7]):
        out['stale'] = {'built': j['commit'], 'head': head}
    if not out['proxy']: out['state_note'] = 'The fixed-address proxy is not running: run hub.py ensure'
    return out

def summary(it):
    d = it.get('dir') or '/nonexistent'; out = dict(it); steps = []
    try:
        with open(os.path.join(d, 'progress.jsonl'), encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if line:
                    try: steps.append(json.loads(line))
                    except Exception: pass
    except Exception: out['missing'] = True
    c = {'PASS': 0, 'FAIL': 0, 'RUNNING': 0, 'DONE': 0}
    latest = {}
    for s in steps: latest[s.get('step', '')] = s.get('status', '')   # one count per step, its latest status
    for st in latest.values(): c[st] = c.get(st, 0) + 1
    out['counts'] = c; out['total'] = len(latest); out['last'] = steps[-1] if steps else None
    out['recent'] = steps[-4:][::-1]
    try: out['mtime'] = os.path.getmtime(os.path.join(d, 'progress.jsonl'))
    except Exception: out['mtime'] = 0
    try:
        with open(os.path.join(d, 'shots', 'manifest.json'), encoding='utf-8') as f: m = json.load(f)
        out['shots'] = len(m)
        out['diffs'] = sum(1 for x in m if (x.get('diff') or 'none') not in ('none', *_ZH_NO_DIFF))
        last = m[-1] if m else None
        out['thumb'] = (last.get('actual') or last.get('design')) if last else None
    except Exception: out['shots'] = 0; out['diffs'] = 0; out['thumb'] = None
    cfg = read_json(os.path.join(d, 'config.json')) or {}
    out['kind'] = cfg.get('kind') or 'ui'
    if out['kind'] != 'ui':
        rep = read_json(os.path.join(d, 'report.json')) or {}
        rows = [r for sec in rep.get('sections', []) for r in sec.get('rows', [])]
        out['report'] = {'has': bool(rep), 'pass': sum(1 for r in rows if r.get('status') in ('PASS', 'DONE')),
                         'fail': sum(1 for r in rows if r.get('status') == 'FAIL'),
                         'warn': sum(1 for r in rows if r.get('status') in ('WARN', 'PENDING'))}
    out['livestat'] = live_status(it)
    o = it.get('owner') or {}
    out['owner'] = {'session': o.get('session') or it.get('session') or '', 'session_id': o.get('session_id') or '',
                    'model': o.get('model') or ''}
    last = out['last'] or {}
    if it.get('manual') and not os.path.isfile(os.path.join(d, 'progress.jsonl')):
        try: out['mtime'] = time.mktime(time.strptime((it.get('touched') or it.get('added') or '')[:19], '%Y-%m-%dT%H:%M:%S'))
        except Exception: out['mtime'] = 0
        if it.get('note'): out['last'] = last = {'step': 'Registered', 'status': 'RUNNING', 'text': it['note']}
    out['kept'] = bool(it.get('keep'))
    if it.get('keep'): out['archived'] = None
    elif it.get('archived'): out['archived'] = 'pinned'
    elif last.get('status') == 'DONE': out['archived'] = 'done'
    elif out['mtime'] and time.time() - out['mtime'] > ARCHIVE_IDLE_S: out['archived'] = 'idle'
    else: out['archived'] = None
    return out


import glob, re, threading

def model_name(m):
    x = re.match(r'claude-([a-z]+)-(\d+)-(\d+)', m or '')
    return f"{x.group(1).capitalize()} {x.group(2)}.{x.group(3)}" if x else (m or '')

_sess_cache = {}
def read_session(f):
    try: mt = os.path.getmtime(f)
    except Exception: return None
    hit = _sess_cache.get(f)
    if hit and hit[0] == mt: return hit[1]
    d = read_json(f)
    _sess_cache[f] = (mt, d)
    return d

_turn_cache = {}
def turn_open(cli):
    """True while the session's CLI transcript ends inside a turn (its last message is not a finished reply)."""
    if not cli: return None
    hits = glob.glob(os.path.join(os.path.expanduser('~/.claude/projects'), '*', cli + '.jsonl'))
    if not hits: return None
    f = hits[0]
    try: mt = os.path.getmtime(f)
    except Exception: return None
    if time.time() - mt > RUNNING_MAX_S: return False
    hit = _turn_cache.get(f)
    if hit and hit[0] == mt: return hit[1]
    try:
        with open(f, 'rb') as fh:
            fh.seek(0, 2); size = fh.tell(); fh.seek(max(0, size - 262144)); tail = fh.read().splitlines()
    except Exception: return None
    res = None
    for line in reversed(tail):
        try: j = json.loads(line)
        except Exception: continue
        if j.get('type') not in ('assistant', 'user'): continue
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
    now_ms = time.time() * 1000; out = []
    for f in glob.glob(os.path.join(SESSIONS_ROOT, '*', '*', 'local_*.json')):
        d = read_session(f)
        if not isinstance(d, dict) or d.get('recordKind', 'ccd') != 'ccd': continue
        la = d.get('lastActivityAt') or d.get('createdAt') or 0
        if now_ms - la > SESSION_WINDOW_S * 1000: continue
        running = bool(turn_open(d.get('lastAssistantCliSessionId') or d.get('cliSessionId'))) and not d.get('isArchived')
        pts = d.get('postTurnSummary') or {}
        fresh = not d.get('postTurnSummaryFor') or d.get('postTurnSummaryFor') == d.get('lastAssistantUuid')
        waiting = (not running and fresh and (pts.get('status_category') == 'blocked' or bool(pts.get('needs_action')))
                   and not d.get('isArchived')) or bool(d.get('interruptedAwaitingPerson'))
        state = 'running' if running else 'waiting' if waiting else 'archived' if d.get('isArchived') else (pts.get('status_category') or 'idle')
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
                    'prs': [{'url': p.get('url'), 'repo': p.get('repo'), 'number': p.get('prNumber')} for p in (d.get('prs') or []) if p.get('url')],
                    'progress': prog if os.path.isfile(os.path.join(prog, 'progress.jsonl')) else None})
    ovr = load_ovr()
    for x in out: x['override'] = ovr.get(x['id'])
    titles = {s['id']: s['title'] for s in out}
    for s in out: s['parent_title'] = titles.get(s['parent'], '')
    out.sort(key=lambda s: s['last'], reverse=True)
    return out

def auto_pages(sessions):
    """Register each session's .live-progress folder (once), so it gets a live port and a detail page."""
    items = load(); dirs = {i['dir'] for i in items}; changed = False
    for s in sessions:
        d = s.get('progress')
        if not d or d in dirs: continue
        cfg = read_json(os.path.join(d, 'config.json')) or {}
        base = re.sub(r'[^a-z0-9-]+', '-', (s['worktree'] or s['id']).lower()).strip('-')[:40] or 'page'
        pid = base; n = 2
        while any(i['id'] == pid for i in items): pid = f'{base}-{n}'; n += 1
        items.append({'id': pid, 'title': cfg.get('title') or s['title'], 'dir': d, 'session': s['title'], 'added': now(),
                      'auto': True, 'owner': {'session': s['title'], 'session_id': s['id'], 'model': s['model']}})
        dirs.add(d); changed = True
    if changed: assign_ports(items); save(items)
    return {i['dir']: i['id'] for i in load()}

_pr_cache = {}; _pr_lock = threading.Lock(); _pr_busy = set(); _pr_gate = threading.Semaphore(4)
def _gh_pr(url):
    with _pr_gate: _gh_pr_inner(url)

def _gh_pr_inner(url):
    try:
        r = subprocess.run(['/bin/sh', '-lc', 'gh pr view "$0" --json number,title,state,isDraft,reviewDecision,mergeStateStatus,statusCheckRollup,headRefName,updatedAt', url],
                           capture_output=True, text=True, timeout=25)
        j = json.loads(r.stdout) if r.returncode == 0 else None
    except Exception: j = None
    if j:
        checks = j.pop('statusCheckRollup', None) or []
        def res(c): return (c.get('conclusion') or c.get('state') or c.get('status') or '').upper()
        j['ci'] = {'pass': sum(res(c) in ('SUCCESS', 'NEUTRAL') for c in checks),
                   'fail': sum(res(c) in ('FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED') for c in checks),
                   'pending': sum(res(c) in ('PENDING', 'QUEUED', 'IN_PROGRESS', 'EXPECTED', 'WAITING', '') for c in checks),
                   'skipped': sum(res(c) == 'SKIPPED' for c in checks)}
        j['url'] = url
    with _pr_lock:
        _pr_cache[url] = (time.time(), j or (_pr_cache.get(url, (0, None))[1])); _pr_busy.discard(url)

def pr_info(url):
    with _pr_lock:
        hit = _pr_cache.get(url)
        final = hit and hit[1] and hit[1].get('state') in ('MERGED', 'CLOSED')   # settled PRs are not re-read
        if not final and (not hit or time.time() - hit[0] > PR_TTL_S) and url not in _pr_busy:
            _pr_busy.add(url); threading.Thread(target=_gh_pr, args=(url,), daemon=True).start()
        return hit[1] if hit else None

_last_seen = {'t': time.time()}
def touch(): _last_seen['t'] = time.time()

def idle_watch():
    while True:
        time.sleep(30)
        try: busy = any(s['state'] == 'running' for s in session_list())
        except Exception: busy = True
        if busy: touch()
        if time.time() - _last_seen['t'] > IDLE_EXIT_S:
            pid = pid_alive(PROXY_PID)
            if pid:
                try: os.kill(pid, 15)
                except Exception: pass
            os._exit(0)

TICKET = re.compile(r'\b([A-Z][A-Z0-9]+-\d+)\b')
URGENCY = {'waiting': 0, 'failed': 1, 'running': 2, 'page': 3, 'review_ready': 4, 'completed': 5, 'idle': 6, 'archived': 7}

def side_of(path, kind=None):
    p = (path or '').lower()
    if kind in ('backend',): return 'Backend'
    if kind in ('e2e',): return 'E2E'
    if 'h5' in p or 'frontend' in p or '/fe-' in p: return 'Frontend'
    if 'backend' in p or '/be-' in p or 'worker' in p or 'knowledge-base' in p or 'warehouse' in p: return 'Backend'
    return ''


# PRs named in a progress page ("#3078", "h5 #3123", "DATA #709"): read their real state so a page an
# agent stopped updating is flagged as out of date instead of being trusted.
# Example hints for the phase-1 page (repo word before '#123' -> owner/repo); real repos come from config.repos.
REPO_HINTS = [(re.compile(r'\bh5\b', re.I), 'acme/acme-h5'),
              (re.compile(r'\b(data|dwh|acme-data|warehouse)\b', re.I), 'acme/acme-data')]
DEFAULT_REPO = 'acme/acme-backend'
PR_REF = re.compile(r'(?:\b([A-Za-z][\w-]*)\s+)?#(\d{2,5})\b')
OPEN_WORDS = ('PENDING', 'WARN', 'RUNNING', 'open') + _ZH_OPEN

def page_pr_refs(pg, known):
    """known: {(repo, number): url} from the requirement's sessions."""
    rep = read_json(os.path.join(pg.get('dir') or '/nonexistent', 'report.json')) or {}
    refs = []; seen = set()
    for sec in rep.get('sections', []):
        for row in sec.get('rows', []):
            text = ' '.join(str(row.get(k) or '') for k in ('name', 'value', 'note'))
            for m in PR_REF.finditer(text):
                hint, num = m.group(1) or '', int(m.group(2))
                repo = next((r for rx, r in REPO_HINTS if rx.search(hint)), None) or next((r for rx, r in REPO_HINTS if rx.search(row.get('name') or '')), None) or DEFAULT_REPO
                url = known.get((repo, num)) or f'https://github.com/{repo}/pull/{num}'
                if url in seen: continue
                seen.add(url)
                info = pr_info(url)
                said = (row.get('status') or '') + ' ' + text
                claims_open = any(w.lower() in said.lower() for w in OPEN_WORDS) and row.get('status') not in ('PASS', 'DONE')
                state = (info or {}).get('state')
                refs.append({'label': f"{repo.split('/')[-1]}#{num}", 'url': url, 'state': state, 'row': row.get('name'),
                             'says': row.get('value') or row.get('status'), 'stale': bool(state in ('MERGED', 'CLOSED') and claims_open)})
    return refs

def state_payload():
    sessions = session_list()
    auto_pages(sessions)
    pages = [summary(i) for i in load()]
    byid = {x['id']: x for x in sessions}
    # requirement key: spawn root, unless the session names a ticket the root does not
    def key_of(x):
        root = byid.get(x['root'])
        t = TICKET.findall(x['title']); rt = TICKET.findall(root['title']) if root else []
        if root and x['id'] != root['id'] and t and not set(t) & set(rt): return x['id']
        return x['root'] if root else x['id']
    reqs = {}
    for x in sessions:
        k = key_of(x)
        r = reqs.setdefault(k, {'key': k, 'sessions': [], 'pages': [], 'prs': []})
        repos = {(p.get('repo') or '').lower() for p in x['prs']}
        x['side'] = next((side_of('/' + rp) for rp in sorted(repos) if side_of('/' + rp)), '') or side_of(x['cwd'])
        if not x['title'] or x['title'] == x['worktree']:
            for p in x['prs']:
                info = (_pr_cache.get(p['url']) or (0, None))[1]
                if info and info.get('title'): x['title'] = info['title']; break
        r['sessions'].append(x)
    # pages: by owner session id, else by the deepest session cwd that contains the page dir
    for pg in pages:
        sid = (pg.get('owner') or {}).get('session_id')
        target = byid.get(sid)
        if not target:
            best = None
            for x in sessions:
                c = x['cwd'].rstrip('/')
                if c and pg.get('dir') and (pg['dir'] == c or pg['dir'].startswith(c + '/')) and (not best or len(c) > len(best['cwd']) or (len(c) == len(best['cwd']) and x['last'] > best['last'])):
                    best = x
            target = best
        pg['side'] = side_of((pg.get('dir') or '') + '/' + pg['id'], pg.get('kind'))
        if target: reqs[key_of(target)]['pages'].append(pg)
        else: reqs.setdefault('page:' + pg['id'], {'key': 'page:' + pg['id'], 'sessions': [], 'pages': [pg], 'prs': []})
    # PRs
    seen = set()
    for r in reqs.values():
        for x in r['sessions']:
            for pr in x['prs']:
                info = pr_info(pr['url']) if not x['archived'] else (_pr_cache.get(pr['url']) or (0, None))[1]
                pr['state'] = (info or {}).get('state') or ('LOADING' if not x['archived'] else None)
                if pr['url'] in seen: continue
                seen.add(pr['url'])
                if info and info.get('state') == 'OPEN':
                    r['prs'].append({**info, 'repo': pr['repo'], 'owner': {'id': x['id'], 'title': x['title'], 'model': x['model']}})
    out = []
    for r in reqs.values():
        ss, pgs = r['sessions'], r['pages']
        root = next((x for x in ss if x['id'] == r['key']), None) or (ss[0] if ss else None)
        r['title'] = root['title'] if root else (pgs[0]['title'] if pgs else r['key'])
        t = TICKET.findall(r['title'])
        r['tickets'] = sorted({tk for x in ss for tk in TICKET.findall(x['title'])} | set(t))
        states = [x['state'] for x in ss] + ['page' for p in pgs if not p.get('archived')]
        if any(p.get('last') and p['last'].get('status') == 'FAIL' and not p.get('archived') for p in pgs): states.append('failed')
        r['state'] = min(states, key=lambda st: URGENCY.get(st, 9)) if states else 'idle'
        r['live'] = r['state'] in ('waiting', 'failed', 'running', 'page') or bool(r['prs'])
        r['kept'] = any(x.get('override') == 'keep' for x in ss) or any(p.get('kept') for p in pgs)
        r['dropped'] = not r['kept'] and any(x.get('override') == 'archive' for x in ss if x['id'] == r['key'] or len(ss) == 1)
        if r['kept']: r['live'] = True          # set by hand: beats the automatic rules
        elif r['dropped']: r['live'] = False
        r['manual'] = any(p.get('manual') for p in pgs)
        r['last'] = max([x['last'] for x in ss] + [p.get('mtime') or 0 for p in pgs] + [0])
        r['needs'] = [{'id': x['id'], 'title': x['title'], 'needs': x['needs'] or x['report']} for x in ss if x['state'] == 'waiting']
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
    loading = sum(1 for u in seen if (_pr_cache.get(u) or (0, None))[1] is None)
    return {'requirements': out, 'prs': prs, 'now': time.time(), 'prs_loading': loading}

class H(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store'); super().end_headers()
    def json(self, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json; charset=utf-8'); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        p = urllib.parse.urlparse(self.path).path
        if p in ('/', '/index.html'): return self.file(os.path.join(HERE, 'index.html'))
        if p == '/api/registry': return self.json([summary(i) for i in load()])
        if p == '/api/state': touch(); return self.json(state_payload())
        if p.startswith('/vendor/'):
            root = os.path.realpath(os.path.join(HERE, 'vendor')); f = os.path.realpath(os.path.join(root, urllib.parse.unquote(p[8:])))
            return self.file(f) if f.startswith(root + os.sep) else self.send_error(403)
        if p.startswith('/p/'):
            parts = p[3:].split('/', 1); it = next((i for i in load() if i['id'] == parts[0]), None)
            if not it: return self.send_error(404)
            if len(parts) == 1: self.send_response(302); self.send_header('Location', p + '/'); self.end_headers(); return
            rel = urllib.parse.unquote(parts[1]) or 'index.html'
            if rel == '__live': return self.json(live_status(it))
            root = os.path.realpath(it['dir']); f = os.path.realpath(os.path.join(root, rel))
            if not f.startswith(root): return self.send_error(403)
            if os.path.isdir(f): f = os.path.join(f, 'index.html')
            return self.file(f)
        self.send_error(404)
    def file(self, f):
        if not os.path.isfile(f): return self.send_error(404)
        ct = mimetypes.guess_type(f)[0] or 'application/octet-stream'
        if ct.startswith('text/') or ct in ('application/json', 'application/javascript'): ct += '; charset=utf-8'
        if f.endswith('.jsonl'): ct = 'text/plain; charset=utf-8'
        with open(f, 'rb') as fh: b = fh.read()
        try:
            self.send_response(200); self.send_header('Content-Type', ct); self.end_headers(); self.wfile.write(b)
        except (BrokenPipeError, ConnectionResetError): pass

def pid_alive(f):
    try:
        pid = int(open(f).read().strip()); os.kill(pid, 0); return pid
    except Exception: return None

def ensure_proxy():
    items = load()
    if assign_ports(items): save(items)
    if pid_alive(PROXY_PID): return
    node = subprocess.run(['/bin/sh', '-lc', 'command -v node'], capture_output=True, text=True).stdout.strip() or 'node'
    os.makedirs(HOME, exist_ok=True)
    log = open(os.path.join(HOME, 'live-proxy.log'), 'a')
    subprocess.Popen([node, os.path.join(HERE, 'live-proxy.cjs')], stdout=log, stderr=log, start_new_session=True)
    for _ in range(30):
        if pid_alive(PROXY_PID): break
        time.sleep(0.1)
    time.sleep(0.4)

def find(a):
    items = load()
    if a.id: return next((i for i in items if i['id'] == a.id), None)
    d = os.path.abspath(a.dir) if a.dir else None
    return next((i for i in items if i['dir'] == d), None)

def append_progress(d, status, text):
    try:
        with open(os.path.join(d, 'progress.jsonl'), 'a', encoding='utf-8') as f:
            f.write(json.dumps({'ts': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'step': 'Live page', 'status': status, 'text': text}, ensure_ascii=False) + '\n')
    except Exception: pass

def cmd_live(a):
    if not a.dir: sys.exit('live: --dir is required (the progress directory)')
    d = os.path.abspath(a.dir); f = os.path.join(d, 'live.json'); old = read_json(f) or {}
    if a.stopped:
        j = {**old, 'state': 'stopped', 'updated_at': now()}
    else:
        if not a.upstream: sys.exit('live: needs --upstream http://127.0.0.1:<port> (or --stopped)')
        commit, dirty = a.commit, None
        if a.source:
            commit = commit or git_head(a.source)
            try: dirty = bool(subprocess.run(['git', '-C', a.source, 'status', '--porcelain', '-uno'], capture_output=True, text=True, timeout=20).stdout.strip())
            except Exception: dirty = None
        j = {'state': 'running', 'upstream': a.upstream.rstrip('/'), 'fallbacks': [x.rstrip('/') for x in (a.fallback or [])],
             'source': os.path.abspath(a.source) if a.source else old.get('source'), 'commit': commit, 'dirty': dirty,
             'command': a.start_cmd, 'pid': a.pid, 'by': a.by, 'note': a.note, 'started_at': now(), 'updated_at': now()}
    ensure_proxy()
    it = next((i for i in load() if i['dir'] == d), None)
    stable = f"http://127.0.0.1:{it['live_port']}" if it and it.get('live_port') else None
    j['url'] = stable   # the fixed, framable address; config.json "actual" paths resolve against it
    tmp = f + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh: json.dump(j, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, f)
    if a.stopped: append_progress(d, 'DONE', 'Live page stopped (stopped by the builder)')
    else:
        extra = f", commit {j['commit']}{' (with uncommitted changes)' if j.get('dirty') else ''}" if j.get('commit') else ''
        append_progress(d, 'PASS', f"Live page registered at {j['upstream']}{extra}; fixed address {stable or '(directory not registered with the hub)'}")
    print(stable or 'live.json written, but this directory is not registered with the hub: run hub.py register first')

def cmd_check(a):
    ensure_proxy(); it = find(a)
    if not it: sys.exit('check: no such entry')
    st = live_status(it); ok = st['state'] in ('up', 'fallback') and st['proxy']
    print(json.dumps({k: v for k, v in st.items() if k != 'live'}, ensure_ascii=False))
    cfg = read_json(os.path.join(it['dir'], 'config.json')) or {}
    seen = set()
    for v in cfg.get('views', []):
        u = v.get('actual') or ''
        if u.startswith('/') and st.get('url'): u = st['url'] + u
        if not u or u in seen: continue
        seen.add(u)
        try:
            r = urllib.request.urlopen(urllib.request.Request(u, headers={'Accept': 'text/html'}), timeout=15)
            code, xfo, csp = r.status, r.headers.get('x-frame-options'), r.headers.get('content-security-policy') or ''
        except urllib.error.HTTPError as e: code, xfo, csp = e.code, e.headers.get('x-frame-options'), e.headers.get('content-security-policy') or ''
        except Exception as e: code, xfo, csp = str(e), None, ''
        blocked = bool(xfo) or ("frame-ancestors" in csp and '127.0.0.1:*' not in csp)
        if code != 200 or blocked: ok = False
        print(f"{'OK ' if code == 200 and not blocked else 'BAD'} {code} {'framing blocked ' if blocked else ''}{u}")
    print('Verdict: ' + ('the live page works (still take a screenshot to confirm the page content is right)' if ok else 'the live page does not work'))
    sys.exit(0 if ok else 1)

class Server(ThreadingHTTPServer):
    def server_bind(self):
        # HTTPServer.server_bind looks up the host's DNS name between bind and listen. Where reverse DNS is slow
        # (macOS CI runners) the port is taken but nothing answers. The name is never used here.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('cmd')
    ap.add_argument('--id'); ap.add_argument('--title'); ap.add_argument('--dir'); ap.add_argument('--session', default='')
    ap.add_argument('--upstream'); ap.add_argument('--fallback', action='append'); ap.add_argument('--source'); ap.add_argument('--commit')
    ap.add_argument('--cmd', dest='start_cmd'); ap.add_argument('--pid', type=int); ap.add_argument('--by'); ap.add_argument('--note'); ap.add_argument('--stopped', action='store_true')
    ap.add_argument('--model', default=''); ap.add_argument('--session-id', dest='session_id', default='')
    a = ap.parse_args()
    if a.cmd == 'serve':
        threading.Thread(target=idle_watch, daemon=True).start()
        Server(('127.0.0.1', PORT), H).serve_forever()
    elif a.cmd == 'ensure':
        if not listening(PORT):
            subprocess.Popen([sys.executable, os.path.abspath(__file__), 'serve'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            for _ in range(20):
                if listening(PORT): break
                time.sleep(0.1)
        ensure_proxy()
        print(URL)
    elif a.cmd == 'register':
        if not a.id: sys.exit('register: needs --id')
        items = load(); old = next((i for i in items if i['id'] == a.id), {})
        items = [i for i in items if i['id'] != a.id]
        it = {**old, 'id': a.id, 'title': a.title or old.get('title') or a.id, 'session': a.session or old.get('session', ''),
              'added': old.get('added') or now(), 'touched': now(),
              'owner': {'session': a.session or (old.get('owner') or {}).get('session', ''), 'session_id': a.session_id or (old.get('owner') or {}).get('session_id', ''),
                        'model': a.model or (old.get('owner') or {}).get('model', '')}}
        if a.dir: it['dir'] = os.path.abspath(a.dir); it.pop('manual', None)
        elif not it.get('dir'): it['dir'] = None; it['manual'] = True
        if a.note is not None: it['note'] = a.note
        items.append(it); assign_ports([i for i in items if i.get('dir')] ); save(items); ensure_proxy()
        print(URL + '#/' + a.id)
        if it.get('dir'): print(f"Fixed live address http://127.0.0.1:{it.get('live_port')}  ← once the builder starts its page, run hub.py live --dir {it['dir']} --upstream …")
        else: print('Registered by hand (no progress directory); register again to refresh --note and the time; keep / archive / release decide whether it stays')
    elif a.cmd == 'unregister':
        save([i for i in load() if i['id'] != a.id])
    elif a.cmd in ('keep', 'archive', 'release', 'unarchive') and a.session_id and not a.id:
        o = load_ovr()
        if a.cmd in ('release', 'unarchive'): o.pop(a.session_id, None)
        else: o[a.session_id] = a.cmd
        save_ovr(o); print('ok')
    elif a.cmd in ('owner', 'keep', 'archive', 'release', 'unarchive'):
        items = load(); it = next((i for i in items if i['id'] == a.id), None)
        if not it: sys.exit(f'{a.cmd}: no such entry {a.id} (use --session-id for conversations)')
        if a.cmd == 'owner':
            o = dict(it.get('owner') or {'session': it.get('session', '')})
            if a.session: o['session'] = a.session; it['session'] = a.session
            if a.model: o['model'] = a.model
            if a.session_id: o['session_id'] = a.session_id
            it['owner'] = o
        elif a.cmd == 'keep': it['keep'] = now(); it.pop('archived', None)
        elif a.cmd == 'archive': it['archived'] = now(); it.pop('keep', None)
        else: it.pop('archived', None); it.pop('keep', None)
        save(items); print('ok')
    elif a.cmd == 'live': cmd_live(a)
    elif a.cmd == 'check': cmd_check(a)
    else: sys.exit(__doc__)
