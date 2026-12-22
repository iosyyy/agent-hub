"""Codex sessions: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl written within the window.

Whitelist only (r2-haiku §1 / §4.3):
  session_meta.payload: id, cwd, source, parent_thread_id, thread_source, cli_version, originator, model, git.branch
  turn_context.payload: model, cwd
  event_msg: task_started / task_complete / turn_aborted (order only) and token_count (info.last_token_usage,
             info.total_token_usage, info.model_context_window)
  response_item: only the first user message, cut to a short excerpt, as the title of a thread (_util.first_prompt)
Never read: base_instructions, creator_* ids, git remotes, any other response item (message text). Lines of other
types are skipped by a byte check before any JSON parsing.
Running = the last task_started has no later task_complete / turn_aborted and the file changed within
running_max_minutes. Subagent and guardian-review threads are folded into their parent thread.
"""
from __future__ import annotations

import glob
import os

from ..i18n import tr
from ..model import SessionRecord, SourceHealth
from . import _util as U

DEFAULT_ROOT = '~/.codex/sessions'
META_KEYS = ('id', 'cwd', 'source', 'parent_thread_id', 'thread_source', 'cli_version', 'originator', 'model')
TASK_EVENTS = (b'"task_started"', b'"task_complete"', b'"turn_aborted"', b'"token_count"')

_cache = {}   # path -> ((mtime, size), parsed)


def _meta(f):
    lines = U.head_lines(f, nbytes=1, max_lines=1)
    if not lines or b'"session_meta"' not in lines[0][:200]:
        return None
    j = U.loads(lines[0])
    if not j or j.get('type') != 'session_meta' or not isinstance(j.get('payload'), dict):
        return None
    p = j['payload']
    m = {k: p.get(k) for k in META_KEYS if k in p}
    git = p.get('git') if isinstance(p.get('git'), dict) else {}
    m['branch'] = git.get('branch') or ''
    src = p.get('source')
    if isinstance(src, dict):
        sub = src.get('subagent') if isinstance(src.get('subagent'), dict) else {}
        spawn = sub.get('thread_spawn') if isinstance(sub.get('thread_spawn'), dict) else {}
        m['parent_thread_id'] = m.get('parent_thread_id') or spawn.get('parent_thread_id') or ''
        m['source'] = 'subagent'
        m['subkind'] = 'guardian' if sub.get('other') == 'guardian' else 'spawn'
    del p, j, lines           # base_instructions and creator ids are dropped here, never stored
    return m


def _scan(lines, st):
    for line in lines:
        pre = line[:240]
        if b'"turn_context"' in pre:
            j = U.loads(line)
            p = (j or {}).get('payload') if isinstance((j or {}).get('payload'), dict) else {}
            if p.get('model'):
                st['model'] = p['model']
            if p.get('cwd'):
                st['cwd'] = p['cwd']
        elif b'"event_msg"' in pre and any(k in pre for k in TASK_EVENTS):
            j = U.loads(line)
            p = (j or {}).get('payload') if isinstance((j or {}).get('payload'), dict) else {}
            t = p.get('type')
            if t in ('task_started', 'task_complete', 'turn_aborted'):
                st['last_task'] = t
            elif t == 'token_count' and isinstance(p.get('info'), dict):
                info = p['info']
                last = info.get('last_token_usage') if isinstance(info.get('last_token_usage'), dict) else {}
                tot = info.get('total_token_usage') if isinstance(info.get('total_token_usage'), dict) else {}
                st['used'] = int(last.get('input_tokens') or 0)
                st['total'] = int(tot.get('total_tokens') or 0)
                st['window'] = int(info.get('model_context_window') or 0)


def parse(f):
    """Whitelisted facts of one rollout file, cached by (mtime, size). None when the format is not recognised."""
    try:
        sig = (os.path.getmtime(f), os.path.getsize(f))
    except Exception:
        return None
    hit = _cache.get(f)
    if hit and hit[0] == sig:
        return hit[1]
    m = _meta(f)
    if m is None:
        _cache[f] = (sig, None)
        return None
    st = {'model': m.get('model') or '', 'cwd': '', 'last_task': '', 'used': 0, 'total': 0, 'window': 0}
    _scan(U.tail_lines(f, 262144), st)
    if not st['model'] or not st['last_task']:
        head = {'model': '', 'cwd': '', 'last_task': '', 'used': 0, 'total': 0, 'window': 0}
        _scan(U.head_lines(f, nbytes=1048576, max_lines=4000)[1:], head)
        st['model'] = st['model'] or head['model']
        if not st['last_task']:
            st.update({k: head[k] for k in ('last_task', 'used', 'total', 'window') if head[k]})
        st['cwd'] = st['cwd'] or head['cwd']
    out = {**m, **st, 'mtime': sig[0], 'path': f}
    out['cwd'] = m.get('cwd') or st['cwd'] or ''
    _cache[f] = (sig, out)
    return out


def discover(cfg):
    root = U.path(cfg, 'codex_sessions', DEFAULT_ROOT)
    if not os.path.isdir(root):
        return [], SourceHealth('codex', True, 0, tr('Codex has no sessions directory'))
    now = U.now(cfg)
    threads, skipped = {}, 0
    for f in glob.glob(os.path.join(root, '*', '*', '*', 'rollout-*.jsonl')):
        if now - U.mtime(f) > U.window_s(cfg):
            continue
        try:
            t = parse(f)
        except Exception:
            t = None
        if not t or not t.get('id'):
            skipped += 1
            continue
        t['running'] = t.get('last_task') == 'task_started' and now - t['mtime'] <= U.running_max_s(cfg)
        threads[t['id']] = t
    children = {tid for tid, t in threads.items()
                if t.get('parent_thread_id') or t.get('thread_source') in ('subagent', 'guardian_review')
                or t.get('source') == 'subagent'}

    def top(tid):
        """Walk parent links up to the first thread that is not a child; a broken chain ends on a child (orphan)."""
        seen = set()
        while tid in children and tid not in seen:
            seen.add(tid)
            p = threads[tid].get('parent_thread_id')
            if not p or p not in threads:
                break
            tid = p
        return tid

    recs, folded, orphans = {}, 0, 0
    for tid, t in threads.items():
        if tid in children:
            continue
        base = os.path.basename((t.get('cwd') or '').rstrip('/')) or 'Codex'
        asked = U.first_prompt(t.get('path'), 'codex')      # a rollout has no title: what the user asked first
        recs[tid] = SessionRecord(
            source='codex', native_id=tid, title=asked or f'Codex · {base}', model=t.get('model') or '', cwd=t.get('cwd') or '',
            branch=t.get('branch') or '', state='running' if t['running'] else
            ('done' if t.get('last_task') == 'task_complete' and t.get('originator') == 'codex_exec' else 'idle'),
            state_guessed=True, last_at=t['mtime'], root_native_id=tid,
            context_used=t.get('used') or 0, context_window=t.get('window') or 0,
            extra={'originator': t.get('originator') or '', 'cli_version': t.get('cli_version') or '',
                   'codex_source': t.get('source') if isinstance(t.get('source'), str) else '',
                   'subthreads': 0, 'guardian_reviews': 0, 'total_tokens': t.get('total') or 0,
                   'title_placeholder': not asked})
    for tid in children:
        t = threads[tid]
        root_id = top(tid)
        r = recs.get(root_id)
        if not r:
            orphans += 1
            continue
        folded += 1
        if t.get('subkind') == 'guardian' or t.get('thread_source') == 'guardian_review':
            r.extra['guardian_reviews'] += 1
        else:
            r.extra['subthreads'] += 1
        if t['running'] and r.state != 'running':
            r.state = 'running'
            r.extra['running_via_subthread'] = True
        r.last_at = max(r.last_at, t['mtime'])
    out = sorted(recs.values(), key=lambda r: -r.last_at)
    note = tr('Codex: {n_out} sessions', n_out=len(out))
    if folded or orphans:
        note += tr(', {folded} sub-threads folded', folded=folded) + (tr(' ({orphans} without a parent thread, hidden)', orphans=orphans) if orphans else '')
    if skipped:
        note = tr('Codex session format changed; skipped {skipped} files; ', skipped=skipped) + note
    return out, SourceHealth('codex', skipped == 0, len(out), note)
