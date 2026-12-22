"""Claude Desktop sessions: claude-code-sessions/<account>/<org>/local_*.json plus the transcript tail.

Ported from src/hub.py session_list / turn_open / session_title. Only metadata is read: the record's own fields
(title, model, cwd, branch, worktree, PRs, spawn links, the app's post-turn summary) and, from the transcript tail,
whether a turn is open and the last request's token usage. A session the app has not named, with no turn summary
either, is called by a short excerpt of its first user prompt (_util.first_prompt) instead of its folder.
"""
from __future__ import annotations

import glob
import os

from ..i18n import tr
from ..model import PrRef, SessionRecord, SourceHealth
from . import _util as U

DEFAULT_ROOT = '~/Library/Application Support/Claude/claude-code-sessions'


def own_title(d: dict) -> str:
    """The app's title, else its summary of the last turn; '' when the session has neither."""
    t = (d.get('title') or '').strip()
    if t.startswith('/'):                      # an auto title that is only the slash command typed first
        t = t.split(' ', 1)[1].strip() if ' ' in t else ''
    if not t:
        w = (d.get('turnWrapUp') or {}).get('description') or ''
        t = (w[:48] + '…') if len(w) > 48 else w
    return t


def placeholder_title(d: dict) -> str:
    return d.get('worktreeName') or os.path.basename(d.get('cwd') or '') or d.get('sessionId', '')


def session_title(d: dict) -> str:
    return own_title(d) or placeholder_title(d)


def asked_first(d: dict, cfg) -> str:
    """The first user prompt of the session's oldest transcript that has one."""
    idx = U.transcript_index(cfg)
    for cid in list(d.get('priorCliSessionIds') or []) + [d.get('cliSessionId'), d.get('lastAssistantCliSessionId')]:
        p = U.first_prompt(idx.get(cid)) if isinstance(cid, str) and cid else ''
        if p:
            return p
    return ''


def _prs(d: dict):
    prs, seen_only = [], []
    for p in d.get('prs') or []:
        if not isinstance(p, dict) or not p.get('url'):
            continue
        try:
            num = int(p.get('prNumber') or 0)
        except Exception:
            num = 0
        prs.append(PrRef(url=p['url'], repo=p.get('repo') or '', number=num, state=p.get('state') or '',
                         branch=p.get('branch') or ''))
        if p.get('onlySeen') or p.get('notOwnRead'):
            seen_only.append(p['url'])     # looked at, not worked on: shown, never used for grouping
    return prs, seen_only


def to_record(d: dict, cfg) -> SessionRecord | None:
    if not isinstance(d, dict) or d.get('recordKind', 'ccd') != 'ccd' or not d.get('sessionId'):
        return None
    now = U.now(cfg)
    la = (d.get('lastActivityAt') or d.get('createdAt') or 0) / 1000
    if now - la > U.window_s(cfg):
        return None
    cli = d.get('lastAssistantCliSessionId') or d.get('cliSessionId')
    tf = U.transcript_index(cfg).get(cli) if cli else None
    tail = U.transcript_tail_info(tf, cfg) if tf else {'open': None, 'used': 0, 'model': '', 'branch': ''}
    archived = bool(d.get('isArchived'))
    running = bool(tail['open']) and not archived
    pts = d.get('postTurnSummary') if isinstance(d.get('postTurnSummary'), dict) else {}
    fresh = not d.get('postTurnSummaryFor') or d.get('postTurnSummaryFor') == d.get('lastAssistantUuid')
    waiting = (not running and fresh and (pts.get('status_category') == 'blocked' or bool(pts.get('needs_action')))
               and not archived) or bool(d.get('interruptedAwaitingPerson'))
    cat = pts.get('status_category') or ''
    if running:
        state = 'running'
    elif waiting:
        state = 'waiting'
    elif archived:
        state = 'archived'
    else:
        # the app's 'completed' recap is about the turn, not the task: the session stays idle until it is archived
        state = 'idle'
    sp = d.get('spawnedFrom') if isinstance(d.get('spawnedFrom'), dict) else {}
    chain = d.get('startChain') if isinstance(d.get('startChain'), dict) else {}
    sid = d['sessionId']
    prs, seen_only = _prs(d)
    model = d.get('model') or tail.get('model') or ''
    used = int(tail.get('used') or 0)
    own = own_title(d) or asked_first(d, cfg)
    cli_ids = [x for x in [d.get('cliSessionId'), d.get('lastAssistantCliSessionId')] + list(d.get('priorCliSessionIds') or [])
               if isinstance(x, str) and x]
    return SessionRecord(
        source='desktop', native_id=sid, title=own or placeholder_title(d), model=U.model_name(model),
        cwd=d.get('cwd') or '', branch=d.get('branch') or tail.get('branch') or '',
        worktree=d.get('worktreePath') or '', state=state, state_guessed=False,
        needs=(pts.get('needs_action') or pts.get('status_detail') or '') if state == 'waiting' else '',
        report=(d.get('turnWrapUp') or {}).get('description') or pts.get('status_detail') or '',
        last_at=la, parent_native_id=sp.get('sessionId') or '',
        root_native_id=chain.get('firstSessionId') or sp.get('sessionId') or sid,
        context_used=used, context_window=U.context_window_for(model, used, cfg) if used else 0,
        prs=prs, open_url=f'claude://claude.ai/epitaxy/{sid}',
        extra={'cli_ids': sorted(set(cli_ids)), 'archived': archived, 'effort': d.get('effort') or '',
               'status_category': cat, 'worktree_name': d.get('worktreeName') or '', 'seen_only_prs': seen_only,
               'starred': bool(d.get('isStarred')), 'created_at': (d.get('createdAt') or 0) / 1000,
               'forked_from': d.get('forkedFromSessionId') or '', 'title_placeholder': not own})


# Every top-level key to_record() and its helpers read. read_json_cached keeps only these.
KEYS = ('recordKind', 'sessionId', 'title', 'cwd', 'worktreePath', 'worktreeName', 'branch', 'model', 'effort',
        'createdAt', 'lastActivityAt', 'isArchived', 'isStarred', 'interruptedAwaitingPerson', 'prs',
        'turnWrapUp', 'postTurnSummary', 'postTurnSummaryFor', 'lastAssistantUuid', 'cliSessionId',
        'lastAssistantCliSessionId', 'priorCliSessionIds', 'spawnedFrom', 'startChain', 'forkedFromSessionId')


def discover(cfg):
    root = U.path(cfg, 'desktop_sessions', DEFAULT_ROOT)
    if not os.path.isdir(root):
        return [], SourceHealth('desktop', False, 0, tr('No Desktop sessions directory found'))
    out, bad = [], 0
    files = glob.glob(os.path.join(root, '*', '*', 'local_*.json'))
    U.prune_stamp_cache(root, files)
    for f in files:
        d = U.read_json_cached(f, KEYS)
        if d is None:
            bad += 1
            continue
        try:
            r = to_record(d, cfg)
        except Exception:
            bad += 1
            continue
        if r:
            out.append(r)
    note = tr('Desktop: {n_out} conversations', n_out=len(out)) + (tr(', {bad} files unreadable', bad=bad) if bad else '')
    return out, SourceHealth('desktop', True, len(out), note)
