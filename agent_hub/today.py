"""The Today page (GET /api/v2/today) and the board's "maybe stuck" flag.

Today is built from the board the server already has, plus three small values kept in config_kv:

  today.seen_at     when the user last pressed "Mark all as seen" (one value: the hub has one user)
  today.columns     {issue id: column} at the last board build, to tell when a task moved
  today.log         [{ts, kind, issue_id, url?}] the moves that count as done: a PR merged, a task moved to Done,
                    a task entered In review (a conversation turn ending is none of these); 7 days, 300 entries

"Maybe stuck": a task in In progress with a running session whose workspaces all had no activity (transcript
change, hook beat, run log — the workspaces' last_at) for board.stuck_minutes (default 30). It is derived on every
build and never stored.

Spend is the Spend page's local day (agent_hub.spend.today): every agent's transcripts, a total, a line per agent and
24 hourly values.
"""
from __future__ import annotations

import re
import time
from datetime import datetime

from . import grouping as G
from . import spend as S
from .discover import _util as U

STUCK_MINUTES = 30
SEEN_KEY = 'today.seen_at'
COLUMNS_KEY = 'today.columns'
LOG_KEY = 'today.log'
LOG_KEEP_S = 7 * 86400
LOG_MAX = 300
MERGED_WINDOW_S = 7 * 86400
FIRST_LOOK_S = 86400          # never marked as seen: the last 24 hours
RANK = {'merged': 0, 'done': 1, 'review': 2}
PR_URL = re.compile(r'github\.com/([^/]+/[^/]+)/pull/(\d+)')


# ---------------------------------------------------------------- maybe stuck

def stuck_minutes(cfg) -> float:
    v = ((cfg or {}).get('board') or {}).get('stuck_minutes')
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else float(STUCK_MINUTES)


def stuck_for(issue, now, limit_min):
    """Whole minutes without activity when the task counts as maybe stuck, else None."""
    if issue.get('archived') or issue.get('column') != 'running':
        return None
    wss = issue.get('workspaces') or []
    if not any(w.get('state') == 'running' for w in wss):
        return None
    last = max(float(w.get('last_at') or 0) for w in wss)
    quiet = (now - last) / 60
    return int(quiet) if last and quiet >= limit_min else None


def mark_stuck(issues, now, cfg=None):
    """Sets stuck / stuck_min on the tasks that are maybe stuck (other tasks carry neither key)."""
    limit = stuck_minutes(cfg)
    for i in issues:
        m = stuck_for(i, now, limit)
        if m is not None:
            i['stuck'], i['stuck_min'] = True, m


# ---------------------------------------------------------------- what the board build records

def observe(store, prev_ws, cur_ws, issues, issue_of, now):
    """Called by board.build with the workspace snapshots before and after: logs PRs that went OPEN -> MERGED and
    tasks that moved to Done or In review since the last build, and starts a new spend day when the date changed.
    A task or workspace seen for the first time logs nothing, so a fresh database does not replay history."""
    new = []
    for k, snap in cur_ws.items():
        old = (prev_ws.get(k) or {}).get('snapshot') or {}
        iid = issue_of.get(k)
        if not old or not iid:
            continue
        for url, p in (snap.get('prs') or {}).items():
            if ((old.get('prs') or {}).get(url) or {}).get('state') == 'OPEN' and p.get('state') == 'MERGED':
                new.append({'ts': now, 'kind': 'merged', 'issue_id': iid, 'url': url})
    cols = {i['id']: i['column'] for i in issues if not i.get('archived')}
    before = store.kv_get(COLUMNS_KEY)
    if isinstance(before, dict):
        for iid, col in cols.items():
            if col in ('done', 'review') and before.get(iid) not in (None, col):
                new.append({'ts': now, 'kind': col, 'issue_id': iid})
    if new or cols != before:
        with store.tx():
            if cols != before:
                store.kv_set(COLUMNS_KEY, cols)
            if new:
                log = [e for e in _log(store) if now - float(e.get('ts') or 0) < LOG_KEEP_S]
                have = {e.get('url') for e in log if e.get('kind') == 'merged'}
                for e in new:
                    if e['kind'] != 'merged' or e['url'] not in have:
                        log.append(e)
                        have.add(e.get('url'))
                store.kv_set(LOG_KEY, log[-LOG_MAX:])


def _log(store) -> list:
    v = store.kv_get(LOG_KEY, [])
    return [e for e in v if isinstance(e, dict)] if isinstance(v, list) else []


# ---------------------------------------------------------------- seen

def seen_at(store):
    v = store.kv_get(SEEN_KEY)
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def mark_seen(store, now=None) -> float:
    """"Mark all as seen": the time moves to now and every notification counts as read."""
    now = float(now or time.time())
    with store.tx() as db:
        store.kv_set(SEEN_KEY, now)
        db.execute('UPDATE event SET seen=1 WHERE seen=0')
    store._bump()
    return now


# ---------------------------------------------------------------- spend

def spend(cfg, store, now) -> dict:
    """The local day's figures of the Spend page (agent_hub.spend): the total, a line per agent, 24 hourly values.
    `scanning` = the transcripts have not been read through once yet, so the figures are still growing."""
    d = S.today(cfg, store, now)
    by = [{'vendor': t['vendor'] or '', 'label': t['label'], 'usd': round(t['cost'], 2)} for t in d['tiers']]
    return {'total_usd': round(d['cost'], 2), 'by': sorted((p for p in by if p['usd'] > 0), key=lambda p: -p['usd']),
            'hours': d['hours'], 'estimated': d['estimated'], 'scanning': d['scanning']}


# ---------------------------------------------------------------- the page

def task_key(i) -> str:
    """The task's ID as the cards show it: SPACE-seq, else the ticket key, else the hub's own #num."""
    if i.get('space') and i.get('seq') is not None:
        return f"{i['space']}-{i['seq']}"
    return i.get('key') or (f"#{i['num']}" if i.get('num') else '')


def iso_ts(s) -> float:
    try:
        return datetime.fromisoformat(str(s).replace('Z', '+00:00')).timestamp()
    except (TypeError, ValueError):
        return 0.0


def merged_at(p) -> float:
    return iso_ts(p.get('merged_at')) or iso_ts(p.get('updated_at'))


def _pr_ref(p):
    return {'url': p.get('url') or '', 'repo': p.get('repo') or '', 'number': int(p.get('number') or 0)}


def _pr_of_url(issue, url):
    for w in issue.get('workspaces') or []:
        for p in w.get('prs') or []:
            if p.get('url') == url:
                return _pr_ref(p)
    m = PR_URL.search(url or '')
    return {'url': url or '', 'repo': m.group(1) if m else '', 'number': int(m.group(2)) if m else 0}


def _open_prs(issue) -> list:
    seen, out = set(), []
    for w in issue.get('workspaces') or []:
        for p in w.get('prs') or []:
            if p.get('state') == 'OPEN' and p.get('url') not in seen:
                seen.add(p.get('url'))
                out.append(p)
    return out


def _needs(issues) -> list:
    rows = {'approval': [], 'question': [], 'ci_failed': [], 'stuck': []}
    for i in issues:
        base = {'issue_id': i['id'], 'key': task_key(i), 'title': i.get('title') or ''}
        aps, rqs = i.get('approvals') or [], i.get('run_requests') or []
        for a in aps:
            rows['approval'].append({**base, 'kind': 'approval', 'tool': a.get('tool') or '',
                                     'summary': a.get('summary') or a.get('input_summary') or ''})
        for r in rqs:
            rows['approval'].append({**base, 'kind': 'dispatch', 'profile': r.get('profile') or ''})
        if (not aps and not rqs and i.get('column') == 'attention'
                and any(w.get('state') == 'waiting' for w in i.get('workspaces') or [])):
            rows['question'].append({**base, 'kind': 'question', 'text': i.get('needs') or ''})
        given_up = next((w for w in i.get('workspaces') or [] if G.gave_up(w)), None)
        if given_up:
            rows['question'].append({**base, 'kind': 'question', 'text': given_up['run']['rework'].get('why') or ''})
        for p in [] if given_up else _open_prs({'workspaces': [w for w in i.get('workspaces') or [] if not G.being_fixed(w)]}):
            ci = p.get('ci') or {}
            if int(ci.get('fail') or 0) > 0:
                rows['ci_failed'].append({**base, 'kind': 'ci_failed', 'pr': _pr_ref(p), 'fail': int(ci['fail']),
                                          'failed': [str(x) for x in ci.get('failed') or []]})
        if i.get('stuck'):
            rows['stuck'].append({**base, 'kind': 'stuck', 'minutes': int(i.get('stuck_min') or 0)})
    return rows['approval'] + rows['question'] + rows['ci_failed'] + rows['stuck']


def _done(issues, log, since) -> list:
    by_id = {i['id']: i for i in issues}
    best = {}
    for e in log:
        i = by_id.get(e.get('issue_id'))
        kind, ts = e.get('kind'), float(e.get('ts') or 0)
        if i is None or kind not in RANK or ts <= since:
            continue
        if kind != 'merged' and i.get('column') != kind:
            continue                                  # it has moved on since (back to work, or further along)
        cur = best.get(i['id'])
        if cur is None or (RANK[kind], -ts) < (RANK[cur['kind']], -cur['at']):
            row = {'kind': kind, 'issue_id': i['id'], 'key': task_key(i), 'title': i.get('title') or '', 'at': ts}
            if kind == 'merged':
                row['pr'] = _pr_of_url(i, e.get('url'))
            elif kind == 'review' and _open_prs(i):
                row['pr'] = _pr_ref(_open_prs(i)[0])
            best[i['id']] = row
    return sorted(best.values(), key=lambda r: -r['at'])


def _running(issues) -> list:
    out = []
    for i in issues:
        live = [w for w in i.get('workspaces') or [] if w.get('state') == 'running']
        if i.get('column') != 'running' or not live or i.get('stuck'):
            continue
        w = max(live, key=lambda w: float(w.get('last_at') or 0))
        claims = sorted(i.get('claims') or [], key=lambda c: -(c.get('updated_at') or 0))
        said = next((c.get('text') for c in claims if c.get('text') and c.get('live') is not False), None)
        out.append({'issue_id': i['id'], 'key': task_key(i), 'title': i.get('title') or '',
                    'vendor': w.get('vendor') or '', 'model': w.get('model') or (w.get('run') or {}).get('model') or '',
                    'progress': next((c.get('progress') for c in claims if c.get('progress')), None),
                    'status': said or i.get('last_step') or '',
                    'last_at': max(float(x.get('last_at') or 0) for x in i['workspaces'])})
    return sorted(out, key=lambda r: -r['last_at'])


def compose(issues, log, since, seen, sp, now) -> dict:
    """The reply from plain values (the dev mock server uses it too): the board's live issues, the done log,
    the time `done` starts from, the stored seen_at and the spend."""
    needs = _needs(issues)
    done = _done(issues, log, since)
    running = _running(issues)
    stuck = sum(1 for n in needs if n['kind'] == 'stuck')
    return {'now': now, 'seen_at': seen, 'since': since,
            'counts': {'needs': len(needs) - stuck, 'running': len(running), 'done': len(done), 'stuck': stuck,
                       'spend_usd': sp['total_usd']},
            'needs': needs, 'done': done, 'running': running, 'spend': sp}


def build(board, store, cfg=None, since=None, space=None, now=None) -> dict:
    """The GET /api/v2/today reply. `since` defaults to the stored seen_at (never marked: the last 24 hours);
    `space` keeps one project's tasks (spend stays the whole hub's)."""
    now = float(now or U.now(cfg))
    seen = seen_at(store)
    since = float(since) if since is not None else (seen if seen is not None else now - FIRST_LOOK_S)
    issues = [i for i in board.get('issues') or []
              if not i.get('archived') and (not space or i.get('space') == space)]
    return compose(issues, with_merges(_log(store), board.get('merged_prs')), since, seen, spend(cfg, store, now), now)


def with_merges(log, merged_prs) -> list:
    """The done log with every merge the board has a time for: a PR merged between two builds, while the hub was off
    or before the log existed counts as well. GitHub's merge time wins over the time a build noticed it."""
    known = {p.get('url'): p for p in merged_prs or [] if p.get('url') and p.get('issue_id') and iso_ts(p.get('merged_at'))}
    return ([e for e in log if not (e.get('kind') == 'merged' and e.get('url') in known)]
            + [{'ts': iso_ts(p['merged_at']), 'kind': 'merged', 'issue_id': p['issue_id'], 'url': u} for u, p in known.items()])
