"""Hub runs (agent processes the hub dispatched) as session records, source 'hub-run'.

Read from the `run` table in <data dir>/hub.db (agent_hub.runs). A run shows while it is queued / running and for
the session window after it ended; a deleted run (worktree removed) never shows. record.extra['run'] carries the
wave-3 fields too: name, pinned, archived, repos, sessions, processes, dev (docs/api-v3.md § I). `claude -p` sessions have no Desktop URL, so open_url stays empty; the board links
the run itself (record.extra['run']).

State: queued / stopped -> idle, running -> running (waiting when its last text starts with the needs-you marker), done -> done
(waiting when it ended with the needs-you marker), failed -> failed.
"""
from __future__ import annotations

import os
import re

from .. import runs as R
from ..i18n import punct, tr
from ..model import PrRef, SessionRecord, SourceHealth
from ..store import Store
from . import _util as U

_stores = {}


def store_for(cfg, create=False):
    """The hub store, or None when there is no hub.db yet (discovery never creates it)."""
    path = os.path.join(U.data_dir(cfg), 'hub.db')
    if not create and not os.path.exists(path):
        return None
    st = _stores.get(path)
    if st is None:
        st = _stores[path] = Store(path)
    return st


def run_session_ids(cfg) -> set:
    """Session ids (claude session uuid / codex thread id) that belong to hub runs; other adapters skip them."""
    st = store_for(cfg)
    if st is None:
        return set()
    try:
        return R.session_ids(st)
    except Exception:
        return set()


PR_RX = re.compile(r'https://[^/]+/([^/]+/[^/]+)/pull/(\d+)')


def _prs(run):
    out = []
    for url in run.get('prs') or []:
        m = PR_RX.match(url)
        out.append(PrRef(url=url, repo=m.group(1) if m else '', number=int(m.group(2)) if m else 0, branch=run.get('branch') or ''))
    return out


def to_record(run, store=None) -> SessionRecord:
    st = run.get('state')
    needs = run.get('needs') or ''
    if st == 'running':
        state = 'waiting' if needs else 'running'
    elif st == 'done':
        state = 'waiting' if needs else 'done'
    elif st == 'failed':
        state = 'failed'
    else:
        state = 'idle'
    wt = run.get('worktree') or ''
    last = max(float(run.get('ended_at') or 0), float(run.get('started_at') or 0), float(run.get('updated_at') or 0),
               float(run.get('created_at') or 0))
    report = run.get('last_text') or run.get('error') or ''
    if len(report) > 300:
        report = report[:299] + '…'
    model = run.get('model') or ''
    return SessionRecord(
        source='hub-run', native_id=run['id'], title=run.get('title') or run.get('issue_key') or run['id'],
        model=U.model_name(model) if model.startswith('claude-') else model, cwd=wt, branch=run.get('branch') or '',
        worktree=wt, state=state, state_guessed=False, needs=needs, report=report, last_at=last,
        root_native_id=run['id'], pid=run.get('pid') if st == 'running' else None,
        progress_dirs=[os.path.join(wt, '.live-progress')] if wt and os.path.isdir(os.path.join(wt, '.live-progress')) else [],
        prs=_prs(run), open_url='', extra={'run': R.to_json(run, store), 'issue_id': run.get('issue_id') or '', 'repo': run.get('repo') or ''})


def discover(cfg):
    st = store_for(cfg)
    if st is None:
        return [], SourceHealth('hub-run', True, 0, tr('No task dispatched yet'))
    now = U.now(cfg)
    window = U.window_s(cfg)
    out = []
    for run in R.all_runs(st):
        if run.get('deleted_at'):
            continue            # deleted from the workspace menu (worktree removed)
        ended = float(run.get('ended_at') or run.get('updated_at') or run.get('created_at') or 0)
        if run['state'] not in R.ACTIVE and now - ended > window:
            continue
        out.append(to_record(run, st))
    running = sum(1 for r in out if r.state in ('running', 'waiting') and r.extra['run']['state'] == 'running')
    queued = sum(1 for r in out if r.extra['run']['state'] in ('queued', 'starting'))
    note = tr('{n_out} dispatched tasks ({running} running', n_out=len(out), running=running) + (tr(', {queued} queued', queued=queued) if queued else '') + punct('rparen')
    return out, SourceHealth('hub-run', True, len(out), note)
