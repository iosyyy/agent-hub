"""The Today page (agent_hub.today).

  GET  /api/v2/today[?since=<epoch seconds>][&space=<KEY>]
       -> {now, seen_at, since, counts: {needs, running, done, stuck, spend_usd}, needs: [...], done: [...],
           running: [...], spend: {total_usd, by: [{vendor, label, usd}], hours, estimated,
           scanning}}
       `since` defaults to the stored seen_at (never marked: the last 24 hours); only `done` depends on it.
  POST /api/v2/today/seen  -> {ok, seen_at}   "Mark all as seen": seen_at = now, every notification read.
       Opening the page never moves seen_at.
"""
from __future__ import annotations

import math

from .. import spend as S
from .. import today as T
from ..i18n import tr
from . import writes as W


def today_get(m, q):
    since = None
    raw = (q.get('since') or [''])[0].strip()
    if raw:
        try:
            since = float(raw)
        except ValueError:
            since = math.nan
        if not math.isfinite(since) or since < 0:
            raise W.WriteError(400, tr('since must be a time in seconds'))
    c = W.cfg()
    S.ensure_scan(c, W.get_store(c))          # keeps today's spend fresh; at most one background pass a minute
    return T.build(W.get_board(), W.get_store(c), c, since=since, space=(q.get('space') or [''])[0].strip() or None)


def today_seen(m, body):
    return {'seen_at': T.mark_seen(W.get_store())}


READ = [(r'^/api/v2/today$', today_get)]
WRITE = [('POST', r'^/api/v2/today/seen$', today_seen)]
