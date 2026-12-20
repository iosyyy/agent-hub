"""Small helpers shared by the discovery adapters. Nothing here raises on bad input."""
from __future__ import annotations

import glob
import json
import os
import re
import threading
import time

HOME = os.path.expanduser('~')


def now(cfg) -> float:
    """Clock used by every adapter; tests pin it with cfg['_now']."""
    return float((cfg or {}).get('_now') or time.time())


def disc(cfg) -> dict:
    return (cfg or {}).get('discovery') or {}


def window_s(cfg) -> float:
    return float(disc(cfg).get('session_window_days', 7)) * 86400


def running_max_s(cfg) -> float:
    return float(disc(cfg).get('running_max_minutes', 45)) * 60


def path(cfg, key, default) -> str:
    """Source roots, overridable in cfg['paths'] (tests, dev copies)."""
    p = ((cfg or {}).get('paths') or {}).get(key) or default
    return os.path.expanduser(p)


def data_dir(cfg) -> str:
    return os.path.expanduser(os.environ.get('AGENT_HUB_DATA') or (cfg or {}).get('data_dir') or '~/.claude/live-hub')


def read_json(f):
    try:
        with open(f, encoding='utf-8') as fh:
            return json.load(fh)
    except Exception:
        return None


_stamp_cache: dict = {}
_stamp_lock = threading.Lock()


def read_json_cached(f, keep=None):
    """read_json for files that are read on every board build (Desktop session records): parsed once per
    (mtime, size) stamp. With `keep`, a dict result is cut down to those top-level keys before it is cached
    (807 Desktop records parse to ~100 MB; the keys the board reads are a few KB). The result is shared —
    callers must not change it."""
    try:
        st = os.stat(f)
    except OSError:
        return None
    key = (st.st_mtime_ns, st.st_size)
    with _stamp_lock:
        hit = _stamp_cache.get(f)
    if hit and hit[0] == key:
        return hit[1]
    data = read_json(f)
    if keep is not None and isinstance(data, dict):
        data = {k: data[k] for k in keep if k in data}
    with _stamp_lock:
        _stamp_cache[f] = (key, data)
    return data


def prune_stamp_cache(root, keep):
    """Forget cached files under root that are no longer there (deleted sessions)."""
    keep = set(keep)
    with _stamp_lock:
        for f in [k for k in _stamp_cache if k.startswith(root) and k not in keep]:
            _stamp_cache.pop(f, None)


def mtime(f) -> float:
    try:
        return os.path.getmtime(f)
    except Exception:
        return 0.0


def tail_lines(f, nbytes=262144) -> list:
    """Last nbytes of a file split into raw lines (bytes). The first line may be partial and is dropped."""
    try:
        with open(f, 'rb') as fh:
            fh.seek(0, 2)
            size = fh.tell()
            start = max(0, size - nbytes)
            fh.seek(start)
            data = fh.read()
    except Exception:
        return []
    lines = data.splitlines()
    if start > 0 and lines:
        lines = lines[1:]
    return lines


def head_lines(f, nbytes=65536, max_lines=60) -> list:
    out = []
    try:
        with open(f, 'rb') as fh:
            read = 0
            for line in fh:
                out.append(line)
                read += len(line)
                if read >= nbytes or len(out) >= max_lines:
                    break
    except Exception:
        pass
    return out


def loads(line):
    try:
        j = json.loads(line)
        return j if isinstance(j, dict) else None
    except Exception:
        return None


def model_name(m: str) -> str:
    x = re.match(r'claude-([a-z]+)-(\d+)-(\d+)', m or '')
    return f"{x.group(1).capitalize()} {x.group(2)}.{x.group(3)}" if x else (m or '')


def context_window_for(model: str, used: int, cfg=None) -> int:
    """Claude windows are not in the transcript (unverified per model). Config may name them; else 200k, or 1M once
    a request already went past 200k."""
    table = ((cfg or {}).get('discovery') or {}).get('context_windows') or {}
    for k, v in table.items():
        if k and k in (model or ''):
            return int(v)
    return 1_000_000 if used > 200_000 else 200_000


_index_cache = {}


def transcript_index(cfg) -> dict:
    """{session uuid: transcript path} for ~/.claude/projects/*/*.jsonl (top-level transcripts only)."""
    root = path(cfg, 'claude_projects', '~/.claude/projects')
    key = (root, int(now(cfg) // 15))
    hit = _index_cache.get(root)
    if hit and hit[0] == key:
        return hit[1]
    idx = {}
    for f in glob.glob(os.path.join(root, '*', '*.jsonl')):
        idx[os.path.basename(f)[:-6]] = f
    _index_cache[root] = (key, idx)
    return idx


def transcript_tail_info(f, cfg) -> dict:
    """Reads only metadata from the end of a Claude transcript: whether a turn is open, the last request's usage and
    model, the branch. Never message text."""
    out = {'open': None, 'used': 0, 'model': '', 'branch': '', 'mtime': mtime(f)}
    if not f:
        return out
    lines = tail_lines(f)
    found_state = found_usage = False
    for line in reversed(lines):
        if not (b'"assistant"' in line or b'"user"' in line):
            continue
        j = loads(line)
        if not j or j.get('type') not in ('assistant', 'user'):
            continue
        m = j.get('message') if isinstance(j.get('message'), dict) else {}
        if not out['branch'] and j.get('gitBranch'):
            out['branch'] = j.get('gitBranch')
        if not found_state:
            out['open'] = not (j['type'] == 'assistant' and m.get('stop_reason') == 'end_turn')
            found_state = True
        if not found_usage and j['type'] == 'assistant' and m.get('model') != '<synthetic>':
            u = m.get('usage') if isinstance(m.get('usage'), dict) else None
            if u:
                out['used'] = int(u.get('input_tokens') or 0) + int(u.get('cache_read_input_tokens') or 0) \
                    + int(u.get('cache_creation_input_tokens') or 0)
                out['model'] = m.get('model') or ''
                found_usage = True
        if found_state and found_usage:
            break
    if out['open'] and now(cfg) - out['mtime'] > running_max_s(cfg):
        out['open'] = False
    return out
