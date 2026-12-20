"""Chat routes (docs/api-v3.md § K), served through agent_hub.server.plugins.

  POST /api/v2/chats                         {executor, profile?, dir | wid | repo, resume_session?, fork?,
                                              permission_mode?, issue_id?, budget_usd?, model?} -> {ok, chat}
  GET  /api/v2/chats[?issue_id=]             {chats: [chat]}
  GET  /api/v2/chats/<id>                    {chat, messages}   (messages read back from the CLI's own session file)
  POST /api/v2/chats/<id>/messages           {text, images?: [path]} -> {ok, chat}
  POST /api/v2/chats/<id>/interrupt          -> {ok, chat}
  POST /api/v2/chats/<id>/close              -> {ok, chat}
  GET  /api/v2/chats/<id>/stream             SSE: state, delta, tool, tool_result, result, error; `: keep-alive`
                                              comments every chat.keepalive_s (15 s); Last-Event-ID resumes after a
                                              known event
"""
from __future__ import annotations

import json

from .. import chat as C
from .. import events
from .writes import WriteError


def _call(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except C.ChatError as e:
        raise WriteError(e.status, e.msg)


def _list(m, q):
    iid = (q.get('issue_id') or [None])[0]
    return {'chats': _call(C.manager().list, issue_id=iid or None)}


def _get(m, q):
    return _call(C.manager().get, m.group(1))


CREATE_KEYS = ('executor', 'profile', 'dir', 'wid', 'repo', 'resume_session', 'fork', 'permission_mode', 'issue_id',
               'budget_usd', 'model')


def _create(m, body):
    return {'chat': _call(C.manager().create, **{k: body.get(k) for k in CREATE_KEYS})}


def _message(m, body):
    return {'chat': _call(C.manager().message, m.group(1), body.get('text'), images=body.get('images'))}


def _interrupt(m, body):
    return {'chat': _call(C.manager().interrupt, m.group(1))}


def _close(m, body):
    return {'chat': _call(C.manager().close, m.group(1))}


def _frame(ev):
    data = json.dumps(ev['data'], ensure_ascii=False)
    head = f"id: {ev['id']}\n" if ev.get('id') is not None else ''
    return f"{head}event: {ev['event']}\ndata: {data}\n\n".encode()


def _stream(h, m, q):
    cid = m.group(1)
    raw = h.headers.get('Last-Event-ID') or (q.get('last_id') or [None])[0]
    try:
        last = int(raw) if raw not in (None, '') else None
    except ValueError:
        last = None
    # ?replay=0: the client already read this chat's history (a finished turn is in it), so only live events;
    # a reconnect that carries Last-Event-ID still gets what it missed
    replay = not (last is None and (q.get('replay') or [''])[0] == '0')
    try:
        sub = C.manager().subscribe(cid, last_id=last, replay=replay)
    except C.ChatError as e:
        return h.send_json({'ok': False, 'error': e.msg}, e.status)
    try:
        keep = C.chat_cfg(C.load_cfg())['keepalive_s']
        h.close_connection = True
        h.send_response(200)
        h.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        h.send_header('X-Accel-Buffering', 'no')
        h.end_headers()
        if getattr(h, '_head', False):
            return
        h.wfile.write(b'retry: 3000\n\n')
        while True:
            ev = sub.get(timeout=keep)
            if ev is C.END:
                break
            events.touch()                        # an open chat pane is a viewer: the hub must not idle-exit
            h.wfile.write(b': keep-alive\n\n' if ev is None else _frame(ev))
            h.wfile.flush()
    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, ValueError, OSError):
        pass                                      # the browser went away: just stop
    finally:
        sub.close()


READ = [
    (r'^/api/v2/chats$', _list),
    (r'^/api/v2/chats/([^/]+)$', _get),
]
WRITE = [
    ('POST', r'^/api/v2/chats$', _create),
    ('POST', r'^/api/v2/chats/([^/]+)/messages$', _message),
    ('POST', r'^/api/v2/chats/([^/]+)/interrupt$', _interrupt),
    ('POST', r'^/api/v2/chats/([^/]+)/close$', _close),
]
STREAM = [
    (r'^/api/v2/chats/([^/]+)/stream$', _stream),
]
