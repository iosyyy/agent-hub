"""Spend routes (agent_hub.spend; docs/api-v3.md § Spend). Loaded by agent_hub.server.plugins.

  GET /api/v2/spend?day=YYYY-MM-DD       that local day by hour and model.
  GET /api/v2/spend?range=today|7d|30d   totals, per day by vendor and model, by model, requirement, tier, what is not counted.
                                         Read only. The transcripts are scanned in the background (incrementally);
                                         `scanning: true` until the first whole pass of this data dir is through,
                                         `updating: true` while the counts are old and a pass is still catching up.
"""
from __future__ import annotations

import re

from .. import spend as SP
from ..i18n import tr
from .writes import WriteError

DAY = re.compile(r'\d{4}-\d\d-\d\d')


def get_spend(m, q):
    from .writes import cfg, get_store
    day = ((q or {}).get('day') or [''])[0]
    if day:
        if not DAY.fullmatch(day):
            raise WriteError(400, tr('day must look like 2026-01-31'))
        return SP.hours_of(cfg(), get_store(), day)
    rng = ((q or {}).get('range') or ['7d'])[0] or '7d'
    if rng not in SP.RANGES:
        raise WriteError(400, tr('range can only be today / 7d / 30d'))
    c, st = cfg(), get_store()
    scan = SP.fresh_scan(c, st)
    out = SP.report(c, st, rng)
    out['scanning'] = not scan['ever']
    if out['scanning']:
        out['not_counted'] = []             # nothing is known to be missing before the first pass is through
    out['updating'] = scan['updating']
    out['scanned_at'] = scan['at'] or None
    return out


READ = [(r'^/api/v2/spend$', get_spend)]
