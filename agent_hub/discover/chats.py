"""Dashboard chats (agent_hub.chat, track K) as session records, source 'hub-chat'.

Only chats bound to an issue become records (docs/api-v3.md § K: "a chat bound to an issue shows as a workspace on that
issue"); their membership is locked to the issue when the chat is created. A chat shows while it runs and for the
session window after its last turn. Read from the `chat` table in <data dir>/hub.db; discovery never creates the db.

merge() is the one call discover_all() makes: it drops CLI / Codex records of sessions that belong to a chat (the chat
record shows them) and appends the chat records. It never raises.
"""
from __future__ import annotations

from ..i18n import tr
from ..model import SessionRecord, SourceHealth
from . import _util as U
from .runs import store_for

STATE = {'running': 'running', 'failed': 'failed'}


def _rows(cfg):
    from .. import chat as C
    st = store_for(cfg)
    if st is None or not C.has_table(st):
        return []
    return C.all_rows(st)


def to_record(row) -> SessionRecord:
    from .. import chat as C
    j = C.row_json(row)
    model = row.get('model') or ''
    title = row.get('title') or (tr('Codex conversation') if row.get('executor') == 'codex' else tr('Claude conversation'))
    report = (row.get('error') or '')[:300]
    return SessionRecord(
        source='hub-chat', native_id=row['id'], title=title,
        model=U.model_name(model) if model.startswith('claude-') else model, cwd=row.get('dir') or '',
        state=STATE.get(j['state'], 'idle'), state_guessed=False, report=report,
        last_at=float(row.get('last_at') or row.get('created_at') or 0), root_native_id=row['id'],
        extra={'chat': j, 'issue_id': row.get('issue_id') or '', 'session_id': row.get('session_id') or ''})


def discover(cfg):
    try:
        rows = _rows(cfg)
    except Exception as e:
        return [], SourceHealth('hub-chat', False, 0, tr('Board chat read error: {v0}', v0=type(e).__name__))
    now = U.now(cfg)
    window = U.window_s(cfg)
    out = []
    for r in rows:
        if not r.get('issue_id'):
            continue
        if r.get('state') != 'running' and now - float(r.get('last_at') or 0) > window:
            continue
        out.append(to_record(r))
    running = sum(1 for r in out if r.state == 'running')
    return out, SourceHealth('hub-chat', True, len(out), tr('{n_out} board chats ({running} answering)', n_out=len(out), running=running))


def session_ids(cfg) -> set:
    ids = set()
    for r in _rows(cfg):
        for k in ('session_id',):
            if r.get(k):
                ids.add(r[k])
    return ids


def merge(records, health, cfg):
    """records without the CLI / Codex copies of chat sessions, plus the hub-chat records; health gets a row when there
    is something to say. Never raises: on any error the records come back unchanged."""
    try:
        ids = session_ids(cfg)
        out = [r for r in records if not (r.source in ('claude-cli', 'codex') and r.native_id in ids)]
        recs, h = discover(cfg)
        out += recs
        if recs or not h.ok:
            health.append(h)
        return out
    except Exception:
        return records
