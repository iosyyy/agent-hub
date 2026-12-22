"""The Timeline (agent_hub.timeline).

  GET /api/v2/events[?kinds=merged,ci_red][&space=<KEY>][&project=<id>][&issue=<id>][&before=<next>][&limit=100]
      -> {events: [TimelineEvent], next}   newest first; `next` is the `before` of the following (older) page, null
      when there is none. Read only.
"""
from __future__ import annotations

from .. import timeline as T
from ..i18n import tr
from . import writes as W


def events_get(m, q):
    def one(name):
        return (q.get(name) or [''])[0].strip()
    try:
        limit = int(one('limit') or T.LIMIT)
    except ValueError:
        raise W.WriteError(400, tr('limit must be a number')) from None
    try:
        return T.page(W.get_store(), W.get_board(), kinds=T.parse_kinds(one('kinds')), space=one('space') or None,
                      project=one('project') or None, issue=one('issue') or None, before=one('before'), limit=limit)
    except ValueError as e:
        raise W.WriteError(400, str(e)) from None


READ = [(r'^/api/v2/events$', events_get)]
