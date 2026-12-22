"""The Timeline: every event of the board's tasks, paged from the event table (GET /api/v2/events).

The board build records most kinds from its snapshot diff (board.diff_events, dispatch, approvals, autofile). record()
adds the five it does not, from data the hub already keeps:

  merged    the PRs the board lists as merged, at GitHub's merge time (also a merge the hub was off for)
  review    a task entered In review   }  the moves the Today page logs (agent_hub.today, config_kv `today.log`)
  done      a task moved to Done       }
  start     an agent claimed a task, at the claim's time (a hub run that started is stored as `major` with a
            "run|…|start" key and read back as start)
  progress  an agent reported its progress, at the report's time

Each has a dedupe key, so recording again adds nothing. The board payload and the bell do not carry these kinds
(store.BOARD_EVENT_KINDS); only this page and its route read them.
"""
from __future__ import annotations

import hashlib
import json
import re

from .i18n import tr

KINDS = ('merged', 'ci_red', 'needs_attention', 'review', 'done', 'turn_done', 'progress', 'start', 'run_done',
         'run_failed', 'pr_ready', 'major', 'ai_filed')
LIMIT, LIMIT_MAX = 100, 500
PR_RX = re.compile(r'^https?://[^/]+/([^/]+/[^/]+)/pull/(\d+)')
CURSOR_RX = re.compile(r'^(\d+(?:\.\d+)?(?:e[+-]?\d+)?):(\d+)$')
# the kind a row is shown as: a conversation's turn end and a run's start are told apart by their dedupe key
SHOWN = ("CASE WHEN kind='run_done' AND dedupe LIKE 'done|%' THEN 'turn_done' "
         "WHEN kind='major' AND dedupe LIKE 'run|%|start' THEN 'start' ELSE kind END")
CHUNK = 500


def _chunks(xs, n=CHUNK):
    for i in range(0, len(xs), n):
        yield xs[i:i + n]


# ---------------------------------------------------------------- recording

def _open_pr(issue):
    for w in issue.get('workspaces') or []:
        for p in w.get('prs') or []:
            if p.get('state') == 'OPEN' and p.get('url'):
                return p['url']
    return ''


def candidates(store, issues, merged_prs, now):
    """[(dedupe, ts, kind, issue id, text, data)] of everything record() would keep now."""
    from . import today as TD
    out = []
    by_id = {i['id']: i for i in issues}
    for p in merged_prs or []:
        at = TD.merged_at(p)
        if at and p.get('issue_id') in by_id:
            label = f"{(p.get('repo') or '').rsplit('/', 1)[-1]}#{p.get('number') or ''}"
            out.append((f"merged|{p['url']}", at, 'merged', p['issue_id'], tr('Merged · {label}', label=label), None))
    for e in TD._log(store):
        i, kind, ts = by_id.get(e.get('issue_id')), e.get('kind'), float(e.get('ts') or 0)
        if i is None or not ts or kind not in ('review', 'done'):
            continue
        title = i.get('title') or ''
        # the PR in review is the one open at that moment, so only a move this very build noticed names it
        url = _open_pr(i) if kind == 'review' and ts == now else ''
        text = tr('In review · {title}', title=title) if kind == 'review' else tr('Done · {title}', title=title)
        out.append((f"col|{i['id']}|{kind}|{ts:.3f}", ts, kind, i['id'], text, {'url': url} if url else None))
    for i in issues:
        for c in i.get('claims') or []:
            sid, title = c.get('session') or '', i.get('title') or ''
            if sid and c.get('claimed_at'):
                out.append((f"claim|{sid}|{i['id']}", c['claimed_at'], 'start', i['id'], tr('Started · {title}', title=title),
                            {'by': c.get('agent') or '', 'claimed': True}))
            said, prog = (c.get('text') or '').strip(), c.get('progress') or ''
            if sid and c.get('updated_at') and (said or prog):
                h = hashlib.sha1(f'{prog}|{said}'.encode()).hexdigest()[:16]
                out.append((f'prog|{sid}|{h}', c['updated_at'], 'progress', i['id'],
                            tr('Progress · {title}', title=title), {'progress': prog, 'detail': said[:200]}))
    return out


def record(store, issues, merged_prs, now) -> int:
    """Called by board.build after the snapshot diff. Returns how many events are new."""
    found = {c[0]: c for c in candidates(store, issues, merged_prs, now)}
    have = set()
    for part in _chunks(list(found)):
        have |= {r[0] for r in store.db.execute(f"SELECT dedupe FROM event WHERE dedupe IN ({','.join('?' * len(part))})", part)}
    new = sorted((c for k, c in found.items() if k not in have), key=lambda c: c[1])
    if new:
        with store.tx():
            for dedupe, ts, kind, iid, text, data in new:
                store.add_event(kind, 'issue:' + iid, text, dedupe=dedupe, ts=ts, data=data)
    return len(new)


# ---------------------------------------------------------------- reading

def _cursor(before):
    """'<ts>:<id>' (the reply's `next`) or a plain time in seconds."""
    m = CURSOR_RX.match(before)
    if m:
        return float(m.group(1)), int(m.group(2))
    try:
        ts = float(before)
    except ValueError:
        ts = -1.0
    if not 0 <= ts < float('inf'):
        raise ValueError(tr('before must be the last reply\'s next, or a time in seconds'))
    return ts, 0


def parse_kinds(raw):
    kinds = [k for k in (x.strip() for x in (raw or '').split(',')) if k]
    bad = [k for k in kinds if k not in KINDS]
    if bad:
        raise ValueError(tr('No such event kind: {kind}', kind=bad[0]))
    return kinds


def select(store, refs, kinds=(), before='', limit=LIMIT):
    """(rows newest first, next cursor or None) of the given issue refs."""
    if not refs:
        return [], None
    where, args = [f"ref IN ({','.join('?' * len(refs))})"], list(refs)
    if kinds:
        where.append(f"{SHOWN} IN ({','.join('?' * len(kinds))})")
        args += kinds
    if before:
        ts, eid = _cursor(before)
        where.append('(ts < ? OR (ts = ? AND id < ?))')
        args += [ts, ts, eid]
    rows = [dict(r) for r in store.db.execute(
        f"SELECT id, ts, {SHOWN} AS kind, ref, text, dedupe, data FROM event WHERE {' AND '.join(where)} "
        'ORDER BY ts DESC, id DESC LIMIT ?', [*args, limit + 1])]
    more = len(rows) > limit
    rows = rows[:limit]
    return rows, f"{rows[-1]['ts']!r}:{rows[-1]['id']}" if more else None


def _json(s):
    try:
        v = json.loads(s or 'null')
    except ValueError:
        v = None
    return v if isinstance(v, dict) else {}


def _lookup(store, sql, ids):
    out = {}
    for part in _chunks(sorted(ids)):
        for r in store.db.execute(sql.format(','.join('?' * len(part))), part):
            out[r[0]] = r
    return out


def _pr(url, titles):
    m = PR_RX.match(url or '')
    return {'url': url, 'repo': m.group(1), 'number': int(m.group(2)), 'title': titles.get(url) or ''} if m else None


def shape(store, rows) -> list:
    """The stored rows as the route answers them (TimelineEvent). What a row is about comes from its data and, for
    events stored before they had any, from its dedupe key (it names the PR, the approval or the run)."""
    parts = {r['id']: (r['dedupe'] or '').split('|') for r in rows}

    def key(r, head):
        p = parts[r['id']]
        return p[1] if len(p) > 1 and p[0] == head else ''

    data = {r['id']: _json(r['data']) for r in rows}
    urls = {r['id']: data[r['id']].get('url') or key(r, 'merged') or key(r, 'ci') or key(r, 'ready') for r in rows}
    prs = _lookup(store, 'SELECT url, data FROM pr_cache WHERE url IN ({})', {u for u in urls.values() if u})
    titles = {u: _json(r[1]).get('title') for u, r in prs.items()}
    aps = _lookup(store, 'SELECT id, tool, summary FROM approval WHERE id IN ({})', {key(r, 'approval') for r in rows} - {''})
    rqs = _lookup(store, 'SELECT id, profile FROM run_request WHERE id IN ({})', {key(r, 'runreq') for r in rows} - {''})
    starts = {key(r, 'run') for r in rows if r['kind'] == 'start'} - {''}
    runs = {}
    if starts:
        from . import runs as R
        runs = {x['id']: x.get('label') or x.get('profile') or '' for x in R.all_runs(store) if x['id'] in starts}
    out = []
    for r in rows:
        d, eid = data[r['id']], r['id']
        e = {'id': eid, 'ts': r['ts'], 'kind': r['kind'], 'issue_id': (r['ref'] or '')[len('issue:'):], 'text': r['text'] or ''}
        pr = _pr(urls[eid], titles)
        if pr:
            e['pr'] = pr
        if d.get('ci'):
            e['ci'] = d['ci']
        if d.get('progress'):
            e['progress'] = d['progress']
        detail = d.get('detail') or ''
        if r['kind'] == 'start':
            e['by'], e['claimed'] = d.get('by') or runs.get(key(r, 'run')) or '', bool(d.get('claimed'))
        elif r['kind'] == 'major':
            detail = (r['text'] or '').partition(' · ')[2] or r['text'] or ''
        elif r['kind'] == 'run_failed' and not detail and parts[eid][0] == 'fail':
            detail = '|'.join(parts[eid][3:])                 # fail|<progress dir>|<time>|<the failed step>
        elif key(r, 'approval') in aps:
            a = aps[key(r, 'approval')]
            e['wants'] = {'kind': 'approval', 'tool': a[1] or '', 'summary': a[2] or ''}
        elif key(r, 'runreq') in rqs:
            e['wants'] = {'kind': 'dispatch', 'tool': '', 'summary': rqs[key(r, 'runreq')][1] or ''}
        if detail:
            e['detail'] = detail
        out.append(e)
    return out


def page(store, board, kinds=(), space=None, project=None, issue=None, before='', limit=LIMIT) -> dict:
    """One page of the timeline of the board's tasks (`space` / `project` / `issue` keep some of them)."""
    refs = ['issue:' + i['id'] for i in board.get('issues') or []
            if (not space or i.get('space') == space) and (not project or i.get('project_id') == project)
            and (not issue or i['id'] == issue)]
    rows, nxt = select(store, refs, kinds, before, max(1, min(int(limit), LIMIT_MAX)))
    from .board import turn_wording
    return {'events': turn_wording(shape(store, rows)), 'next': nxt}
