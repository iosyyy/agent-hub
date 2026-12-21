"""Hand-registered cards (registry.json entries with manual=True, i.e. `hub.py register` without --dir) and the
keep / archive overrides (overrides.json {session_id: 'keep' | 'archive'}, plus keep / archived on registry items).

Read-only: the legacy hub (and later track A's CLI) writes these files; discovery never does.
"""
from __future__ import annotations

import os
import time

from ..model import SessionRecord, SourceHealth
from . import _util as U
from ..i18n import tr


def _ts(s) -> float:
    try:
        return time.mktime(time.strptime((s or '')[:19], '%Y-%m-%dT%H:%M:%S'))
    except Exception:
        return 0.0


def registry(cfg) -> list:
    r = U.read_json(os.path.join(U.data_dir(cfg), 'registry.json'))
    return [i for i in r if isinstance(i, dict) and i.get('id')] if isinstance(r, list) else []


def overrides(cfg) -> dict:
    """{native session id: 'keep' | 'archive'} from overrides.json."""
    o = U.read_json(os.path.join(U.data_dir(cfg), 'overrides.json'))
    return {k: v for k, v in o.items() if v in ('keep', 'archive')} if isinstance(o, dict) else {}


def discover(cfg):
    items = registry(cfg)
    now = U.now(cfg)
    out = []
    for it in items:
        if not it.get('manual') or it.get('dir'):
            continue
        owner = it.get('owner') if isinstance(it.get('owner'), dict) else {}
        last = _ts(it.get('touched') or it.get('added'))
        if now - last > U.window_s(cfg) and not it.get('keep'):
            continue
        fresh = now - last <= U.running_max_s(cfg)
        out.append(SessionRecord(
            source='manual', native_id=it['id'], title=it.get('title') or it['id'], model=owner.get('model') or '',
            state='running' if fresh and not it.get('archived') else 'idle', state_guessed=True,
            report=it.get('note') or '', last_at=last, root_native_id=it['id'],
            extra={'session': owner.get('session') or it.get('session') or '', 'owner_session_id': owner.get('session_id') or '',
                   'override': 'keep' if it.get('keep') else ('archive' if it.get('archived') else '')}))
    n_dirs = sum(1 for i in items if i.get('dir'))
    note = tr('{n_out} registered by hand', n_out=len(out)) + (tr(', {n_dirs} progress dirs', n_dirs=n_dirs) if n_dirs else '')
    return out, SourceHealth('manual', True, len(out), note)
