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


EXCERPT_CHARS = 60
# What the CLIs put in a user turn that the user did not type (agent_hub.chat.SKIP_USER, plus the IDE's context blocks).
NOT_A_PROMPT = ('<command-', '<local-command', '<environment_context>', '<user_instructions>', '<permissions',
                '# AGENTS.md', '<system-reminder>', '<ide_')
MD_LEAD = re.compile(r'^(?:#{1,6}|[>*-])\s+')          # a prompt that opens with a Markdown heading, quote or bullet
COMMAND_ARGS = re.compile(r'<command-args>(.*?)</command-args>', re.S)
IDE_REQUEST = '## My request for Codex:'
_prompt_cache: dict = {}
_prompt_lock = threading.Lock()


def excerpt(text, n=EXCERPT_CHARS) -> str:
    """One line of at most n characters (an ellipsis when cut): what a conversation without a name is called."""
    s = MD_LEAD.sub('', ' '.join((text or '').split()))
    return s if len(s) <= n else s[:n - 1].rstrip() + '…'


def _typed(text) -> str:
    """The part of a user turn the user typed: '' for the CLI's own wrappers, a slash command's arguments."""
    s = (text or '').strip()
    if not s:
        return ''
    if s.startswith('<command-'):
        m = COMMAND_ARGS.search(s)
        return m.group(1).strip() if m else ''
    if s.startswith(NOT_A_PROMPT):
        return ''
    if IDE_REQUEST in s:
        s = s.split(IDE_REQUEST, 1)[1].strip()
    return s


def _claude_prompt(j) -> str:
    if j.get('type') != 'user' or j.get('isMeta') or j.get('isSidechain') or j.get('isCompactSummary'):
        return ''
    c = (j.get('message') or {}).get('content') if isinstance(j.get('message'), dict) else None
    if isinstance(c, str):
        return _typed(c)
    for b in c if isinstance(c, list) else []:
        if isinstance(b, dict) and b.get('type') == 'text':
            t = _typed(b.get('text'))
            if t:
                return t
    return ''


def _codex_prompt(j) -> str:
    p = j.get('payload') if isinstance(j.get('payload'), dict) else {}
    if j.get('type') != 'response_item' or p.get('type') != 'message' or p.get('role') != 'user':
        return ''
    for b in p.get('content') if isinstance(p.get('content'), list) else []:
        if isinstance(b, dict) and b.get('type') in ('input_text', 'text'):
            t = _typed(b.get('text'))
            if t:
                return t
    return ''


def first_prompt(f, kind='claude') -> str:
    """The first thing the user asked in a Claude transcript or a Codex rollout (kind 'codex'), as an excerpt of at
    most EXCERPT_CHARS characters; '' when there is none. It names a conversation that has no title of its own, and
    is the only message text the discovery adapters read: the start of the file, lines that say "user" only. A
    prompt that was found never changes, so it is kept for good; a miss is kept until the file changes."""
    if not f:
        return ''
    try:
        st = os.stat(f)
    except OSError:
        return ''
    stamp = (st.st_mtime_ns, st.st_size)
    with _prompt_lock:
        hit = _prompt_cache.get(f)
    if hit and (hit[1] or hit[0] == stamp):
        return hit[1]
    read = _codex_prompt if kind == 'codex' else _claude_prompt
    out = ''
    for line in head_lines(f, nbytes=1048576, max_lines=400):
        if b'"user"' not in line:
            continue
        j = loads(line)
        out = excerpt(read(j)) if j else ''
        if out:
            break
    with _prompt_lock:
        _prompt_cache[f] = (stamp, out)
    return out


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
