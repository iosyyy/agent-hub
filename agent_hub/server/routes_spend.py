"""Spend routes (agent_hub.spend; docs/api-v3.md § Spend). Loaded by agent_hub.server.plugins.

  GET /api/v2/spend?range=today|7d|30d   totals, per day by vendor, by requirement, by tier, what is not counted.
                                         Read only. The transcripts are scanned in the background (incrementally);
                                         `scanning: true` until the first whole pass of this data dir is through.
"""
from __future__ import annotations

from .. import spend as SP
from ..i18n import tr
from .writes import WriteError


def get_spend(m, q):
    from .writes import cfg, get_store
    rng = ((q or {}).get('range') or ['7d'])[0] or '7d'
    if rng not in SP.RANGES:
        raise WriteError(400, tr('range can only be today / 7d / 30d'))
    c, st = cfg(), get_store()
    scan = SP.ensure_scan(c, st)
    out = SP.report(c, st, rng)
    out['scanning'] = not scan['ever']
    if out['scanning']:
        out['not_counted'] = []             # nothing is known to be missing before the first pass is through
    out['scanned_at'] = scan['at'] or None
    return out


READ = [(r'^/api/v2/spend$', get_spend)]
