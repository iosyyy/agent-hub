"""Discovery adapters. Each `discover(cfg) -> (list[SessionRecord], SourceHealth)` parses tolerantly and never raises.

discover_all() runs the enabled ones (config discovery.sources), dedupes CLI against Desktop, drops CLI / Codex
sessions that belong to hub runs (the hub-run adapter shows them), applies the keep / archive overrides and attaches
progress dirs.
"""
from __future__ import annotations

import os

from ..i18n import tr
from ..model import SourceHealth
from . import antigravity, chats, claude_cli, codex, desktop, manual, progress
from . import runs as hub_runs


def _safe(name, fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except Exception as e:   # an adapter bug must not take the board down
        return [], SourceHealth(name, False, 0, tr('{name} read error: {v1}', name=name, v1=type(e).__name__))


def discover_all(cfg):
    src = ((cfg or {}).get('discovery') or {}).get('sources') or {}
    on = lambda k: src.get(k, True)  # noqa: E731
    records, health = [], []
    d_recs = []
    if on('desktop'):
        d_recs, h = _safe('desktop', desktop.discover, cfg)
        records += d_recs
        health.append(h)
    try:
        run_ids = hub_runs.run_session_ids(cfg)
    except Exception:
        run_ids = set()
    if on('claude_cli'):
        ids = {c for r in d_recs for c in r.extra.get('cli_ids', [])}
        c_recs, h = _safe('claude-cli', claude_cli.discover, cfg, desktop_cli_ids=ids, skip_ids=run_ids)
        records += c_recs
        health.append(h)
    if on('codex'):
        x, h = _safe('codex', codex.discover, cfg)
        records += [r for r in x if r.native_id not in run_ids]
        health.append(h)
    if on('antigravity'):
        x, h = _safe('antigravity', antigravity.discover, cfg)
        records += x
        if x or not h.ok or os.path.isdir(antigravity.root(cfg)):   # no row on a Mac without Antigravity
            health.append(h)
    if on('hub_runs'):
        x, h = _safe('hub-run', hub_runs.discover, cfg)
        records += x
        if x or not h.ok:          # no health row until something was dispatched
            health.append(h)
    if on('manual'):
        x, h = _safe('manual', manual.discover, cfg)
        records += x
        health.append(h)
    records = chats.merge(records, health, cfg)      # track K: dashboard chats (source hub-chat); never raises
    try:
        ovr = manual.overrides(cfg)
    except Exception:
        ovr = {}
    for r in records:
        if r.native_id in ovr:
            r.extra['override'] = ovr[r.native_id]
    if on('progress_dirs'):
        try:
            health.append(progress.attach(records, cfg))
        except Exception as e:
            health.append(SourceHealth('progress', False, 0, tr('Progress page read error: {v0}', v0=type(e).__name__)))
    for r in records:     # a hub run names its progress dir and attach() finds it again through the cwd
        r.progress_dirs = list(dict.fromkeys(r.progress_dirs))
    return records, health
