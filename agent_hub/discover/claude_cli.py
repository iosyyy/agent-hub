"""Claude Code CLI sessions that Desktop does not own.

Two inputs:
  - `claude agents --json` (fields cwd, kind, name, pid, sessionId, startedAt, status idle|busy). It can list Desktop's
    own sessions too; those are dropped by session id against every CLI id a Desktop record names.
  - transcripts ~/.claude/projects/*/<uuid>.jsonl whose lines say entrypoint == "cli", not referenced by any Desktop
    record and written within the window.
Read: entrypoint, cwd, gitBranch, custom-title / agent-name, pr-link, and the tail's usage. Never message text,
except a short excerpt of the first user prompt as the title of a session that has no name (_util.first_prompt).
CLI has no explicit waiting signal, so every record is state_guessed.
Sessions that belong to a hub run (agent_hub.runs session ids) are skipped: the hub-run adapter shows those.
"""
from __future__ import annotations

import json
import os
import subprocess
import time

from ..i18n import tr
from ..model import PrRef, SessionRecord, SourceHealth
from . import _util as U


def list_agents(cfg):
    """Returns (agents, error). Tests inject cfg['_claude_agents'] (a list) or cfg['_claude_agents_error']."""
    if cfg and '_claude_agents' in cfg:
        return list(cfg['_claude_agents'] or []), cfg.get('_claude_agents_error')
    cmd = ((cfg or {}).get('paths') or {}).get('claude_cmd') or 'claude'
    hit = _agents_cache.get(cmd)
    if hit and time.time() - hit[0] < AGENTS_TTL_S:
        return list(hit[1]), hit[2]
    out = _list_agents(cmd)
    _agents_cache[cmd] = (time.time(), out[0], out[1])
    return list(out[0]), out[1]


AGENTS_TTL_S = 30.0        # `claude agents --json` is a subprocess (~150 ms); the board rebuilds every few seconds
_agents_cache: dict = {}


def _list_agents(cmd):
    try:
        r = subprocess.run(['/bin/sh', '-lc', f'{cmd} agents --json'], capture_output=True, text=True, timeout=5)
    except subprocess.TimeoutExpired:
        return [], tr('claude agents did not answer within 5 seconds')
    except Exception:
        return [], tr('claude command not available')
    if r.returncode != 0:
        return [], tr('claude agents failed')
    try:
        j = json.loads(r.stdout or '[]')
    except Exception:
        return [], tr('claude agents output is not JSON')
    if isinstance(j, dict):
        j = j.get('agents') or []
    return [a for a in j if isinstance(a, dict)], None


def transcript_meta(f, cfg) -> dict:
    meta = {'entrypoint': '', 'cwd': '', 'branch': '', 'title': '', 'agent_name': '', 'prs': {}}
    for line in U.head_lines(f) + U.tail_lines(f, 131072):
        if not any(k in line for k in (b'entrypoint', b'custom-title', b'agent-name', b'pr-link')):
            continue
        j = U.loads(line)
        if not j:
            continue
        t = j.get('type')
        if j.get('entrypoint') and not meta['entrypoint']:
            meta['entrypoint'] = j['entrypoint']
        if j.get('cwd') and not meta['cwd']:
            meta['cwd'] = j['cwd']
        if j.get('gitBranch'):
            meta['branch'] = j['gitBranch']
        if t == 'custom-title' and isinstance(j.get('customTitle'), str):
            meta['title'] = j['customTitle']           # the latest one wins
        elif t == 'agent-name' and isinstance(j.get('agentName'), str):
            meta['agent_name'] = j['agentName']
        elif t == 'pr-link' and j.get('prUrl'):
            try:
                num = int(j.get('prNumber') or 0)
            except Exception:
                num = 0
            meta['prs'][j['prUrl']] = PrRef(url=j['prUrl'], repo=j.get('prRepository') or '', number=num)
    return meta


def _record(sid, f, cfg, agent=None, meta=None) -> SessionRecord:
    meta = meta or (transcript_meta(f, cfg) if f else None) or {'cwd': '', 'branch': '', 'title': '', 'agent_name': '', 'prs': {}}
    tail = U.transcript_tail_info(f, cfg) if f else {'open': None, 'used': 0, 'model': '', 'branch': '', 'mtime': 0}
    cwd = (agent or {}).get('cwd') or meta.get('cwd') or ''
    own = meta.get('title') or (agent or {}).get('name') or meta.get('agent_name') or U.first_prompt(f)
    title = own or os.path.basename(cwd) or sid[:8]
    if agent is not None:
        running = (agent.get('status') == 'busy')
        started = (agent.get('startedAt') or 0) / 1000 if isinstance(agent.get('startedAt'), (int, float)) else 0
        last = max(tail.get('mtime') or 0, started)
    else:
        running = bool(tail.get('open'))
        last = tail.get('mtime') or 0
    used = int(tail.get('used') or 0)
    return SessionRecord(
        source='claude-cli', native_id=sid, title=title, model=U.model_name(tail.get('model') or ''), cwd=cwd,
        branch=meta.get('branch') or tail.get('branch') or '', state='running' if running else 'idle',
        state_guessed=True, last_at=last, root_native_id=sid,
        pid=(agent or {}).get('pid') if isinstance((agent or {}).get('pid'), int) else None,
        context_used=used, context_window=U.context_window_for(tail.get('model') or '', used, cfg) if used else 0,
        prs=list(meta['prs'].values()),
        extra={'agent_status': (agent or {}).get('status') or '', 'kind': (agent or {}).get('kind') or '',
               'listed': agent is not None, 'title_placeholder': not own})


def discover(cfg, desktop_cli_ids=None, skip_ids=None):
    """desktop_cli_ids: every CLI session id a Desktop record names. Computed here when not given.
    skip_ids: session ids of hub runs (read from hub.db when not given)."""
    if skip_ids is None:
        from .runs import run_session_ids
        skip_ids = run_session_ids(cfg)
    skip_ids = set(skip_ids)
    if desktop_cli_ids is None:
        from . import desktop
        recs, _ = desktop.discover(cfg)
        desktop_cli_ids = {c for r in recs for c in r.extra.get('cli_ids', [])}
    desktop_cli_ids = set(desktop_cli_ids)
    now = U.now(cfg)
    idx = U.transcript_index(cfg)
    agents, err = list_agents(cfg)
    out, seen, dup = [], set(), 0
    for a in agents:
        sid = a.get('sessionId')
        if not isinstance(sid, str) or not sid:
            continue
        if sid in desktop_cli_ids:
            dup += 1
            continue
        if sid in skip_ids:
            continue
        seen.add(sid)
        try:
            out.append(_record(sid, idx.get(sid), cfg, a))
        except Exception:
            pass
    listed = len(out)
    bad = 0
    claimed = _claimed_sessions(cfg)
    for sid, f in idx.items():
        if sid in seen or sid in desktop_cli_ids or sid in skip_ids:
            continue
        if now - U.mtime(f) > U.window_s(cfg):
            continue
        try:
            meta = transcript_meta(f, cfg)
        except Exception:
            bad += 1
            continue
        if meta.get('entrypoint') != 'cli' and sid not in claimed:
            continue    # headless runs (sdk-cli, or started from a Desktop chat) show only once the agent filed itself
        try:
            out.append(_record(sid, f, cfg, meta=meta))
        except Exception:
            bad += 1
    note = tr('CLI: {n_out} sessions (claude agents listed {v1}, {dup} belong to Desktop)', n_out=len(out), v1=listed + dup, dup=dup)
    if err:
        note = tr('CLI: {n_out} sessions ({err}; transcripts only)', n_out=len(out), err=err)
    if bad:
        note += tr(', {bad} transcripts unreadable', bad=bad)
    return out, SourceHealth('claude-cli', err is None, len(out), note)


def _claimed_sessions(cfg):
    """Sessions that filed themselves (agent_claim in the hub's DB), read-only; empty when there is no DB yet."""
    import sqlite3
    path = os.path.join(U.data_dir(cfg), 'hub.db')
    if not os.path.isfile(path):
        return set()
    try:
        db = sqlite3.connect(f'file:{path}?mode=ro', uri=True, timeout=2)
        try:
            return {r[0] for r in db.execute('SELECT session FROM agent_claim')}
        finally:
            db.close()
    except sqlite3.Error:
        return set()
