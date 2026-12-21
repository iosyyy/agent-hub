"""Progress dirs (files: progress.jsonl, config.json, report.json) attached to session records.

Sources: `<session cwd>/.live-progress` and every registry.json entry with a dir. A dir goes to its registered owner
session id, else to the session with the deepest cwd that contains it (ported from src/hub.py state_payload). A
registered dir no session owns becomes a page-only record (source manual). Read-only: unlike the legacy auto_pages,
nothing is written to registry.json.

PR refs named in report.json rows ("#3078", "h5 #3123") are extracted with repo hints built from config.repos (no
hard-coded repo names); board.py reads their real state and flags the stale ones.
"""
from __future__ import annotations

import json
import os
import re

from .. import locale_zh_matchers as ZHM
from ..i18n import tr
from ..model import SessionRecord, SourceHealth
from . import _util as U
from .manual import _ts, registry

PR_REF = re.compile(r'(?:\b([A-Za-z][\w-]*)\s*)?#(\d{2,5})\b')
OPEN_WORDS = ('PENDING', 'WARN', 'RUNNING', 'open') + ZHM.OPEN_WORDS


def repo_hints(cfg):
    """[(regex, 'owner/name')] from config.repos: each repo's key and short name, matched as a word."""
    out = []
    for key, r in ((cfg or {}).get('repos') or {}).items():
        gh = (r or {}).get('github')
        if not gh:
            continue
        names = {key, (r or {}).get('short') or ''} - {''}
        names |= set((r or {}).get('aliases') or [])
        rx = re.compile(r'(?<![\w-])(' + '|'.join(re.escape(n) for n in sorted(names, key=len, reverse=True)) + r')(?![\w-])', re.I)
        out.append((rx, gh))
    return out


def repo_of_path(p, cfg):
    """The config repo whose directory name appears in a path (e.g. …/acme-h5/.claude/worktrees/x)."""
    parts = set((p or '').split('/'))
    for key, r in ((cfg or {}).get('repos') or {}).items():
        if key in parts:
            return key, r or {}
    return None, {}


def read_steps(d):
    steps = []
    try:
        with open(os.path.join(d, 'progress.jsonl'), encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    j = json.loads(line)
                except Exception:
                    continue
                if isinstance(j, dict):
                    steps.append(j)
    except Exception:
        pass
    return steps


def pr_refs(d, cfg, default_repo=None):
    rep = U.read_json(os.path.join(d, 'report.json')) or {}
    hints = repo_hints(cfg)
    refs, seen = [], set()
    for sec in rep.get('sections') or []:
        for row in (sec or {}).get('rows') or []:
            if not isinstance(row, dict):
                continue
            text = ' '.join(str(row.get(k) or '') for k in ('name', 'value', 'note'))
            for m in PR_REF.finditer(text):
                hint, num = m.group(1) or '', int(m.group(2))
                repo = next((gh for rx, gh in hints if rx.search(hint)), None) \
                    or next((gh for rx, gh in hints if rx.search(row.get('name') or '')), None) or default_repo
                if not repo:
                    continue
                url = f'https://github.com/{repo}/pull/{num}'
                if url in seen:
                    continue
                seen.add(url)
                said = (row.get('status') or '') + ' ' + text
                claims_open = any(w.lower() in said.lower() for w in OPEN_WORDS) and row.get('status') not in ('PASS', 'DONE')
                refs.append({'label': f"{repo.split('/')[-1]}#{num}", 'url': url, 'repo': repo, 'number': num,
                             'row': row.get('name') or '', 'claims_open': claims_open})
    return refs


def summarize(d, cfg, reg_item=None):
    """Summary in the docs/api-v2.md workspaces[].progress shape, plus fields board.py uses for events and stale PRs."""
    steps = read_steps(d)
    cfgj = U.read_json(os.path.join(d, 'config.json')) or {}
    latest = {}
    for s in steps:
        latest[s.get('step', '')] = s.get('status', '')
    counts = {'PASS': 0, 'FAIL': 0, 'RUNNING': 0, 'DONE': 0, 'PENDING': 0}
    for st in latest.values():
        counts[st] = counts.get(st, 0) + 1
    mt = U.mtime(os.path.join(d, 'progress.jsonl'))
    now = U.now(cfg)
    reg_item = reg_item or {}
    pid = reg_item.get('id') or ''
    port = (((cfg or {}).get('ports') or {}).get('content')) or 18801
    kind = cfgj.get('kind') or 'ui'
    out = {
        'id': pid, 'dir': d, 'title': cfgj.get('title') or reg_item.get('title') or os.path.basename(os.path.dirname(d)),
        'url': f'http://127.0.0.1:{port}/p/{pid}/' if pid else '',
        'counts': counts, 'total': len(latest),
        'recent': [{'ts': s.get('ts') or '', 'step': s.get('step') or '', 'status': s.get('status') or '',
                    'text': s.get('text') or '', 'major': bool(s.get('major'))} for s in steps[-3:][::-1]],
        'idle_h': round((now - mt) / 3600, 1) if mt else None, 'last_at': mt, 'kind': kind,
        'majors': [{'key': f"{d}|{s.get('ts')}|{s.get('step')}", 'ts': s.get('ts') or '', 'step': s.get('step') or '',
                    'text': s.get('text') or ''} for s in steps if s.get('major')][-20:],
        'last_status': steps[-1].get('status') if steps else '',
        'last_key': f"{d}|{steps[-1].get('ts')}|{steps[-1].get('step')}" if steps else '',
        'registered': bool(pid), 'stale_prs': [],
    }
    if kind != 'ui':
        rep = U.read_json(os.path.join(d, 'report.json')) or {}
        rows = [r for sec in rep.get('sections') or [] for r in (sec or {}).get('rows') or [] if isinstance(r, dict)]
        out['report'] = {'has': bool(rep), 'pass': sum(1 for r in rows if r.get('status') in ('PASS', 'DONE')),
                         'fail': sum(1 for r in rows if r.get('status') == 'FAIL'),
                         'warn': sum(1 for r in rows if r.get('status') in ('WARN', 'PENDING'))}
    if reg_item.get('keep'):
        out['archived'] = None
    elif reg_item.get('archived'):
        out['archived'] = 'pinned'
    elif out['last_status'] == 'DONE':
        out['archived'] = 'done'
    elif mt and now - mt > float((cfg or {}).get('archive_idle_hours', 24)) * 3600:
        out['archived'] = 'idle'
    else:
        out['archived'] = None
    out['kept'] = bool(reg_item.get('keep'))
    return out


def attach(records, cfg):
    """Adds progress summaries to records (record.progress_dirs, record.extra['progress']) and appends page-only
    records for registered dirs no session owns. Returns SourceHealth."""
    reg = registry(cfg)
    by_dir = {}
    for it in reg:
        d = it.get('dir')
        if d and os.path.isfile(os.path.join(d, 'progress.jsonl')):
            by_dir.setdefault(os.path.abspath(d), it)
    dirs = dict.fromkeys(by_dir)               # ordered set of dirs
    for r in records:
        if r.cwd:
            d = os.path.join(r.cwd, '.live-progress')
            if os.path.isfile(os.path.join(d, 'progress.jsonl')):
                dirs.setdefault(os.path.abspath(d), None)
    byid = {r.native_id: r for r in records}
    attached, orphans, bad = 0, 0, 0
    now = U.now(cfg)
    for d in dirs:
        it = by_dir.get(d) or {}
        try:
            summ = summarize(d, cfg, it)
        except Exception:
            bad += 1
            continue
        owner = (it.get('owner') or {}).get('session_id') if isinstance(it.get('owner'), dict) else ''
        target = byid.get(owner) if owner else None
        if not target:
            best = None
            for r in records:
                c = (r.cwd or '').rstrip('/')
                if c and (d == c or d.startswith(c + '/')):
                    if not best or len(c) > len(best.cwd.rstrip('/')) or \
                            (len(c) == len(best.cwd.rstrip('/')) and r.last_at > best.last_at):
                        best = r
            target = best
        repo_key, repo = repo_of_path(d if target is None else (target.cwd or d), cfg)
        summ['pr_refs'] = pr_refs(d, cfg, (repo or {}).get('github'))
        if target is None:
            if not it or now - (summ['last_at'] or _ts(it.get('added'))) > U.window_s(cfg):
                continue
            orphans += 1
            owner_d = it.get('owner') if isinstance(it.get('owner'), dict) else {}
            target = SessionRecord(source='manual', native_id='page:' + it['id'], title=summ['title'],
                                   model=owner_d.get('model') or '', state='idle', state_guessed=True,
                                   last_at=summ['last_at'], root_native_id='page:' + it['id'],
                                   extra={'page_only': True, 'session': owner_d.get('session') or it.get('session') or ''})
            records.append(target)
            byid[target.native_id] = target
        else:
            attached += 1
        target.progress_dirs.append(d)
        target.extra.setdefault('progress', []).append(summ)
        if summ['last_at'] > target.last_at and target.extra.get('page_only'):
            target.last_at = summ['last_at']
    note = tr('{v0} progress pages', v0=attached + orphans) + (tr(' ({orphans} without a conversation)', orphans=orphans) if orphans else '') + \
           (tr(', {bad} unreadable', bad=bad) if bad else '')
    return SourceHealth('progress', bad == 0, attached + orphans, note)
