"""Executor health: a tier whose CLI just failed for an account reason (spend cap, usage limit, quota, credit) is
marked on the board, so "Send to a free tier" skips it and people see why before they pick it.

Stored in config_kv `executor.health` as {executor: {reason, at}}. A later success of that executor clears it; an
entry older than TTL_S is ignored (the cap may have been raised)."""
from __future__ import annotations

import re
import time

from . import locale_zh_matchers as ZHM

KEY = 'executor.health'
TTL_S = 6 * 3600
ACCOUNT = re.compile(r'spend cap|usage limit|quota|insufficient[_ ]credit|credit balance|out of credits|'
                     r'rate[ _-]?limit|' + ZHM.QUOTA_WORDS_RX, re.I)


def note_failure(store, executor, text):
    """Record an account-type failure of executor (other failures are about the task, not the tier)."""
    if not executor or not text or not ACCOUNT.search(str(text)):
        return False
    cur = dict(store.kv_get(KEY, {}) or {})
    cur[executor] = {'reason': str(text)[:200], 'at': time.time()}
    store.kv_set(KEY, cur)
    return True


def note_ok(store, executor):
    cur = dict(store.kv_get(KEY, {}) or {})
    if executor in cur:
        cur.pop(executor)
        store.kv_set(KEY, cur)


def blocked(store, now=None):
    """{executor: {reason, at}} for entries younger than TTL_S."""
    now = now or time.time()
    out = {}
    for ex, v in (store.kv_get(KEY, {}) or {}).items():
        if isinstance(v, dict) and now - float(v.get('at') or 0) < TTL_S:
            out[ex] = {'reason': str(v.get('reason') or ''), 'at': float(v.get('at') or 0)}
    return out
