"""PR state from `gh`, cached and read in the background (same behaviour as the old hub's PR cache).

pr_info(url) never blocks: it returns the cached value (or None) and starts a background read when the entry is
older than pr_ttl_seconds. MERGED / CLOSED PRs are not re-read. At most four `gh` calls run at once.
"""
from __future__ import annotations

import json
import subprocess
import threading
import time

from . import config

FIELDS = 'number,title,state,isDraft,reviewDecision,mergeStateStatus,statusCheckRollup,headRefName,updatedAt'

_cache = {}          # url -> (read_at, info | None)
_lock = threading.Lock()
_busy = set()
_gate = threading.Semaphore(4)


def _result(c):
    return (c.get('conclusion') or c.get('state') or c.get('status') or '').upper()


def ci_counts(checks):
    return {'pass': sum(_result(c) in ('SUCCESS', 'NEUTRAL') for c in checks),
            'fail': sum(_result(c) in ('FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED') for c in checks),
            'pending': sum(_result(c) in ('PENDING', 'QUEUED', 'IN_PROGRESS', 'EXPECTED', 'WAITING', '') for c in checks),
            'skipped': sum(_result(c) == 'SKIPPED' for c in checks)}


def _read(url):
    with _gate:
        try:
            r = subprocess.run(['/bin/sh', '-lc', f'gh pr view "$0" --json {FIELDS}', url],
                               capture_output=True, text=True, timeout=25)
            j = json.loads(r.stdout) if r.returncode == 0 else None
        except Exception:
            j = None
        if j:
            checks = j.pop('statusCheckRollup', None) or []
            j['ci'] = ci_counts(checks)
            j['url'] = url
        with _lock:
            _cache[url] = (time.time(), j or (_cache.get(url, (0, None))[1]))
            _busy.discard(url)


def pr_info(url):
    with _lock:
        hit = _cache.get(url)
        final = hit and hit[1] and hit[1].get('state') in ('MERGED', 'CLOSED')
        if not final and (not hit or time.time() - hit[0] > config.get().pr_ttl_s) and url not in _busy:
            _busy.add(url)
            threading.Thread(target=_read, args=(url,), daemon=True).start()
        return hit[1] if hit else None


def cached(url):
    """The cached value without starting a read."""
    return (_cache.get(url) or (0, None))[1]
