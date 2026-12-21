"""Live conversation of a dispatched run or a session started elsewhere (docs/api-v3.md § K, "Live conversations").

  GET /api/v2/workspaces/<wid>/conversation          {conversation: {wid, source, kind, available, send, live, state,
                                                      title, issue_id, session_id, executor, model, run?}}
  GET /api/v2/workspaces/<wid>/conversation/stream   SSE: state (no id), user, note, delta, tool, tool_result, result,
                                                      error; ids are file positions, Last-Event-ID / ?last_id= resume;
                                                      `: keep-alive` every chat.keepalive_s

Sending goes through the existing routes: a run's composer uses POST /api/v2/runs/<id>/message (queued while the run
works) and …/new-session; a session's composer creates a hub chat (POST /api/v2/chats with resume_session and
fork true, or fork false to continue a CLI / Codex session in place).
"""
from __future__ import annotations

import time

from .. import chat as C
from .. import conversation as V
from .. import dispatch as D
from .. import events
from .. import runs as R
from ..i18n import tr
from . import writes as W
from .routes_chat import _frame

POLL_S = 0.4
SESSION_STATE_S = 5.0


def _resolve(wid):
    """(workspace, issue, run) for a workspace id; a run not on the board yet (just queued) is built from its row."""
    cfg = W.cfg()
    rid = V.run_id_of(wid)
    run = R.get(D._store(cfg), rid) if rid else None
    w, issue = V.find_workspace(W.get_board(), wid)
    if w is None and run:
        w = {'id': wid, 'source': 'hub-run', 'native_id': run.get('session_id') or '', 'title': run.get('title') or '',
             'model': run.get('model') or '', 'live': run.get('state') in R.ACTIVE, 'state': 'running'}
        issue = {'id': run.get('issue_id')}
    if w is None:
        raise W.WriteError(404, tr('No such workspace: {wid}', wid=wid))
    if w.get('source') == 'hub-run' and not run:
        raise W.WriteError(404, tr('No run record found for this workspace'))
    return cfg, w, issue, run


def _describe(cfg, w, issue, run):
    try:
        return V.describe(cfg, w, issue, run)
    except V.NotFound as e:
        raise W.WriteError(404, str(e))


def get_conversation(m, q):
    cfg, w, issue, run = _resolve(m.group(1))
    return {'conversation': _describe(cfg, w, issue, run)}


def _state(w, run, tail):
    """The state event: cheap (no discovery), sent whenever it changes."""
    out = {'state': V.run_state(run) if run else ('running' if w.get('state') == 'running' else 'idle'),
           'live': bool(w.get('live')) if not run else run.get('state') in R.ACTIVE,
           'run': V.run_status(run) if run else None, 'available': tail is not None,
           'turn_at': tail.conv.turn_at if tail else None}
    if run:
        out['cost_usd'] = out['run']['cost_usd']
    return out


def stream(h, m, q):
    wid = m.group(1)
    raw = h.headers.get('Last-Event-ID') or (q.get('last_id') or [None])[0]
    try:
        last = int(raw) if raw not in (None, '') else None
    except ValueError:
        last = None
    try:
        cfg, w, issue, run = _resolve(wid)
        path, kind = V.source_of(cfg, w, run)
    except W.WriteError as e:
        return h.send_json({'ok': False, 'error': e.msg}, e.status)
    except V.NotFound as e:
        return h.send_json({'ok': False, 'error': str(e)}, 404)
    keep = C.chat_cfg(cfg)['keepalive_s']
    tail = V.Tail(path, kind, last) if path else None
    try:
        h.close_connection = True
        h.send_response(200)
        h.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        h.send_header('Cache-Control', 'no-cache')
        h.send_header('X-Accel-Buffering', 'no')
        h.end_headers()
        if getattr(h, '_head', False):
            return
        h.wfile.write(b'retry: 3000\n\n')
        sent = None
        quiet = time.time()
        checked = 0.0
        while True:
            if tail is None and run:                          # a queued run has no stream yet
                run = R.get(D._store(cfg), run['id']) or run
                path, kind = V.source_of(cfg, w, run)
                if path:
                    tail = V.Tail(path, kind, last)
            evs = tail.read() if tail else []
            now = time.time()
            if run:
                run = R.get(D._store(cfg), run['id']) or run
            elif now - checked > SESSION_STATE_S:            # a session's state changes on the board's rebuild
                checked = now
                w = V.find_workspace(W.get_board(), wid)[0] or w
            st = _state(w, run, tail)
            chunks = []
            if st != sent:
                chunks.append(_frame({'event': 'state', 'data': st}))
                sent = st
            chunks += [_frame(e) for e in evs]
            if chunks:
                h.wfile.write(b''.join(chunks))
                h.wfile.flush()
                quiet = now
                events.touch()                               # an open pane is a viewer: the hub must not idle-exit
            elif now - quiet >= keep:
                h.wfile.write(b': keep-alive\n\n')
                h.wfile.flush()
                quiet = now
            time.sleep(POLL_S)
    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, ValueError, OSError):
        pass                                                 # the browser went away


READ = [
    (r'^/api/v2/workspaces/([^/]+)/conversation$', get_conversation),
]
STREAM = [
    (r'^/api/v2/workspaces/([^/]+)/conversation/stream$', stream),
]
