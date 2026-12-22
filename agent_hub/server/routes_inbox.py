"""Unsorted and requirement naming routes that are not in app.py (loaded by agent_hub.server.plugins).

Writes (POST, reply {ok: true, ...}):
  POST /api/v2/projects/<id>/suggest-name   {}   -> {name, cost}
      "Rename with AI": one capped `claude -p` call (agent_hub.inbox_ai.suggest_name) proposes a short name from
      the requirement's task titles and summaries. Nothing is saved: the web shows the proposal and the user
      accepts it (PATCH /api/v2/projects/<id> {title}), edits it or drops it. 404 unknown requirement, 409 no tasks
      or another request in flight, 503 no claude, 502 / 504 no usable answer.
"""
from __future__ import annotations

from .. import board as B
from . import writes as W


def suggest_name(pid, body):
    from .. import inbox_ai
    c = W.cfg()
    d = B.dispatch_module()
    binary = d.runner_bin(c, 'claude-print') if d else None
    try:
        return inbox_ai.suggest_name(W.get_board(), pid, c, binary, store=W.get_store(c))
    except inbox_ai.NameFailed as e:
        raise W.WriteError(e.status, str(e)) from None


WRITE = [
    ('POST', r'^/api/v2/projects/([^/]+)/suggest-name$', lambda m, b: suggest_name(m.group(1), b)),
]
