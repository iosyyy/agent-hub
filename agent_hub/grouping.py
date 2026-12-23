"""Grouping: SessionRecords -> projects / issues / workspaces. Pure functions, no IO.

Order (docs/api-v2.md, minutes 2026-12-18), first hit wins and records its source + evidence (Chinese):
  1. manual  — a membership lock set by the user
  2. ticket  — a whitelisted ticket (config ticket_prefixes) in the title, branch or an own PR's title
  3. spawn   — the spawn tree root (Desktop startChain / spawnedFrom; Codex subthreads are already folded); an
               Antigravity sub-agent always joins its parent conversation's task as another workspace
  4. pr / branch — shares an own PR or a non-default branch with another session (joins that issue as a workspace)
  5. inbox   — none of the above (project_id None), with suggestions by shared PR / branch / directory
Auto project creation: a whitelisted ticket, or a spawn tree with >= 2 children related to the root (same branch,
PR or ticket; unrelated children become their own issues, 2026-12-19). A lone session becomes an issue only. A spawn tree below the threshold is one issue: the child joins
the root's issue as another workspace.
"""
from __future__ import annotations

import re

from . import runs as R
from .i18n import tr

DEFAULT_BRANCHES = frozenset({'', 'main', 'master', 'dev', 'develop', 'HEAD', 'trunk', 'staging', 'release'})
PALETTE = ('#9f8fef', '#5fb3f9', '#4fc08d', '#f0a35e', '#ef7d8f', '#4cc9c0', '#c78bf2', '#d8b44a', '#7aa2f7', '#e07b53')
RANK = {'manual': 0, 'ticket': 1, 'spawn': 2, 'pr': 3, 'branch': 3, 'inbox': 4}
SOURCE_PREF = {'desktop': 0, 'claude-cli': 1, 'hub-run': 1, 'hub-chat': 1, 'manual': 2, 'antigravity': 3, 'codex': 3}


# ---------------------------------------------------------------- tickets

def ticket_regex(prefixes):
    ps = [re.escape(p.upper()) for p in (prefixes or []) if p]
    if not ps:
        return None
    return re.compile(r'(?<![A-Za-z0-9])(' + '|'.join(sorted(ps, key=len, reverse=True)) + r')-(\d+)(?![A-Za-z0-9])',
                      re.I)


def extract_tickets(text, prefixes) -> list:
    """Whitelisted tickets in text, upper-cased, in order, unique. 'utf-8', 'SHA-256', 'ISO-8601' never match
    unless their prefix is whitelisted."""
    rx = ticket_regex(prefixes)
    if not rx or not text:
        return []
    out = []
    for m in rx.finditer(text):
        t = f'{m.group(1).upper()}-{m.group(2)}'
        if t not in out:
            out.append(t)
    return out


# ---------------------------------------------------------------- helpers

def skey(r) -> str:
    return f'{r.source}:{r.native_id}'


def short_id(r) -> str:
    nid = r.native_id or ''
    if r.source == 'desktop':
        core = nid[6:] if nid.startswith('local_') else nid
        return 'local_' + core.replace('-', '')[:8]
    if r.source == 'codex':
        return 'codex_' + nid.replace('-', '')[-12:]       # uuid v7: the head is a timestamp, shared by neighbours
    if r.source == 'antigravity':
        return 'ag_' + nid.replace('-', '')[:8]
    if r.source == 'claude-cli':
        return 'cli_' + nid.replace('-', '')[:8]
    return re.sub(r'[^A-Za-z0-9_-]+', '-', f'{r.source}_{nid}')[:40]


def color_for(key: str) -> str:
    h = 0
    for ch in key or '':
        h = (h * 131 + ord(ch)) & 0xFFFFFFFF
    return PALETTE[h % len(PALETTE)]


def _trim(s, n=24):
    s = (s or '').strip()
    return s if len(s) <= n else s[:n] + '…'


def own_prs(r) -> list:
    seen_only = set((r.extra or {}).get('seen_only_prs') or [])
    return [p for p in r.prs if getattr(p, 'url', '') and p.url not in seen_only]


def pr_label(p) -> str:
    repo = (getattr(p, 'repo', '') or '').split('/')[-1]
    return f'{repo}#{p.number}' if repo and getattr(p, 'number', 0) else p.url


def record_tickets(r, prefixes, pr_titles=None):
    """[(ticket, evidence)] from title, branch, own PR titles."""
    out, seen = [], set()
    for t in extract_tickets(r.title, prefixes):
        if t not in seen:
            seen.add(t)
            out.append((t, tr('title contains {t}', t=t)))
    for t in extract_tickets(r.branch, prefixes):
        if t not in seen:
            seen.add(t)
            out.append((t, tr('branch contains {t}', t=t)))
    for p in own_prs(r):
        title = (pr_titles or {}).get(p.url) or getattr(p, 'title', '') or ''
        for t in extract_tickets(title, prefixes):
            if t not in seen:
                seen.add(t)
                out.append((t, tr('PR title contains {t}', t=t)))
    return out


def resolve_root(r, by_native):
    """Top-most ancestor of r present in this snapshot (startChain root first, then the parent chain), or None."""
    if r.root_native_id and r.root_native_id != r.native_id and r.root_native_id in by_native:
        return by_native[r.root_native_id]
    top, cur, seen = None, r, {r.native_id}
    while cur.parent_native_id and cur.parent_native_id in by_native and cur.parent_native_id not in seen:
        cur = by_native[cur.parent_native_id]
        seen.add(cur.native_id)
        top = cur
    return top


def helpers_of(recs, by_native, manual=None):
    """{helper session key: root record}: Antigravity sub-agents (a parent conversation, a name like "verifier")
    whose top-most ancestor in this snapshot is an Antigravity conversation. A sub-agent the user placed by hand
    stays where it was put."""
    out = {}
    for r in recs:
        if r.source != 'antigravity' or not (r.extra or {}).get('subagent') or skey(r) in (manual or {}):
            continue
        root = resolve_root(r, by_native)
        if root is not None and root is not r and root.source == 'antigravity':
            out[skey(r)] = root
    return out


# ---------------------------------------------------------------- columns

IDLE_STAYS_S = 24 * 3600   # like Jira: a task stays In progress between turns; only a day without activity resolves it


def _rework(w):
    return (w.get('run') or {}).get('rework') or {}


def being_fixed(w) -> bool:
    """A problem of this run's PR was sent back to its agent and the result is not in yet (agent_hub.rework)."""
    return R.fixing(_rework(w))


def gave_up(w) -> bool:
    """Auto rework stopped and the PR is still open: it is the user's turn."""
    return bool(_rework(w).get('stopped')) and any(p.get('state') == 'OPEN' for p in w.get('prs') or [])


def derive_column(workspaces, pr_info=None, manual=None, now=None):
    """workspaces: [{'state', 'prs': [{'url','state','ci'}], 'last_at'}]. Returns (column, column_source).
    An agent ending a turn is not the task being done: with `now`, a session that is only idle
    (not archived, not ended) and was active within IDLE_STAYS_S keeps the task In progress."""
    if manual:
        return manual, 'manual'
    if not workspaces:
        return 'todo', 'derived'
    pr_info = pr_info or {}
    open_prs = []
    for w in workspaces:
        for p in w.get('prs') or []:
            st = (pr_info.get(p.get('url')) or {}).get('state') or p.get('state')
            if st == 'OPEN':
                open_prs.append({**p, **(pr_info.get(p.get('url')) or {}), 'fixing': being_fixed(w)})
    states = {w.get('state') for w in workspaces}
    ci_red = any(int((p.get('ci') or {}).get('fail') or 0) > 0 and not p['fixing'] for p in open_prs)
    if 'waiting' in states or ci_red or any(gave_up(w) for w in workspaces):
        return 'attention', 'derived'
    if 'running' in states or any(p['fixing'] for p in open_prs):
        return 'running', 'derived'
    if open_prs:
        return 'review', 'derived'
    if now is not None and any(w.get('state') == 'idle' and now - float(w.get('last_at') or 0) < IDLE_STAYS_S
                               for w in workspaces):
        return 'running', 'derived'
    return 'done', 'derived'


# ---------------------------------------------------------------- grouping

def group(records, prefixes, manual=None, pr_titles=None, default_branches=DEFAULT_BRANCHES, seeds=None):
    """records: list[SessionRecord]. manual: {session key: {'target': 'issue:<id>'|'project:<id>'|'inbox',
    'evidence': str}} (locks from the store). pr_titles: {url: title}. seeds: {issue id: {'project_id', 'title',
    'set_project'}} from the store (hand-made issues, issues with a manual project / title): a session locked to
    `issue:<id>` lands in that issue with the seed's title and project, and set_project wins over discovery.

    Returns {'issues': {id: issue}, 'projects': {id: project}, 'placement': {session key: {...}}, 'suggestions': [...]}
    where issue = {'id','key','title','project_id','anchor','members':[session keys],'membership':{source,evidence,locked}}
    """
    manual = manual or {}
    seeds = seeds or {}
    allrecs = list(records)
    by_key = {skey(r): r for r in allrecs}
    by_native = {r.native_id: r for r in allrecs}
    tickets = {skey(r): record_tickets(r, prefixes, pr_titles) for r in allrecs}
    helpers = helpers_of(allrecs, by_native, manual)
    recs = [r for r in allrecs if skey(r) not in helpers]
    issues, projects, place = {}, {}, {}
    used_ids = set()

    def new_issue(anchor, project_id, source, evidence, locked=False, issue_id=None, key=''):
        iid = issue_id or ('i_' + short_id(anchor))
        base, n = iid, 2
        while iid in used_ids and not issue_id:
            iid = f'{base}_{n}'
            n += 1
        used_ids.add(iid)
        k = skey(anchor)
        issues[iid] = {'id': iid, 'key': key or (tickets[k][0][0] if tickets.get(k) else ''), 'title': anchor.title,
                       'project_id': project_id, 'anchor': k, 'members': [k],
                       'membership': {'source': source, 'evidence': evidence, 'locked': locked}}
        place[k] = {'issue': iid, 'source': source, 'evidence': evidence, 'locked': locked}
        return iid

    def join(r, iid, source, evidence, locked=False):
        k = skey(r)
        issues[iid]['members'].append(k)
        place[k] = {'issue': iid, 'source': source, 'evidence': evidence, 'locked': locked}

    def ensure_project(pid, key, title, source, evidence, root=None):
        if pid not in projects:
            projects[pid] = {'id': pid, 'key': key, 'title': title, 'source': source, 'evidence': evidence,
                             'root': root, 'color': color_for(pid)}
        return pid

    # 1. manual locks
    pending_join = []
    for k, m in manual.items():
        r = by_key.get(k)
        if not r:
            continue
        tgt = (m or {}).get('target') or ''
        ev = (m or {}).get('evidence') or tr('filed by hand')
        if tgt.startswith('project:'):
            pid = tgt[8:]
            ensure_project(pid, (m or {}).get('project_key') or '', (m or {}).get('project_title') or pid, 'manual', ev)
            new_issue(r, pid, 'manual', ev, locked=True)
        elif tgt.startswith('issue:'):
            pending_join.append((r, tgt[6:], ev))
        else:   # 'inbox': pinned to Unsorted by hand
            new_issue(r, None, 'manual', ev or tr('moved back to Unsorted by hand'), locked=True)

    # 2. tickets
    for r in recs:
        k = skey(r)
        if k in place or any(r is x[0] for x in pending_join) or not tickets[k]:
            continue
        t, ev = tickets[k][0]
        pid = ensure_project('p_' + t, t, t, 'auto:ticket', tr('ticket {t}', t=t))
        new_issue(r, pid, 'ticket', ev, key=t)

    # manual joins to a named issue (the issue may be anchored by a session placed above, or not exist yet)
    for r, iid, ev in pending_join:
        if iid in issues:
            join(r, iid, 'manual', ev, locked=True)
        else:
            seed = seeds.get(iid) or {}
            new_issue(r, seed.get('project_id'), 'manual', ev, locked=True, issue_id=iid)
            if seed.get('title'):
                issues[iid]['title'] = seed['title']

    # 3. spawn trees — a child counts as the root's work only when it is related to it:
    #    same non-default branch, a shared own PR, or a shared ticket. An unrelated child (a side errand spawned from a coordinator) becomes its own issue and only remembers where it came from.
    def related(c, root):
        cb, rb = c.branch, root.branch
        if cb and cb == rb and cb not in default_branches:
            return True
        if {p.url for p in own_prs(c)} & {p.url for p in own_prs(root)}:
            return True
        return bool({t for t, _ in tickets[skey(c)]} & {t for t, _ in tickets[skey(root)]})

    derived_from = {}
    roots = {}
    for r in recs:
        root = resolve_root(r, by_native)
        if root is not None and root is not r:
            roots.setdefault(skey(root), []).append(r)
    for rk, children in sorted(roots.items(), key=lambda kv: by_key[kv[0]].last_at):
        root = by_key[rk]
        rel = [c for c in children if related(c, root)]
        for c in children:
            if c not in rel:
                derived_from[skey(c)] = root.title
        if not rel:
            continue
        if rk not in place and len(rel) >= 2:
            # no name of its own: a conversation's title is often a truncated prompt. The agent working in it names
            # it (set_meta requirement_title); the evidence says where it came from
            pid = ensure_project('p_' + short_id(root), '', '', 'auto:spawn',
                                 tr('spawn tree: {n_rel} related child conversations (root: "{v1}")', n_rel=len(rel), v1=_trim(root.title)), root=rk)
            new_issue(root, pid, 'spawn', tr('root of a spawn tree ({n_rel} related child conversations)', n_rel=len(rel)))
        root_issue = (place.get(rk) or {}).get('issue')
        root_pid = issues[root_issue]['project_id'] if root_issue else None
        ev = tr('spawned by "{v0}" and shares a branch / PR / ticket', v0=_trim(root.title))
        for c in sorted(rel, key=lambda x: x.last_at):
            ck = skey(c)
            if ck in place:
                continue
            if root_pid:
                new_issue(c, root_pid, 'spawn', ev)
            else:
                if not root_issue:
                    root_issue = new_issue(root, None, 'inbox', tr('no ticket, spawn link or shared branch / PR'))
                join(c, root_issue, 'spawn', ev)

    # 4. same PR / branch (union-find over own PR urls and non-default branches)
    parent = {skey(r): skey(r) for r in recs}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    link_ev = {}
    first_by = {}
    for r in recs:
        k = skey(r)
        keys = [('pr', p.url, tr('same PR {v0}', v0=pr_label(p))) for p in own_prs(r)]
        if r.branch and r.branch not in default_branches:
            keys.append(('branch', r.branch, tr('same branch {branch}', branch=r.branch)))
        for kind, val, ev in keys:
            o = first_by.setdefault((kind, val), k)
            if o != k:
                a, b = find(o), find(k)
                if a != b:
                    parent[b] = a
                link_ev.setdefault(k, (kind, ev))
                link_ev.setdefault(o, (kind, ev))
    comps = {}
    for r in recs:
        comps.setdefault(find(skey(r)), []).append(r)
    for members in comps.values():
        if len(members) < 2:
            continue

        def pref(x):
            p = place.get(skey(x))
            return (RANK.get(p['source'], 9) if p else 9, SOURCE_PREF.get(x.source, 9),
                    (x.extra or {}).get('created_at') or x.last_at)
        members.sort(key=pref)
        anchor = members[0]
        ak = skey(anchor)
        if ak not in place:
            new_issue(anchor, None, 'inbox', tr('no ticket, spawn link or shared branch / PR'))
        iid = place[ak]['issue']
        joined = []
        for m in members[1:]:
            mk = skey(m)
            if mk in place:
                continue
            kind, ev = link_ev.get(mk) or ('branch', tr('same branch'))
            join(m, iid, kind, ev)
            joined.append(ev)
        ms = issues[iid]['membership']
        if joined and ms['source'] == 'inbox' and not ms['locked']:
            ms['evidence'] = tr('unsorted; {n_joined} conversations joined by {v1}', n_joined=len(joined), v1=joined[0])

    # 5. inbox
    for r in sorted(recs, key=lambda x: -x.last_at):
        k = skey(r)
        if k not in place:
            src = derived_from.get(k)
            new_issue(r, None, 'inbox', tr('spawned by "{v0}" but shares no branch / PR / ticket', v0=_trim(src)) if src
                      else tr('no ticket, spawn link or shared branch / PR'))
    # 6. an Antigravity sub-agent ("verifier", "monitor") is a helper of its parent conversation: another workspace
    #    on the parent's task, never a task of its own
    for hk, root in sorted(helpers.items(), key=lambda kv: by_key[kv[0]].last_at):
        h = by_key[hk]
        iid = place[skey(root)]['issue']
        join(h, iid, 'spawn', tr('sub-agent "{name}" of "{v1}"', name=_trim(h.title), v1=_trim(root.title)))
        place[hk]['helper_of'] = skey(root)
    for k, src in derived_from.items():
        iid = (place.get(k) or {}).get('issue')
        if iid:
            issues[iid].setdefault('derived_from', src)
    for iid, seed in seeds.items():         # a manual project / title on an issue wins over discovery
        if iid not in issues:
            continue
        if seed.get('set_project'):
            issues[iid]['project_id'] = seed.get('project_id')
            ev = tr('created by hand') if seed.get('user') else tr('filed under the requirement by hand') if seed.get('project_id') else tr('moved back to Unsorted by hand')
            issues[iid]['membership'] = {'source': 'manual', 'locked': True, 'evidence': ev}
        if seed.get('title') or seed.get('user'):
            # a hand-made task created without a title stays Untitled until it is named, even when a run
            # or session has joined it
            issues[iid]['title'] = seed.get('title') or ''

    return {'issues': issues, 'projects': projects, 'placement': place,
            'suggestions': suggestions(issues, by_key, default_branches)}


def suggestions(issues, by_key, default_branches=DEFAULT_BRANCHES, max_share=3):
    """For inbox issues: projects whose sessions share an own PR, a non-default branch or the working directory.
    A directory shared by more than max_share issues (a repo root, ~/code) is too generic to suggest."""
    idx = {}
    cwd_issues = {}
    for iid, iss in issues.items():
        for k in iss['members']:
            r = by_key[k]
            c = (r.cwd or '').rstrip('/')
            if c:
                cwd_issues.setdefault(c, set()).add(iid)
            if iss['project_id']:
                for p in own_prs(r):
                    idx.setdefault(('pr', p.url), (iss['project_id'], tr('same PR {v0}', v0=pr_label(p))))
                if r.branch and r.branch not in default_branches:
                    idx.setdefault(('branch', r.branch), (iss['project_id'], tr('same branch {branch}', branch=r.branch)))
                if c:
                    idx.setdefault(('cwd', c), (iss['project_id'], tr('same directory {v0}', v0=c.rsplit("/", 1)[-1])))
    out = []
    for iid, iss in issues.items():
        if iss['project_id'] or iss['membership']['locked']:
            continue
        hit = None
        for k in iss['members']:
            r = by_key[k]
            cands = [('pr', p.url) for p in own_prs(r)]
            if r.branch and r.branch not in default_branches:
                cands.append(('branch', r.branch))
            c = (r.cwd or '').rstrip('/')
            if c and len(cwd_issues.get(c, ())) <= max_share and c.count('/') > 2:
                cands.append(('cwd', c))
            hit = next((idx[x] for x in cands if x in idx), None)
            if hit:
                break
        if hit:
            out.append({'issue_id': iid, 'project_id': hit[0], 'evidence': hit[1]})
    return out
