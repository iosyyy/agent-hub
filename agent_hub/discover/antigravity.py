"""Google Antigravity (the Gemini agent app): one workspace per conversation in
~/.gemini/antigravity/conversation_summaries.db (table conversation_summaries), opened read-only.

Whitelist only:
  conversation_summaries: conversation_id, title, last_modified_time, workspace_uris (JSON list of file:// URIs, the
    first is the cwd), status, agent_name, parent_conversation_id, not_fully_idle, killed, step_count
  conversation_parents: conversation_id -> parent_id (sub-agents)
  annotations/<id>.pbtxt: title:"…" (the name shown in the app, when the user renamed it)
  brain/<id>/.system_generated/logs/transcript_full.jsonl (else transcript.jsonl): from the tail, the last
    PLANNER_RESPONSE's model and input_tokens + cache_read_tokens. Never message text.
Never read: preview, raw_summary, the FTS tables, conversations/<id>.db.

State (seen on Antigravity 2026-12: CASCADE_RUN_STATUS_IDLE and CASCADE_RUN_STATUS_RUNNING; the others are guesses
from the enum's naming and stay tolerant):
  killed                         -> done
  status *RUNNING*, or not_fully_idle (a sub-agent still works), changed within running_max_minutes -> running
  status *WAIT* / *BLOCK* / *PENDING* / *APPROVAL* / *INPUT* -> waiting
  status *ERROR* / *FAIL*        -> failed
  anything else (IDLE, a stale RUNNING) -> idle
A locked, missing or reshaped database gives an empty list and a health note, never an exception.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import sqlite3
import urllib.parse

from ..i18n import tr
from ..model import SessionRecord, SourceHealth
from . import _util as U

DEFAULT_ROOT = '~/.gemini/antigravity'
DB = 'conversation_summaries.db'
COLS = ('conversation_id', 'title', 'last_modified_time', 'workspace_uris', 'status', 'agent_name',
        'parent_conversation_id', 'not_fully_idle', 'killed', 'step_count')
TITLE_RX = re.compile(r'(?:^|\s)title:\s*"((?:[^"\\]|\\.)*)"')
TAIL_BYTES = 262144

_tail_cache = {}   # path -> ((mtime, size), info)


def root(cfg):
    return U.path(cfg, 'antigravity', DEFAULT_ROOT)


def worktrees_dir(cfg=None):
    return os.path.join(root(cfg), 'worktrees')


def _ts(v) -> float:
    """'2026-12-21 08:29:58.623756+00:00' (or ISO with T / Z, or epoch seconds / ms) -> epoch seconds; 0 when odd."""
    if v is None:
        return 0.0
    if isinstance(v, (int, float)):
        x = float(v)
        return x / 1000 if x > 1e12 else x
    s = str(v).strip()
    if not s:
        return 0.0
    try:
        return float(s) / (1000 if float(s) > 1e12 else 1)
    except ValueError:
        pass
    s = s.replace('Z', '+00:00')
    m = re.match(r'^(.*?\.\d{6})\d*(.*)$', s)        # fromisoformat takes at most microseconds
    if m:
        s = m.group(1) + m.group(2)
    try:
        d = dt.datetime.fromisoformat(s)
    except ValueError:
        return 0.0
    if d.tzinfo is None:
        d = d.replace(tzinfo=dt.timezone.utc)
    return d.timestamp()


def _paths(raw) -> list:
    """workspace_uris JSON -> local paths (file:// URIs decoded; other schemes skipped)."""
    try:
        v = json.loads(raw) if isinstance(raw, str) and raw.strip() else (raw or [])
    except ValueError:
        return []
    out = []
    for u in v if isinstance(v, list) else []:
        if not isinstance(u, str):
            continue
        if u.startswith('file://'):
            p = urllib.parse.unquote(urllib.parse.urlparse(u).path)
        elif u.startswith('/'):
            p = u
        else:
            continue
        if p and p not in out:
            out.append(p.rstrip('/') or '/')
    return out


def repo_of_worktree(p, cfg=None):
    """~/.gemini/antigravity/worktrees/<repo>/<task>[/…] -> (<repo>, <worktree dir>); ('', '') elsewhere."""
    base = worktrees_dir(cfg).rstrip('/') + '/'
    if not p.startswith(base):
        return '', ''
    parts = p[len(base):].split('/')
    if len(parts) < 2 or not parts[0] or not parts[1]:
        return (parts[0] if parts and parts[0] else ''), ''
    return parts[0], base + parts[0] + '/' + parts[1]


def _branch(d) -> str:
    """HEAD of a checkout or linked worktree, read from the files (no git process)."""
    try:
        g = os.path.join(d, '.git')
        if os.path.isfile(g):
            with open(g, encoding='utf-8') as f:
                line = f.read().strip()
            if not line.startswith('gitdir:'):
                return ''
            g = line[7:].strip()
            if not os.path.isabs(g):
                g = os.path.join(d, g)
        with open(os.path.join(g, 'HEAD'), encoding='utf-8') as f:
            head = f.read().strip()
        return head[16:] if head.startswith('ref: refs/heads/') else ''
    except Exception:
        return ''


def annotation_title(r, cid) -> str:
    try:
        with open(os.path.join(r, 'annotations', cid + '.pbtxt'), encoding='utf-8') as f:
            m = TITLE_RX.search(f.read(4096))
    except Exception:
        return ''
    if not m:
        return ''
    try:
        return json.loads('"' + m.group(1) + '"').strip()
    except ValueError:
        return m.group(1).strip()


def transcript_path(r, cid) -> str:
    """The conversation's transcript (the full one when it is there), or ''."""
    if not cid or not re.match(r'^[A-Za-z0-9_-]{6,80}$', cid):
        return ''
    d = os.path.join(r, 'brain', cid, '.system_generated', 'logs')
    for name in ('transcript_full.jsonl', 'transcript.jsonl'):
        p = os.path.join(d, name)
        if os.path.isfile(p):
            return p
    return ''


def tail_info(f) -> dict:
    """The last PLANNER_RESPONSE's model and prompt size, from the tail. Cached by (mtime, size)."""
    out = {'model': '', 'used': 0}
    if not f:
        return out
    try:
        sig = (os.path.getmtime(f), os.path.getsize(f))
    except OSError:
        return out
    hit = _tail_cache.get(f)
    if hit and hit[0] == sig:
        return hit[1]
    for line in reversed(U.tail_lines(f, TAIL_BYTES)):
        if b'"PLANNER_RESPONSE"' not in line[:300] and b'"PLANNER_RESPONSE"' not in line:
            continue
        j = U.loads(line)
        if not j or j.get('type') != 'PLANNER_RESPONSE':
            continue
        if isinstance(j.get('model'), str) and j['model']:
            out['model'] = j['model']
            try:
                out['used'] = int(j.get('input_tokens') or 0) + int(j.get('cache_read_tokens') or 0)
            except (TypeError, ValueError):
                out['used'] = 0
            break
    _tail_cache[f] = (sig, out)
    return out


def state_of(status, not_fully_idle, killed, last_at, now, running_max_s) -> str:
    s = str(status or '').upper()
    if _truthy(killed):
        return 'done'
    fresh = now - last_at <= running_max_s
    if ('RUNNING' in s or _truthy(not_fully_idle)) and fresh:
        return 'running'
    if any(k in s for k in ('WAIT', 'BLOCK', 'PENDING', 'APPROVAL', 'INPUT')):
        return 'waiting'
    if 'ERROR' in s or 'FAIL' in s:
        return 'failed'
    return 'idle'


def _truthy(v) -> bool:
    if isinstance(v, str):
        return v.strip().lower() in ('1', 'true', 't', 'yes')
    return bool(v)


def read_rows(db_path):
    """[{col: value}] for the whitelisted columns that exist, plus {child: parent} from conversation_parents.
    Raises sqlite3.Error when the database cannot be read."""
    uri = 'file:' + urllib.parse.quote(db_path) + '?mode=ro'
    con = sqlite3.connect(uri, uri=True, timeout=0.5)
    try:
        have = {r[1] for r in con.execute('PRAGMA table_info(conversation_summaries)')}
        if 'conversation_id' not in have:
            raise sqlite3.DatabaseError('conversation_summaries has no conversation_id')
        cols = [c for c in COLS if c in have]
        rows = [dict(zip(cols, r)) for r in con.execute(
            'SELECT ' + ', '.join(f'"{c}"' for c in cols) + ' FROM conversation_summaries')]
        parents = {}
        try:
            for c, p in con.execute('SELECT conversation_id, parent_id FROM conversation_parents'):
                if c and p:
                    parents[str(c)] = str(p)
        except sqlite3.Error:
            pass
        return rows, parents
    finally:
        con.close()


def discover(cfg):
    r = root(cfg)
    db_path = os.path.join(r, DB)
    if not os.path.isfile(db_path):
        return [], SourceHealth('antigravity', True, 0, tr('Antigravity has no conversation list'))
    try:
        rows, parents = read_rows(db_path)
    except sqlite3.Error as e:
        return [], SourceHealth('antigravity', False, 0, tr('Antigravity conversation list unreadable ({v0})',
                                                             v0=type(e).__name__))
    now = U.now(cfg)
    win, run_s = U.window_s(cfg), U.running_max_s(cfg)
    out, skipped = [], 0
    for row in rows:
        cid = str(row.get('conversation_id') or '').strip()
        if not cid:
            skipped += 1
            continue
        last_at = _ts(row.get('last_modified_time'))
        tp = transcript_path(r, cid)
        last_at = max(last_at, U.mtime(tp) if tp else 0.0)
        if not last_at or now - last_at > win:
            continue
        ws = _paths(row.get('workspace_uris'))
        cwd = ws[0] if ws else ''
        repo, wt = repo_of_worktree(cwd, cfg) if cwd else ('', '')
        base = repo or os.path.basename(cwd.rstrip('/')) or 'Antigravity'
        title = annotation_title(r, cid) or str(row.get('title') or '').strip() or f'Antigravity · {base}'
        info = tail_info(tp)
        agent = str(row.get('agent_name') or '').strip()
        parent = str(row.get('parent_conversation_id') or '').strip() or parents.get(cid, '')
        out.append(SessionRecord(
            source='antigravity', native_id=cid, title=title, model=info['model'] or 'Gemini', cwd=cwd,
            branch=_branch(wt or cwd) if cwd else '', worktree=wt,
            state=state_of(row.get('status'), row.get('not_fully_idle'), row.get('killed'), last_at, now, run_s),
            state_guessed=False, last_at=last_at, parent_native_id=parent if parent != cid else '',
            context_used=info['used'], context_window=0,
            extra={'vendor': 'gemini', 'agent_name': agent, 'antigravity_status': str(row.get('status') or ''),
                   'workspaces': ws, 'repo_name': repo, 'steps': int(row.get('step_count') or 0),
                   'transcript': tp}))
    by = {x.native_id: x for x in out}
    for x in out:                       # sub-agents: the root is the top-most ancestor present in this snapshot
        cur, seen = x, {x.native_id}
        while cur.parent_native_id in by and cur.parent_native_id not in seen:
            cur = by[cur.parent_native_id]
            seen.add(cur.native_id)
        x.root_native_id = cur.native_id
    out.sort(key=lambda x: -x.last_at)
    note = tr('Antigravity: {n_out} conversations', n_out=len(out))
    if skipped:
        note += tr(' ({skipped} rows without an id skipped)', skipped=skipped)
    return out, SourceHealth('antigravity', True, len(out), note)
