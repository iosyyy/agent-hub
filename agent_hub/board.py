"""board.build() -> the GET /api/v2/board JSON (docs/api-v2.md).

discover_all() -> PR states -> grouping.group() -> issues / projects / workspaces -> snapshot diff -> events.
`python3 -m agent_hub.board --table` prints the last 7 days as a table (titles only, no paths, no message text).
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import copy
import inspect
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time

from . import __version__
from . import grouping as G
from . import locale_zh_matchers as ZHM
from . import runs as R
from .discover import _util as U
from .discover import discover_all
from .discover.progress import repo_of_path
from .i18n import tr
from .model import COLUMNS, SourceHealth
from .store import Store

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URGENCY = {'waiting': 0, 'failed': 1, 'running': 2, 'idle': 3, 'done': 4, 'archived': 5}
FINAL_PR = ('MERGED', 'CLOSED')


# ---------------------------------------------------------------- config (track A replaces this with agent_hub.config)

def _merge(a, b):
    out = copy.deepcopy(a)
    for k, v in (b or {}).items():
        out[k] = _merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else copy.deepcopy(v)
    return out


def load_config():
    base = U.read_json(os.path.join(ROOT, 'config', 'defaults.json')) or {}
    data = os.path.expanduser(os.environ.get('AGENT_HUB_DATA') or base.get('data_dir') or '~/.claude/live-hub')
    user = U.read_json(os.path.join(data, 'config.json'))
    cfg = _merge(base, user if isinstance(user, dict) else {})
    cfg['data_dir'] = data
    return cfg


# ---------------------------------------------------------------- PR state (swap for agent_hub.github when it lands)

def gh_fetch_pr(url):
    """One `gh pr view` call. Returns the PrRef-shaped dict or None."""
    try:
        r = subprocess.run(['/bin/sh', '-lc', 'gh pr view "$0" --json number,title,state,isDraft,reviewDecision,'
                            'mergeStateStatus,statusCheckRollup,headRefName,updatedAt,mergedAt,additions,deletions', url],
                           capture_output=True, text=True, timeout=25)
        j = json.loads(r.stdout) if r.returncode == 0 else None
    except Exception:
        j = None
    return pr_shape(url, j) if isinstance(j, dict) else None


def pr_shape(url, j):
    checks = j.get('statusCheckRollup') or []
    return {'url': url, 'number': j.get('number') or 0, 'title': j.get('title') or '', 'state': j.get('state') or '',
            'draft': bool(j.get('isDraft')), 'review': j.get('reviewDecision') or '',
            'merge_state': j.get('mergeStateStatus') or '', 'branch': j.get('headRefName') or '',
            'updated_at': j.get('updatedAt') or '', 'merged_at': j.get('mergedAt') or '',
            'additions': int(j.get('additions') or 0), 'deletions': int(j.get('deletions') or 0),
            'ci': ci_counts(checks)}


CI_FAIL = ('FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED')


def ci_counts(checks):
    """gh's statusCheckRollup -> {pass, fail, pending, skipped}; with failures also `failed` (the failed checks'
    names, at most 5) and `log_url` (the first failed check's page). `at`: when the last of them (of the failed ones,
    with failures) finished."""
    def res(c):
        return (c.get('conclusion') or c.get('state') or c.get('status') or '').upper()
    bad = [c for c in checks if res(c) in CI_FAIL]
    out = {'pass': sum(res(c) in ('SUCCESS', 'NEUTRAL') for c in checks), 'fail': len(bad),
           'pending': sum(res(c) in ('PENDING', 'QUEUED', 'IN_PROGRESS', 'EXPECTED', 'WAITING', '') for c in checks),
           'skipped': sum(res(c) == 'SKIPPED' for c in checks)}
    if bad:
        names = list(dict.fromkeys(str(c.get('name') or c.get('context') or '').strip() for c in bad))
        out['failed'] = [n for n in names if n][:5]
        out['log_url'] = next((u for u in (c.get('detailsUrl') or c.get('targetUrl') or '' for c in bad)
                               if isinstance(u, str) and u.startswith('https://')), '')
    at = max((str(c.get('completedAt') or '') for c in bad or checks), default='')
    if at > '0002':              # gh writes 0001-01-01 for a check that has not finished
        out['at'] = at
    return out


try:   # track A's fetcher, once it exists
    from .github import fetch_pr as _ext_fetch  # type: ignore
except Exception:
    _ext_fetch = None

_fetcher = _ext_fetch or gh_fetch_pr
_busy, _busy_lock = set(), threading.Lock()


def set_pr_fetcher(fn):
    """Tests and track A swap the fetcher here."""
    global _fetcher
    _fetcher = fn


def pr_states(urls, store, ttl, block=False, known=None, now=None):
    """{url: info or None}. Cached in the store's pr_cache; MERGED / CLOSED are not read again (nor when Desktop
    already knows them: `known` {url: state}). block=True fetches stale ones now (CLI, tests); otherwise in background
    threads and returns what is cached. Returns (infos, last_fetched_at, failures)."""
    now = now or time.time()
    out, stale, last, fails = {}, [], 0.0, 0
    for u in urls:
        data, at = store.pr_get(u)
        out[u] = data
        last = max(last, at or 0)
        k = (known or {}).get(u)
        if (data and data.get('state') in FINAL_PR) or (not data and k in FINAL_PR):
            continue
        if not at or now - at > ttl:           # a failed read is cached too (data None), so gh is not hammered
            stale.append(u)
    if not stale or block is None:      # block=None: cache only, never call gh
        return out, last, 0
    if block:
        with cf.ThreadPoolExecutor(4) as ex:
            for u, info in zip(stale, ex.map(_safe_fetch, stale)):
                if info:
                    out[u] = info
                    store.pr_put(u, info, now)
                    last = max(last, now)
                else:
                    fails += 1
                    store.pr_put(u, out[u], now)     # keep the last good state, push the retry out by one TTL
        return out, last, fails
    path = store.path
    for u in stale:
        with _busy_lock:
            if u in _busy:
                continue
            _busy.add(u)
        threading.Thread(target=_bg_fetch, args=(u, path), daemon=True).start()
    return out, last, 0


def _safe_fetch(u):
    try:
        return _fetcher(u)
    except Exception:
        return None


def _bg_fetch(u, path):
    st = None
    try:
        info = _safe_fetch(u)
        st = Store(path)
        st.pr_put(u, info or st.pr_get(u)[0])
    finally:
        if st is not None:
            st.close()
        with _busy_lock:
            _busy.discard(u)


# ---------------------------------------------------------------- shaping

def _pr_json(p, info):
    info = info or {}
    return {'url': p.url, 'repo': p.repo, 'number': p.number or info.get('number') or 0,
            'title': info.get('title') or p.title, 'state': info.get('state') or p.state or '',
            'draft': bool(info.get('draft', p.draft)), 'ci': info.get('ci') or p.ci or {},
            'review': info.get('review') or p.review or '', 'merge_state': info.get('merge_state') or p.merge_state or '',
            'branch': info.get('branch') or p.branch or '', 'updated_at': info.get('updated_at') or p.updated_at or '',
            **{k: info[k] for k in ('merged_at', 'additions', 'deletions') if info.get(k)}}


def _progress_json(s, infos):
    stale = []
    for ref in s.get('pr_refs') or []:
        st = (infos.get(ref['url']) or {}).get('state')
        if st in FINAL_PR and ref.get('claims_open'):
            stale.append({'label': ref['label'], 'url': ref['url'], 'state': st})
    keep = ('id', 'title', 'url', 'counts', 'total', 'recent', 'idle_h', 'kind', 'report', 'archived')
    out = {k: s[k] for k in keep if k in s}
    if isinstance(out.get('idle_h'), (int, float)) and out['idle_h'] >= 1:
        out['idle_h'] = float(round(out['idle_h']))   # whole hours past the first: the board's ETag then holds for
    out['stale_prs'] = stale                           # an hour instead of changing every 6 minutes
    return out


def _repo_short(r, cfg):
    key, repo = repo_of_path(r.cwd or r.worktree, cfg)
    if key:
        return repo.get('short') or key
    by_gh = {(v or {}).get('github'): (v or {}).get('short') or k for k, v in (cfg.get('repos') or {}).items()}
    for p in r.prs:
        if p.repo in by_gh:
            return by_gh[p.repo]
    return ''


ARCHIVE_DONE_S = 7 * 86400      # a requirement done for this long leaves the sidebar and the pickers


def auto_archived(p, kept, now):
    """A requirement that is done and saw nothing new for a week, unless it was pinned or taken back by hand (`kept`; its
    pin alone does not count, new requirements come pinned). Derived on every build: new work on it brings it back."""
    return bool(p['status'] == 'done' and p['issue_count'] and p['last_at'] and now - p['last_at'] > ARCHIVE_DONE_S
                and not kept)


def resume_command(r):
    """The terminal command that continues this conversation, '' when there is none: a Desktop conversation belongs to
    the app and Antigravity has no such command. The web offers it only while the conversation is not running."""
    run = r.extra.get('run') or {}
    sid, tool = r.native_id, {'claude-cli': 'claude', 'codex': 'codex'}.get(r.source)
    if r.source == 'hub-run':
        sid, tool = run.get('session_id') or '', {'claude': 'claude', 'claude-print': 'claude', 'codex': 'codex'}.get(
            run.get('executor') or run.get('runner'))
    if not tool or not re.fullmatch(r'[0-9a-fA-F-]{32,40}', sid or ''):
        return ''
    cmd = ('claude --resume ' if tool == 'claude' else 'codex resume ') + sid
    where = r.worktree or r.cwd
    return f'cd {shlex.quote(where)} && {cmd}' if where else cmd


BUG_RX = re.compile(r'(^|[^a-z])(fix|bug|hotfix)([^a-z]|$)|' + ZHM.BUG_WORDS_RX, re.I)


def _issue_type(r):
    return 'bug' if BUG_RX.search(r.branch or '') or BUG_RX.search(r.title or '') else 'task'


def _workspace(r, infos, cfg):
    prs = [_pr_json(p, infos.get(p.url)) for p in r.prs]
    pages = [_progress_json(s, infos) for s in sorted(r.extra.get('progress') or [], key=lambda s: -(s.get('last_at') or 0))]
    return {'id': 'w_' + G.short_id(r), 'source': r.source, 'native_id': r.native_id, 'title': r.title, 'model': r.model,
            'state': r.state, 'live': r.state in ('running', 'waiting'), 'state_guessed': r.state_guessed,
            'state_source': r.extra.get('state_source') or ('inferred' if r.state_guessed else 'record'),
            'branch': r.branch, 'worktree': r.worktree, 'cwd': r.cwd, 'open_url': r.open_url, 'repo': _repo_short(r, cfg),
            'progress': pages[0] if pages else None, 'pages': pages, 'prs': prs, 'report': r.report, 'needs': r.needs,
            'context': {'used': r.context_used, 'window': r.context_window} if r.context_used else None,
            'last_at': r.last_at, 'vendor': vendor_of(r), 'resume': resume_command(r), **({'run': r.extra['run']} if r.extra.get('run') else {}),
            **({'chat': r.extra['chat']} if r.extra.get('chat') else {}),
            **({'agent_name': r.extra['agent_name']} if r.extra.get('agent_name') else {}),
            **({'dirs': list(r.extra['workspaces'])} if len(r.extra.get('workspaces') or []) > 1 else {})}


SOURCE_VENDOR = {'antigravity': 'gemini', 'codex': 'openai', 'desktop': 'claude', 'claude-cli': 'claude'}
EXECUTOR_VENDOR = {'gemini': 'gemini', 'antigravity': 'gemini', 'codex': 'openai', 'claude': 'claude',
                   'claude-print': 'claude'}


def vendor_of(r):
    """The agent's vendor for its logo, from the source when the model does not say (an Antigravity sub-agent
    without a model is still Gemini): 'claude' | 'openai' | 'gemini' | ''."""
    v = (r.extra or {}).get('vendor')
    if v in ('claude', 'openai', 'gemini'):
        return v
    run = (r.extra or {}).get('run') or {}
    for k in ('executor', 'runner'):
        if run.get(k) in EXECUTOR_VENDOR:
            return EXECUTOR_VENDOR[run[k]]
    return SOURCE_VENDOR.get(r.source, '')


def _parent_titles(ws, by_key):
    """workspace['parent_title']: the conversation that spawned it, when that one is on the board too."""
    by_native = {r.native_id: r for r in by_key.values()}
    for k, r in by_key.items():
        p = by_native.get(r.parent_native_id) if r.parent_native_id else None
        if p is not None and p is not r:
            ws[k]['parent_title'] = p.title


def _attach_workspace_extras(store, ws):
    """Name / pinned / archived set by hand on any workspace (config_kv workspace.meta; hub runs keep theirs on the
    run) and the latest dev server per workspace, read once per build."""
    try:
        meta = store.kv_get('workspace.meta', {}) or {}
    except Exception:
        meta = {}
    devs = {}
    try:
        for p in R.processes(store, kind='dev'):
            if p.get('wid'):
                devs[p['wid']] = p
        dev_json = R.dev_json
    except Exception:
        dev_json = None
    for w in ws.values():
        m = meta.get(w['id']) or {}
        for k in ('name', 'pinned', 'archived'):
            if k in m:
                w[k] = m[k]
        if dev_json and w['id'] in devs and 'dev' not in (w.get('run') or {}):
            w['dev'] = dev_json(devs[w['id']])


def _snapshot(r, ws, infos=None):
    return {'state': r.state, 'title': r.title, 'last_at': r.last_at,
            'prs': {p['url']: {'state': p['state'], 'fail': int((p.get('ci') or {}).get('fail') or 0),
                               'ready': _pr_ready(p), 'known': p['url'] in (infos or {}),
                               **({'ci': _checks(p['ci'])} if int((p.get('ci') or {}).get('fail') or 0) else {})}
                    for p in ws['prs']},
            'progress_last': {s['dir']: s.get('last_key') for s in r.extra.get('progress') or []},
            'progress_status': {s['dir']: s.get('last_status') for s in r.extra.get('progress') or []},
            'majors': sorted({m['key'] for s in r.extra.get('progress') or [] for m in s.get('majors') or []})}


def _checks(ci):
    """A failing PR's checks as an event keeps them: the failed ones by name, and the counts."""
    return {'fail': int(ci.get('fail') or 0), 'pass': int(ci.get('pass') or 0),
            'failed': [str(x) for x in ci.get('failed') or []][:5]}


def _pr_ready(p):
    return p.get('state') == 'OPEN' and not p.get('draft') and p.get('merge_state') == 'CLEAN'


def _short(s, n=40):
    """Trim to n display columns (CJK counts 2)."""
    s = (s or '').strip()
    if _dw(s) <= n:
        return s
    out, w = '', 0
    for ch in s:
        cw = 2 if ord(ch) > 0x2E80 else 1
        if w + cw > n - 1:
            break
        out += ch
        w += cw
    return out + '…'


# Event texts are stored as written. A finished turn used to be recorded as "Finished · <title>" (in the language of
# the moment); those rows are shown with today's wording, so the timeline does not mix the two.
TURN_DONE_OLD = ('Finished · ', ZHM.TURN_DONE_OLD)


def turn_wording(events):
    """The events with every turn_done row (a conversation ended a turn; store.shown_kind) worded as a finished turn
    (new list; rows already worded so are kept). A hub run that finished (run_done) keeps its own wording."""
    head = tr('Turn finished · {title}', title='')
    out = []
    for e in events:
        if e.get('kind') == 'turn_done':
            old = next((p for p in TURN_DONE_OLD if (e.get('text') or '').startswith(p)), None)
            if old:
                e = dict(e, text=head + e['text'][len(old):])
        out.append(e)
    return out


def diff_events(store, prev, cur, recs_by_key, issue_of, now):
    """Snapshot diff -> events (kinds: needs_attention, run_failed, run_done, ci_red, pr_ready, major). Only for
    workspaces seen before, so a fresh database does not replay history."""
    n = 0
    for k, snap in cur.items():
        old = (prev.get(k) or {}).get('snapshot')
        if not old:
            continue
        r = recs_by_key[k]
        ref = f'issue:{issue_of.get(k, "")}'
        title = _short(r.title)
        if snap['state'] == 'waiting' and old.get('state') != 'waiting':
            n += bool(store.add_event('needs_attention', ref, tr('Needs you · {title}', title=title), dedupe=f'na|{k}|{snap["last_at"]}', ts=now,
                                      data={'detail': _short(r.needs, 160)} if r.needs else None))
        rw = (r.extra.get('run') or {}).get('rework')
        reworking = R.reworking(rw)              # auto rework tells the user once, when it gives up
        if old.get('state') == 'running' and snap['state'] in ('idle', 'done') and not (reworking and R.fixing(rw)):
            # a conversation ended a turn; that is not the task being done (the card stays where it is), so it is
            # worded as a turn, not as "Finished"
            n += bool(store.add_event('run_done', ref, tr('Turn finished · {title}', title=title), dedupe=f'done|{k}|{snap["last_at"]}', ts=now))
        for d, key in snap['progress_last'].items():
            if key and key != (old.get('progress_last') or {}).get(d) and snap['progress_status'].get(d) == 'FAIL':
                n += bool(store.add_event('run_failed', ref, tr('Failed · {title}', title=title), dedupe=f'fail|{key}', ts=now))
        for url, p in snap['prs'].items():
            o = (old.get('prs') or {}).get(url) or {}
            if not (o.get('known') and p.get('known')):
                continue        # a PR whose state was not read last time (or now) cannot have changed
            label = url.rsplit('/', 3)[-3] + '#' + url.rsplit('/', 1)[-1] if url.count('/') >= 6 else url
            if p['state'] == 'OPEN' and p['fail'] > 0 and not o.get('fail') and not reworking:
                n += bool(store.add_event('ci_red', ref, tr('CI failed · {label}', label=label), dedupe=f'ci|{url}|{now:.0f}', ts=now,
                                          data={'ci': p['ci']} if p.get('ci') else None))
            if p['ready'] and not o.get('ready'):
                n += bool(store.add_event('pr_ready', ref, tr('Ready to merge · {label}', label=label), dedupe=f'ready|{url}|{now:.0f}', ts=now))
        old_m = set(old.get('majors') or [])
        for s in r.extra.get('progress') or []:
            for m in s.get('majors') or []:
                if m['key'] not in old_m:
                    n += bool(store.add_event('major', ref, tr('Breakthrough · {v0}', v0=_short(m.get('text') or m.get('step'), 48)),
                                              major=True, dedupe=f'major|{m["key"]}', ts=now))
    return n


# ---------------------------------------------------------------- build

def build(cfg=None, store=None, block_prs=False, records=None, health=None):
    cfg = cfg or load_config()
    now = U.now(cfg)
    if records is None:
        records, health = discover_all(cfg)
    health = list(health or [])
    store = store or Store(os.path.join(U.data_dir(cfg), 'hub.db'))
    prefixes = cfg.get('ticket_prefixes') or []
    from . import collab as CL
    from . import hooks as HK
    HK.ingest_spool(store, U.data_dir(cfg))           # hook beats written while no hub was running
    CL.apply_beats(records, store, now)              # fresh hook / agent states win over inferred ones

    # PR states: workspace PRs of live (not archived) sessions + PR refs named in progress pages
    known = {}
    urls = []
    for r in records:
        if r.extra.get('archived'):
            continue
        for p in r.prs:
            known.setdefault(p.url, p.state)
            urls.append(p.url)
        for s in r.extra.get('progress') or []:
            if s.get('archived'):
                continue
            urls += [x['url'] for x in s.get('pr_refs') or []]
    urls = list(dict.fromkeys(urls))
    infos, last_fetch, fails = pr_states(urls, store, float(cfg.get('pr_ttl_seconds', 90)), block=block_prs,
                                         known=known, now=now)
    infos = {u: i for u, i in infos.items() if i}
    if fails and not infos:
        health.append(SourceHealth('github', False, len(urls), tr("gh couldn't read PR state ({fails})", fails=fails)))
    elif urls:
        age = max(0, now - last_fetch) if last_fetch else None
        when = tr('not read yet') if age is None else (tr('{v0} s ago', v0=int(age)) if age < 60 else tr('{v0} min ago', v0=int(age // 60)))
        health.append(SourceHealth('github', True, len(infos), tr('PR state {when}', when=when) + (tr(', {fails} failed to read', fails=fails) if fails else '')))
    pr_titles = {u: i.get('title') for u, i in infos.items() if i.get('title')}

    # grouping
    user_manual = store.memberships()
    g = G.group(records, prefixes, manual=user_manual, pr_titles=pr_titles, seeds=store.issue_seeds())
    CL.apply_claims(g, records, store, user_manual)   # what agents declared beats inference, not the user's moves
    from . import autofile
    autofile.apply(g, store)                          # tasks the hub filed itself when their agent did not
    by_key = {G.skey(r): r for r in records}
    ws = {k: _workspace(r, infos, cfg) for k, r in by_key.items()}
    _parent_titles(ws, by_key)
    _attach_workspace_extras(store, ws)
    issue_manual = store.issue_manual()
    project_manual = store.project_manual()
    disp = dispatch_module()

    issues = []
    for iid, gi in g['issues'].items():
        members = sorted(gi['members'], key=lambda k: (URGENCY.get(by_key[k].state, 9), -by_key[k].last_at))
        wss = [ws[k] for k in members]
        man = issue_manual.get(iid) or {}
        col, col_src = G.derive_column(wss, infos, manual=man.get('column'), now=now)
        anchor = by_key[gi['anchor']]
        waiting = [w for w in wss if w['state'] == 'waiting']
        open_prs = [p for w in wss for p in w['prs'] if p['state'] == 'OPEN']
        fixing = {p['url'] for w in wss if G.being_fixed(w) for p in w['prs']}
        steps = sorted([(p.get('recent') or [{}])[0] for w in wss for p in w['pages'] if p.get('recent')],
                       key=lambda s: s.get('ts') or '', reverse=True)
        # the conversation's own context, not a sub-agent's (an Antigravity helper on the same task)
        ctx = next((w['context'] for w in sorted(wss, key=lambda w: (bool(w.get('agent_name') and w.get('parent_title')),
                                                                    -w['last_at'])) if w['context']), None)
        overrides = {by_key[k].extra.get('override') for k in members}
        if man.get('archived') is not None:
            archived = bool(man['archived'])
        elif 'keep' in overrides:
            archived = False
        elif 'archive' in overrides:
            archived = True
        else:
            archived = all(by_key[k].extra.get('archived') for k in members)
        issues.append({
            'id': iid, 'key': gi['key'], 'title': gi['title'], 'type': _issue_type(anchor),
            'project_id': gi['project_id'], 'repo': man.get('repo') or ws[gi['anchor']]['repo'],
            'created_by': man.get('created_by') or 'auto', 'body': man.get('body') or '',
            'column': col, 'column_source': col_src,
            'needs': (waiting[0]['needs'] or waiting[0]['report']) if waiting else '',
            'ci_red': any(int((p.get('ci') or {}).get('fail') or 0) > 0 for p in open_prs if p['url'] not in fixing),
            'last_step': (steps[0].get('text') or steps[0].get('step')) if steps else (wss[0]['report'] if wss else ''),
            'context': ctx, 'membership': gi['membership'], 'derived_from': gi.get('derived_from') or '',
            'state_guessed': all(w['state_guessed'] for w in wss),
            'workspaces': wss, 'docs': [], 'runs': [], 'archived': archived,
            'kept': 'keep' in overrides, 'last_at': max([w['last_at'] for w in wss] + [0]),
        })
    issues += handmade_issues(issue_manual, set(g['issues']))
    issue_of = {k: iid for iid, gi in g['issues'].items() for k in gi['members']}
    attach_docs(issues, store, cfg, issue_of, records)
    CL.attach(issues, records, store, now)
    attach_runs(issues, disp, cfg)
    extras = attach_meta(issues, store, cfg, spawn_parents(issues, records, issue_of))
    from . import today as TD
    TD.mark_stuck(issues, now, cfg)                   # In progress, a session running, quiet for board.stuck_minutes
    issues.sort(key=lambda i: (i['archived'], -i['last_at']))
    shown = collapse_codex_oneoffs(issues)
    for i in shown:
        for k, v in META_DEFAULTS.items():
            i.setdefault(k, copy.copy(v))
    _callers[store.path] = caller_index(records, issue_of, ws)

    # projects
    projects = []
    for pid, gp in g['projects'].items():
        its = [i for i in issues if i['project_id'] == pid]
        pm = project_manual.get(pid) or {}
        # a requirement the board grouped without a name (a spawn tree) is Untitled until named; an older build's stored
        # title (auto_title) is kept until then
        title = pm.get('title') or gp['title'] or pm.get('auto_title') or ''
        if gp['source'] == 'auto:ticket' and not pm.get('title') and its:
            # name a ticket project after its first real conversation: one that names the ticket, not a Codex run
            def rank(i):
                anchor = by_key[g['issues'][i['id']]['anchor']]
                return ((gp['key'] or '').upper() not in (i['title'] or '').upper(), anchor.source == 'codex',
                        (issue_manual.get(i['id']) or {}).get('created_at') or i['last_at'], i['last_at'])
            title = min(its, key=rank)['title']
        projects.append({'id': pid, 'key': gp['key'], 'title': title, 'color': gp['color'], 'source': gp['source'],
                         'evidence': gp['evidence'], 'pinned': pm.get('pinned', False), 'issue_count': len(its),
                         'repos': sorted({i['repo'] for i in its if i['repo']}),
                         'last_at': max([i['last_at'] for i in its] + [0]), 'archived': pm.get('archived', False)})
    have = {p['id'] for p in projects}
    used = {i['project_id'] for i in issues if i['project_id']}
    for pid, pm in project_manual.items():
        # pinned ones, hand-made ones (source manual) and any project an issue was moved into by hand
        if pid in have or not (pm.get('pinned') or pm.get('source') == 'manual' or pid in used):
            continue
        its = [i for i in issues if i['project_id'] == pid]
        hand = pm.get('source') == 'manual'
        projects.append({'id': pid, 'key': pm.get('key') or '', 'title': pm.get('title') or pm.get('auto_title') or pid,
                         'color': G.color_for(pid), 'source': 'manual' if hand or not pm.get('source') else pm['source'],
                         'evidence': tr('created by hand') if hand else tr('pinned by hand') if pm.get('pinned') else tr('filed by hand'),
                         'pinned': pm.get('pinned', False), 'issue_count': len(its),
                         'repos': sorted({i['repo'] for i in its if i['repo']}),
                         'last_at': max([i['last_at'] for i in its] + [0]), 'archived': pm.get('archived', False)})
    for p in projects:
        pm = project_manual.get(p['id']) or {}
        if pm.get('source') == 'manual':          # hand-made: stays "manual" even when a locked session names it
            p['source'], p['key'] = 'manual', pm.get('key') or p['key']
        p['docs'] = [doc_json(d, cfg) for d in store.docs_for('project:' + p['id'])]
        # who named it: the user, its agent (set_meta requirement_title), or nobody ('auto': the name is a
        # conversation's title, often the first sentence of a prompt; the web offers "Rename with AI" for those)
        p['title_source'] = ('agent' if pm.get('title_by') == 'agent' else 'user') if pm.get('title') else 'auto'
        p['theme'] = pm.get('theme')
        p['theme_manual'] = bool(pm.get('theme_manual'))
        p['body'] = pm.get('body') or ''
        p['priority'] = pm.get('priority')
        p['eta'] = pm.get('eta') or {}
        p['status_manual'] = pm.get('status')
        from .hierarchy import derived_status
        p['status'] = pm.get('status') or derived_status([i for i in issues if i['project_id'] == p['id']])
        p['archived_auto'] = not p['archived'] and auto_archived(p, pm.get('kept'), time.time())
        p['archived'] = p['archived'] or p['archived_auto']
    projects.sort(key=lambda p: (not p['pinned'], p['archived'], -p['last_at']))
    spaces = attach_spaces(issues, shown, projects, store, cfg)
    try:
        from . import hierarchy as H
        H.number(store, projects, now)
    except Exception as e:                      # a board without requirement IDs rather than no board
        print(f'agent-hub requirement ids: {type(e).__name__}: {e}', file=sys.stderr)

    # open PRs with their owner
    prs, seen = [], set()
    for i in issues:
        for w in i['workspaces']:
            for p in w['prs']:
                if p['state'] == 'OPEN' and p['url'] not in seen:
                    seen.add(p['url'])
                    prs.append({**p, 'issue_id': i['id'], 'owner': _pr_owner(w)})
    prs.sort(key=lambda p: p.get('updated_at') or '', reverse=True)
    merged_prs = recently_merged(issues, now)

    # agents: running counts per runner profile, caps from config
    dcfg = cfg.get('dispatch') or {}
    caps = dcfg.get('caps') or {}
    agents = []
    for name, prof in (dcfg.get('profiles') or {}).items():
        if name == 'codex':
            running = sum(1 for r in records if r.source == 'codex' and r.state == 'running')
        else:
            running = sum(1 for r in records if r.source != 'codex' and r.state == 'running'
                          and name.lower() in (r.model or '').lower())
        agents.append({'profile': name, 'label': prof.get('label') or name, 'running': running,
                       'cap': int(prof.get('cap') or caps.get(name) or caps.get('per_profile') or 1)})
    gem = [r for r in records if r.source == 'antigravity' or 'gemini' in (r.model or '').lower()]
    if gem and not any('gemini' in a['profile'].lower() for a in agents):
        # a filter chip for the Gemini conversations (Antigravity); not a dispatch profile, so no cap (0)
        agents.append({'profile': 'gemini', 'label': 'Gemini', 'cap': 0,
                       'running': sum(1 for r in gem if r.state == 'running')})

    # events from the snapshot diff, then persist the new snapshot
    prev = store.workspaces()
    cur = {k: _snapshot(by_key[k], ws[k], infos) for k in by_key}
    try:
        diff_events(store, prev, cur, by_key, issue_of, now)
    except Exception:
        pass
    try:
        TD.observe(store, prev, cur, issues, issue_of, now)     # what the Today page lists as done
    except Exception as e:                      # a board without the Today log rather than no board
        print(f'agent-hub today: {type(e).__name__}: {e}', file=sys.stderr)
    try:
        from . import timeline as TL
        TL.record(store, issues, merged_prs, now)               # merges, column moves, starts and progress notes
    except Exception as e:                      # a board without these events rather than no board
        print(f'agent-hub timeline: {type(e).__name__}: {e}', file=sys.stderr)
    store.save_snapshot(
        [{'id': p['id'], 'key': p['key'], 'title': p['title'], 'source': p['source'], 'evidence': p['evidence'],
          'root': (g['projects'].get(p['id']) or {}).get('root')} for p in projects if p['id'] in g['projects']],
        [{'id': i['id'], 'key': i['key'], 'title': i['title'], 'project_id': i['project_id'], 'type': i['type'],
          'column': i['column'], 'last_at': i['last_at']} for i in issues if i['id'] in g['issues']],
        [{'id': ws[k]['id'], 'issue_id': issue_of.get(k), 'source': by_key[k].source, 'native_id': by_key[k].native_id,
          'snapshot': cur[k]} for k in by_key], now=now)
    events = turn_wording(store.events(50))

    activity, events_24h = store.activity_24h(now)

    nums = dict(store.db.execute('SELECT id, rowid FROM issue').fetchall())
    for i in shown:
        i['num'] = nums.get(i['id'], 0)     # the hub's own task number, shown as #N when there is no ticket key

    from . import inbox_ai
    sugg, inbox_ai_state = inbox_ai.merge(g['suggestions'], store, shown, projects)
    if inbox_ai_state:
        extras = {**extras, 'inbox_ai': inbox_ai_state}
    if any(i['id'] == ONEOFF_ID and not i['archived'] for i in shown) and not any(x['issue_id'] == ONEOFF_ID for x in sugg):
        # the folded one-off Codex runs (no branch, nothing came after): the inbox suggests archiving them as one row
        sugg.append({'issue_id': ONEOFF_ID, 'project_id': '', 'action': 'archive', 'confidence': 'high',
                     'evidence': tr('No branch, no follow-up · last {n} days',
                                    n=int(U.window_s(cfg) // 86400))})

    return {
        'now': now, 'version': __version__,
        'health': [{'source': h.source, 'ok': h.ok, 'count': h.count, 'note': h.note} for h in health],
        'agents': agents, 'projects': projects, 'issues': shown, 'prs': prs, 'merged_prs': merged_prs, 'events': events,
        'inbox_suggestions': sugg,
        'capabilities': capabilities(cfg, records, agents, disp),
        'docs_count': _docs_count(store),
        'activity_24h': activity, 'events_24h': events_24h,
        'spaces': spaces,
        'wip': wip_limits(cfg),
        'lang': _lang(cfg),
        **extras,
    }


def _pr_owner(w):
    return {'title': w['title'], 'model': w['model'], 'native_id': w['native_id'], 'vendor': w.get('vendor') or ''}


def recently_merged(issues, now):
    """PRs merged in the last 7 days, newest first, with their task and owner (the PRs page's last section). A merged
    PR whose merge time is not known is left out: gh reads a PR while it is open and once more when it merges, so
    that is one the hub never saw open."""
    from . import today as TD
    out, seen = [], set()
    for i in issues:
        for w in i['workspaces']:
            for p in w['prs']:
                at = TD.merged_at(p) if p['state'] == 'MERGED' and p['url'] not in seen else 0
                if at and now - at < TD.MERGED_WINDOW_S:
                    seen.add(p['url'])
                    out.append({**p, 'merged_at': p.get('merged_at') or p.get('updated_at') or '', 'issue_id': i['id'],
                                'owner': _pr_owner(w)})
    out.sort(key=TD.merged_at, reverse=True)
    return out


def _lang(cfg):
    from .i18n import lang
    return lang(cfg)


def wip_limits(cfg):
    """Column WIP limits (Jira column constraints) from config ui.wip: {column: max cards}, positive ints only."""
    raw = ((cfg or {}).get('ui') or {}).get('wip') or {}
    if not isinstance(raw, dict):
        return {}
    return {k: int(v) for k, v in raw.items() if k in COLUMNS and isinstance(v, int) and not isinstance(v, bool) and v > 0}


# ---------------------------------------------------------------- phase 2: hand-made issues, docs, runs, capabilities

def _docs_count(store):
    """Sidebar Docs count: docs found in place (copies folded) plus copied docs. Read from the store; the scan
    itself runs in the background (agent_hub.doc_scan)."""
    try:
        return store.docs_count()
    except Exception:
        return 0


def dispatch_module():
    """agent_hub.dispatch (track E) when it is installed, else None."""
    import importlib
    try:
        return importlib.import_module('agent_hub.dispatch')   # honours sys.modules (tests stub or hide it)
    except Exception:
        return None


def handmade_issues(issue_manual, grouped):
    """Hand-made issues that no session has joined yet: column todo (or the manual column)."""
    out = []
    for iid, m in issue_manual.items():
        if m.get('created_by') != 'user' or iid in grouped:
            continue
        col, src = G.derive_column([], manual=m.get('column'))
        title = m.get('title') or m.get('auto_title') or ''        # '' = created without a title (Untitled)
        out.append({
            'id': iid, 'key': '', 'title': title, 'type': 'bug' if BUG_RX.search(title) else 'task',
            'project_id': m.get('project') or None, 'repo': m.get('repo') or '', 'created_by': 'user',
            'body': m.get('body') or '', 'column': col, 'column_source': src, 'needs': '', 'ci_red': False,
            'last_step': '', 'context': None,
            'membership': {'source': 'manual', 'evidence': tr('created by hand'), 'locked': True}, 'derived_from': '',
            'state_guessed': False, 'workspaces': [], 'docs': [], 'runs': [],
            'archived': bool(m['archived']) if m.get('archived') is not None else False, 'kept': False,
            'last_at': m.get('last_at') or m.get('created_at') or 0,
        })
    return out


def doc_json(d, cfg):
    from .docs import doc_url
    return {'id': d['id'], 'title': d['title'], 'kind': d['kind'], 'url': doc_url(d['id'], cfg)}


def resolve_session_target(v, issue_of, records):
    """'session:<v>' -> issue id. v is '<source>:<native id>', a bare native id (local_… / cli uuid / codex id),
    or a Claude CLI session id that a Desktop record lists among its cli ids."""
    if v in issue_of:
        return issue_of[v]
    for r in records:
        if r.native_id == v or v in (r.extra.get('cli_ids') or []):
            return issue_of.get(G.skey(r))
    return None


def attach_docs(issues, store, cfg, issue_of, records):
    links = store.doc_links()
    if not links:
        return
    docs = {d['id']: d for d in store.docs()}
    by_issue = {}
    for ln in links:
        d = docs.get(ln['doc_id'])
        t = ln['target'] or ''
        if not d:
            continue
        iid = t[6:] if t.startswith('issue:') else (resolve_session_target(t[8:], issue_of, records)
                                                     if t.startswith('session:') else None)
        if iid:
            lst = by_issue.setdefault(iid, [])
            if all(x['id'] != d['id'] for x in lst):
                lst.append(doc_json(d, cfg))
    for i in issues:
        i['docs'] = by_issue.get(i['id'], [])


def attach_runs(issues, disp, cfg=None):
    fn = getattr(disp, 'runs_for_issue', None) if disp else None
    if not fn:
        return
    # the real dispatch takes the board's cfg (one config load per board, not one per issue)
    with_cfg = cfg is not None and 'cfg' in inspect.signature(fn).parameters
    for i in issues:
        try:
            i['runs'] = list((fn(i['id'], cfg=cfg) if with_cfg else fn(i['id'])) or [])
        except Exception:
            i['runs'] = []


PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'approve']


def capabilities(cfg, records, agents=None, disp=None):
    """What the UI may offer (docs/api-v2.md, phase 2). Track E's dispatch.capabilities() when installed."""
    from .docs import content_port
    extra = {'content_port': content_port(cfg)}   # the docs reader frames HTML docs from this read-only port
    fn = getattr(disp, 'capabilities', None) if disp else None
    if fn:
        try:
            c = fn(cfg, records)
            if isinstance(c, dict):
                return {'write': True, **c, **extra}
        except Exception:
            pass
    dcfg = cfg.get('dispatch') or {}
    caps = dcfg.get('caps') or {}
    running = {a['profile']: a['running'] for a in agents or []}
    profiles = [{'name': n, 'label': p.get('label') or n, 'model': p.get('model') or '',
                 'cap': int(p.get('cap') or caps.get(n) or caps.get('per_profile') or 1),
                 'running': running.get(n, 0), 'queued': 0}
                for n, p in (dcfg.get('profiles') or {}).items() if isinstance(p, dict)]
    repos = [{'name': n, 'short': (r or {}).get('short') or n, 'side': (r or {}).get('side') or '',
              'path': (r or {}).get('path') or None} for n, r in (cfg.get('repos') or {}).items()]
    return {'write': True, 'dispatch': False, 'profiles': profiles, 'permission_modes': list(PERMISSION_MODES),
            'default_profile': profiles[0]['name'] if profiles else '',
            'default_budget_usd': dcfg.get('budget_usd'), 'default_permission_mode': dcfg.get('permission_mode') or 'default',
            'repos': repos,
            'switches': {k: bool(v) for k, v in (cfg.get('switches') or {}).items() if not k.startswith('_')}, **extra}


# ---------------------------------------------------------------- wave 3 (track H): issue extras, approvals, callers

META_DEFAULTS = {'claims': [], 'state_source': None, 'priority': None, 'tags': [], 'parent_id': None, 'children': [],
                 'relations': [], 'approvals': [], 'run_requests': [], 'category': 'misc', 'category_source': 'default',
                 'priority_source': None, 'tags_source': None, 'estimate': None}


def spawn_parents(issues, records, issue_of):
    """{issue id: parent issue id} from the spawn tree: the task of the nearest ancestor session (parent chain, then
    the startChain root) that sits in another task. The anchor session is asked first, then the other members."""
    by_native = {r.native_id: r for r in records}
    by_key = {G.skey(r): r for r in records}
    out = {}
    for i in issues:
        for k in [w_key(w) for w in i.get('workspaces') or []]:
            r = by_key.get(k)
            if r is None:
                continue
            chain, cur, seen = [], r, {r.native_id}
            while cur.parent_native_id and cur.parent_native_id in by_native and cur.parent_native_id not in seen:
                cur = by_native[cur.parent_native_id]
                seen.add(cur.native_id)
                chain.append(cur)
            if r.root_native_id and r.root_native_id in by_native and r.root_native_id not in seen:
                chain.append(by_native[r.root_native_id])
            hit = next((issue_of.get(G.skey(a)) for a in chain
                        if issue_of.get(G.skey(a)) and issue_of.get(G.skey(a)) != i['id']), None)
            if hit:
                out[i['id']] = hit
                break
    return out


def w_key(w):
    return f"{w.get('source')}:{w.get('native_id')}"


def effective_parents(manual, manual_ids, auto, ids):
    """Manual parents (and manual clears) win; an auto parent is kept only when both ends are on the board and it
    closes no cycle."""
    par = dict(manual)
    for iid in sorted(auto):
        if iid in manual_ids or iid in par or auto[iid] not in ids or iid not in ids:
            continue
        cur, seen, cycle = auto[iid], {iid}, False
        while cur:
            if cur in seen:
                cycle = True
                break
            seen.add(cur)
            cur = par.get(cur)
        if not cycle:
            par[iid] = auto[iid]
    return par


def attach_spaces(issues, shown, projects, store, cfg):
    """space / seq / space_aliases on every issue (folded Codex one-offs and their card included), space on every
    project; returns the board's `spaces` (agent_hub.spaces), counted over the shown cards. A failure leaves the
    board without spaces rather than without a board."""
    from . import spaces as SP
    try:
        SP.assign(issues, projects, store, cfg)
        card = next((i for i in shown if i.get('collapsed')), None)
        if card is not None:
            folded = set(card['collapsed']['issue_ids'])
            cnt = {}
            for i in issues:
                if i['id'] in folded:
                    cnt[i['space']] = cnt.get(i['space'], 0) + 1
            card['space'] = min(cnt, key=lambda k: (-cnt[k], k)) if cnt else SP.MISC['key']
            card['space_evidence'] = tr('folded one-off Codex runs')
            SP.number(store, [card])
        return SP.spaces_json(SP.Mapper(cfg, store), shown)
    except Exception as e:
        print(f'agent-hub spaces: {type(e).__name__}: {e}', file=sys.stderr)
        return []


def attach_meta(issues, store, cfg=None, auto_parents=None):
    """Priority, tags, parent / children, relations, pending approvals and run requests on every issue. A parent set
    by hand (or cleared by hand) wins; otherwise the parent comes from the spawn tree (auto_parents). An issue
    with a pending approval (or run request) waits on the user: needs "Waiting for your approval: <tool> <summary>", column attention
    unless the column is manual, and the hub-run workspace asking shows waiting. Returns the top-level additions
    {tags, approvals, run_requests}."""
    from . import approvals as A
    from . import categories as K
    from . import inbox_ai
    from . import issue_meta as M
    try:
        ai_cats = inbox_ai.categories(store)
    except Exception:
        ai_cats = {}
    try:
        mm = M.meta_maps(store)
        aps = A.pending(store, limit_s=A.timeout_s(cfg))
        rqs = A.pending_requests(store)
        tags = M.list_tags(store)
    except Exception:                 # a store older than v3 (should not happen: Store() migrates)
        return {'tags': [], 'approvals': [], 'run_requests': []}
    ids = {i['id'] for i in issues}
    parents = effective_parents(mm['parent'], mm.get('parent_manual') or set(), auto_parents or {}, ids)
    children = {}
    for c, p in parents.items():
        if p:
            children.setdefault(p, []).append(c)
    for i in issues:
        iid = i['id']
        run_ids = {(w.get('run') or {}).get('id') for w in i['workspaces']} | {(r or {}).get('id') for r in i.get('runs') or []}
        run_ids.discard(None)
        mine = [a for a in aps if a['issue_id'] == iid or (a.get('run_id') and a['run_id'] in run_ids)]
        reqs = [r for r in rqs if r['issue_id'] == iid]
        cat, cat_by = mm.get('category', {}).get(iid, (None, None))
        cat, cat_src = K.derive(i, cat, cat_by, ai_cats.get(iid))
        by = mm.get('by', {}).get(iid) or {}
        i.update(priority=mm['priority'].get(iid), tags=list(mm['tags'].get(iid, [])), parent_id=parents.get(iid),
                 children=list(children.get(iid, [])), relations=list(mm['relations'].get(iid, [])),
                 approvals=[A.to_json(a) for a in mine], run_requests=[A.request_json(r) for r in reqs],
                 category=cat, category_source=cat_src,
                 priority_source=by.get('priority') if mm['priority'].get(iid) else None,
                 tags_source=by.get('tags') if mm['tags'].get(iid) else None,
                 estimate=mm.get('estimate', {}).get(iid))
        need = ''
        if mine:
            need = tr('Waiting for your approval: {v0} {v1}', v0=mine[0]['tool'], v1=mine[0].get('summary') or '').strip()
            for w in i['workspaces']:
                if (w.get('run') or {}).get('id') in {a.get('run_id') for a in mine}:
                    w.update(state='waiting', live=True, needs=need)
        elif reqs:
            need = tr('Waiting for you to approve a dispatch: {v0} · ', v0=reqs[0]['profile']) + (tr('cap ${v0:g}', v0=float(reqs[0]['budget_usd'])) if reqs[0]['budget_usd'] else tr('no budget cap'))
        if need:
            i['needs'] = need
            if i.get('column_source') != 'manual':
                i['column'] = 'attention'
    return {'tags': tags, 'approvals': [A.to_json(a) for a in aps], 'run_requests': [A.request_json(r) for r in rqs]}


_callers = {}


def caller_index(records, issue_of, ws):
    """Who is calling (MCP get_context / report_progress): {'by_id': {id: entry}, 'paths': [(dir, entry)]} where an
    id is a session key, a native id, a Claude CLI session id a Desktop record names, or a hub run's id / session id,
    and dirs are worktrees and cwds (longest first). entry: {issue_id, workspace_id, source, native_id, run_id, title,
    cwd, worktree, progress_dirs, last_at}."""
    by_id, paths = {}, []
    for r in records:
        k = G.skey(r)
        iid = issue_of.get(k)
        if not iid:
            continue
        run = r.extra.get('run') or {}
        e = {'issue_id': iid, 'workspace_id': (ws.get(k) or {}).get('id') or '', 'source': r.source,
             'native_id': r.native_id, 'run_id': run.get('id') or (r.native_id if r.source == 'hub-run' else ''),
             'title': r.title, 'cwd': r.cwd, 'worktree': r.worktree, 'progress_dirs': list(r.progress_dirs or []),
             'last_at': r.last_at}
        for x in [k, r.native_id, run.get('id'), run.get('session_id')] + list(r.extra.get('cli_ids') or []):
            if x and (x not in by_id or by_id[x]['last_at'] < r.last_at):
                by_id[x] = e
        for d in (r.worktree, r.cwd):
            if d:
                paths.append((os.path.realpath(d), e))
    paths.sort(key=lambda pe: (-len(pe[0]), pe[1]['source'] == 'desktop' and not pe[1]['worktree'], -pe[1]['last_at']))
    return {'by_id': by_id, 'paths': paths}


def caller_index_for(path):
    return _callers.get(path) or {'by_id': {}, 'paths': []}


ONEOFF_ID = 'i_codex_oneoff'


def collapse_codex_oneoffs(issues, keep_ws=30):
    """Fold finished, unfiled Codex runs that have no branch (no way to tell who started them) into one card.
    Running or waiting runs, kept, locked or filed ones stay as they are."""
    def oneoff(i):
        return (i['project_id'] is None and i['column'] == 'done' and not i.get('kept')
                and not i['membership'].get('locked') and i['workspaces']
                and all(w['source'] == 'codex' and not w.get('branch') for w in i['workspaces']))
    fold = [i for i in issues if oneoff(i)]
    if len(fold) < 2:
        return issues
    wss = sorted((w for i in fold for w in i['workspaces']), key=lambda w: -w['last_at'])
    card = {'id': ONEOFF_ID, 'key': '', 'title': tr('One-off Codex runs · {n_fold}', n_fold=len(fold)), 'type': 'task',
            'project_id': None, 'repo': '', 'column': 'done', 'column_source': 'derived', 'needs': '',
            'ci_red': False, 'last_step': fold[0]['title'], 'context': None,
            'membership': {'source': 'inbox', 'evidence': tr('No branch, and its source conversation is unknown'), 'locked': False},
            'derived_from': '', 'state_guessed': True, 'workspaces': wss[:keep_ws], 'docs': [], 'runs': [],
            'created_by': 'auto', 'body': '',
            'archived': all(i['archived'] for i in fold), 'kept': False,
            'last_at': max(i['last_at'] for i in fold),
            'collapsed': {'count': len(fold), 'issue_ids': [i['id'] for i in fold]}}
    rest = [i for i in issues if not oneoff(i)]
    rest.append(card)
    rest.sort(key=lambda i: (i['archived'], -i['last_at']))
    return rest


# ---------------------------------------------------------------- replay table

def table(board, width=None):
    """Plain-text table: issue, project, source, column, evidence. Titles only."""
    proj = {p['id']: (p['key'] or p['title']) for p in board['projects']}
    rows = []
    for i in sorted(board['issues'], key=lambda i: (i['project_id'] is None, proj.get(i['project_id']) or '', -i['last_at'])):
        srcs = '+'.join(sorted({w['source'] for w in i['workspaces']}))
        rows.append((_short(i['title'], 46), _short(proj.get(i['project_id']) or tr('Unsorted'), 22),
                     f"{i['membership']['source']}/{srcs}" + (f" ×{len(i['workspaces'])}" if len(i['workspaces']) > 1 else ''),
                     i['column'] + ('*' if i['column_source'] == 'manual' else ''),
                     _short(i['membership']['evidence'], 40)))
    head = ('issue', 'project', 'source', 'column', 'evidence')
    w = [max(_dw(r[c]) for r in rows + [head]) for c in range(5)]
    lines = ['  '.join(_pad(h, w[c]) for c, h in enumerate(head)), '  '.join('-' * x for x in w)]
    lines += ['  '.join(_pad(r[c], w[c]) for c in range(5)) for r in rows]
    inbox = sum(1 for i in board['issues'] if not i['project_id'])
    lines.append('')
    lines.append(f"issues {len(board['issues'])}  projects {len(board['projects'])}  inbox {inbox}  "
                 f"suggestions {len(board['inbox_suggestions'])}  open PRs {len(board['prs'])}")
    for h in board['health']:
        lines.append(f"health {h['source']}: {'ok' if h['ok'] else 'BAD'} {h['note']}")
    return '\n'.join(lines)


def _dw(s):
    return sum(2 if ord(ch) > 0x2E80 else 1 for ch in s)


def _pad(s, n):
    return s + ' ' * max(0, n - _dw(s))


def main(argv=None):
    ap = argparse.ArgumentParser(prog='python3 -m agent_hub.board')
    ap.add_argument('--table', action='store_true', help='print the grouping table for the session window')
    ap.add_argument('--json', action='store_true', help='print the board JSON')
    ap.add_argument('--data', help='data dir (default AGENT_HUB_DATA or config data_dir)')
    ap.add_argument('--no-gh', action='store_true', help='do not call gh; use cached PR states only')
    a = ap.parse_args(argv)
    if a.data:
        os.environ['AGENT_HUB_DATA'] = a.data
    cfg = load_config()
    b = build(cfg, block_prs=None if a.no_gh else True)
    if a.json:
        print(json.dumps(b, ensure_ascii=False, indent=1))
    else:
        print(table(b))
    return 0


if __name__ == '__main__':
    sys.exit(main())
