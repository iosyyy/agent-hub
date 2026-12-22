"""Spend: what the agents' conversations cost, from the token usage their own transcripts already hold.

Sources (read only, numbers and model names only, never message text):
  Claude Code   ~/.claude/projects/*/<session>.jsonl and <session>/subagents/**.jsonl: every assistant line's
                message.usage (input, output, cache read, cache write 5 min / 1 h) with message.model and timestamp.
                One API response is written once per content block and again into a resumed or forked session's file,
                so a response counts once: by (message.id, requestId), remembered in spend_seen.
  Codex         ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl: event_msg token_count, info.last_token_usage of every
                event whose running total moved (a repeated event counts once); the model is the last turn_context's.
  Antigravity   brain/<id>/.system_generated/logs/transcript_full.jsonl (else transcript.jsonl): PLANNER_RESPONSE
                input_tokens / cache_read_tokens / output_tokens with model and created_at.

The scan is incremental: spend_scan keeps a byte offset per file (a file that did not change is not opened; a grown
one is read from its offset), and the counts go to spend_day keyed by (conversation, local day, model) and to
spend_hour keyed by (local day, hour, model; the last HOUR_KEEP_DAYS days, for today()). The page reads only
these tables. Tables are created here with CREATE TABLE IF NOT EXISTS; the store's schema versions are not touched.

Cost: the transcripts hold tokens, not dollars. Tokens are priced from config `pricing.models` (USD per million
tokens; the longest key a model id starts with wins) and every such figure is an estimate (`estimated: true`):
a subscription is not billed per token. Only a hub run or a board chat has a cost the CLI itself reported
(stream-json total_cost_usd, kept in run.cost_usd / chat.cost_usd); that one replaces the estimate for its
conversation. A model without a price and a source without usage data are listed under `not_counted`, never as $0.
"""
from __future__ import annotations

import glob
import hashlib
import json
import os
import threading
import time

from .discover import _util as U
from .i18n import tr

RANGES = {'today': 1, '7d': 7, '30d': 30}
VENDORS = ('claude', 'openai', 'gemini')
FIELDS = ('input', 'output', 'cache_read', 'cache_write', 'cache_write_1h')
SCAN_EVERY_S = 60.0
RETRY_S = 5.0
HOUR_KEEP_DAYS = 35
_ready = set()
_scan_lock = threading.Lock()
_scan_state = {}          # db path -> {'running': bool, 'at': last finished, 'stats': {...}}


def ensure(store):
    if store.path in _ready:
        return
    db = store.db
    db.execute('CREATE TABLE IF NOT EXISTS spend_scan (file TEXT PRIMARY KEY, kind TEXT, size INTEGER, mtime REAL, '
               'offset INTEGER, meta TEXT)')
    db.execute('CREATE TABLE IF NOT EXISTS spend_day (session TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL, '
               'input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, '
               'cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, '
               'cache_write_1h INTEGER NOT NULL DEFAULT 0, msgs INTEGER NOT NULL DEFAULT 0, '
               'PRIMARY KEY (session, day, model))')
    db.execute('CREATE INDEX IF NOT EXISTS spend_day_day ON spend_day(day)')
    db.execute('CREATE TABLE IF NOT EXISTS spend_hour (day TEXT NOT NULL, hour INTEGER NOT NULL, model TEXT NOT NULL, '
               'input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, '
               'cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, '
               'cache_write_1h INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, hour, model))')
    db.execute('CREATE TABLE IF NOT EXISTS spend_seen (k INTEGER PRIMARY KEY)')
    _ready.add(store.path)


# ---------------------------------------------------------------- models, vendors, prices

def vendor_of(model):
    m = (model or '').lower()
    if 'claude' in m or any(x in m for x in ('opus', 'sonnet', 'haiku', 'fable', 'mythos')):
        return 'claude'
    if 'gemini' in m:
        return 'gemini'
    if m.startswith(('gpt', 'o1', 'o3', 'o4', 'codex')) or 'codex' in m:
        return 'openai'
    return ''


TIERS = (('opus', 'Opus'), ('sonnet', 'Sonnet'), ('haiku', 'Haiku'), ('fable', 'Fable'), ('mythos', 'Mythos'))


def tier_of(model, source=''):
    """(tier id, label, vendor): Claude models by family, everything Codex ran as Codex, Gemini models as Gemini."""
    m = (model or '').lower()
    v = vendor_of(m) or {'claude': 'claude', 'codex': 'openai', 'antigravity': 'gemini'}.get(source, '')
    if v == 'claude':
        for key, label in TIERS:
            if key in m:
                return key, label, v
        return 'claude', 'Claude', v
    if v == 'openai':
        return 'codex', 'Codex', v
    if v == 'gemini':
        return 'gemini', 'Gemini', v
    return (m or 'other'), (model or tr('Other')), ''


def price_table(cfg):
    t = ((cfg or {}).get('pricing') or {}).get('models') or {}
    return {str(k).lower(): v for k, v in t.items() if isinstance(v, dict)}


def price_for(table, model):
    """The entry of the longest key the model id starts with, or None."""
    m = (model or '').lower()
    best = None
    for k in table:
        if m.startswith(k) and (best is None or len(k) > len(best)):
            best = k
    return table[best] if best is not None else None


def cost_of(price, row):
    """USD for one spend_day row. Missing cache prices fall back: cache_write_1h -> cache_write -> input, cache_read
    -> input."""
    def p(key, *fallbacks):
        for k in (key,) + fallbacks:
            v = price.get(k)
            if isinstance(v, (int, float)):
                return float(v)
        return 0.0
    return (row['input'] * p('input') + row['output'] * p('output') + row['cache_read'] * p('cache_read', 'input')
            + row['cache_write'] * p('cache_write', 'input')
            + row['cache_write_1h'] * p('cache_write_1h', 'cache_write', 'input')) / 1e6


# ---------------------------------------------------------------- reading the transcripts

def _int(v):
    try:
        return max(0, int(v or 0))
    except (TypeError, ValueError):
        return 0


def when(ts, fallback=0.0):
    """(local calendar day 'YYYY-MM-DD', local hour 0-23) of an ISO timestamp (…Z or with an offset) or epoch
    seconds; ('', 0) when there is none."""
    t = 0.0
    if isinstance(ts, (int, float)):
        t = float(ts)
    elif isinstance(ts, str) and ts:
        import datetime as dt
        try:
            d = dt.datetime.fromisoformat(ts.strip().replace('Z', '+00:00'))
            if d.tzinfo is None:
                d = d.replace(tzinfo=dt.timezone.utc)
            t = d.timestamp()
        except ValueError:
            t = 0.0
    if t <= 0:
        t = fallback
    if t > 1e11:
        t /= 1000.0
    if t <= 0:
        return '', 0
    lt = time.localtime(t)
    return time.strftime('%Y-%m-%d', lt), lt.tm_hour


def day_of(ts, fallback=0.0):
    return when(ts, fallback)[0]


def _key(mid, rid):
    h = hashlib.blake2b(f'{mid}\x00{rid}'.encode('utf-8', 'replace'), digest_size=8).digest()
    return int.from_bytes(h, 'big', signed=True)


def _add(rows, at, model, vals, n=1):
    """rows[(day, hour, model)] += [input, output, cache_read, cache_write, cache_write_1h, msgs]; at = when(…)."""
    if not at[0] or not any(vals):
        return
    cur = rows.setdefault((at[0], at[1], model or ''), [0, 0, 0, 0, 0, 0])
    for i, v in enumerate(vals):
        cur[i] += v
    cur[5] += n


def _lines(f, start):
    """(line, end offset) for every complete line from byte `start` on."""
    with open(f, 'rb') as fh:
        fh.seek(start)
        pos = start
        for line in fh:
            if not line.endswith(b'\n'):
                break                           # a line still being written: next time
            pos += len(line)
            yield line, pos


def scan_claude(f, start, meta, seen, mtime=0.0):
    """rows {(day, hour, model): [input, output, cache_read, cache_write, cache_write_1h, msgs]}, new keys, end
    offset."""
    rows, new, end = {}, [], start
    last = meta.get('last')
    for line, end in _lines(f, start):
        if b'"usage"' not in line or b'"assistant"' not in line:
            continue
        j = U.loads(line)
        if not j or j.get('type') != 'assistant':
            continue
        m = j.get('message') if isinstance(j.get('message'), dict) else {}
        u = m.get('usage') if isinstance(m.get('usage'), dict) else None
        if not u or m.get('model') == '<synthetic>':
            continue
        k = _key(m.get('id') or j.get('uuid') or '', j.get('requestId') or '')
        if k == last:
            continue                            # the same response, one line per content block
        last = k
        if k in seen:
            continue                            # copied into this file by a resume or a fork
        seen.add(k)
        new.append(k)
        cc = u.get('cache_creation') if isinstance(u.get('cache_creation'), dict) else None
        if cc:
            w5, w1h = _int(cc.get('ephemeral_5m_input_tokens')), _int(cc.get('ephemeral_1h_input_tokens'))
        else:
            w5, w1h = _int(u.get('cache_creation_input_tokens')), 0
        _add(rows, when(j.get('timestamp'), mtime), m.get('model') or '',
             (_int(u.get('input_tokens')), _int(u.get('output_tokens')), _int(u.get('cache_read_input_tokens')), w5, w1h))
    meta['last'] = last
    return rows, new, end


def scan_codex(f, start, meta, mtime=0.0):
    rows, end = {}, start
    if not meta.get('session'):
        from .discover import codex as CX
        m = CX._meta(f) or {}
        meta.update(session=m.get('id') or '', parent=m.get('parent_thread_id') or '', model=m.get('model') or '')
    for line, end in _lines(f, start):
        pre = line[:300]
        if b'"turn_context"' in pre:
            j = U.loads(line)
            p = (j or {}).get('payload') if isinstance((j or {}).get('payload'), dict) else {}
            if p.get('model'):
                meta['model'] = p['model']
        elif b'"token_count"' in pre:
            j = U.loads(line)
            p = (j or {}).get('payload') if isinstance((j or {}).get('payload'), dict) else {}
            info = p.get('info') if p.get('type') == 'token_count' else None
            if not isinstance(info, dict):
                continue
            tot = info.get('total_token_usage') if isinstance(info.get('total_token_usage'), dict) else {}
            u = info.get('last_token_usage') if isinstance(info.get('last_token_usage'), dict) else {}
            total = _int(tot.get('total_tokens'))
            if total <= _int(meta.get('total')):
                continue                        # the same count reported again (or a file read again from its start)
            meta['total'] = total
            cached = _int(u.get('cached_input_tokens'))
            _add(rows, when(j.get('timestamp'), mtime), meta.get('model') or '',
                 (max(0, _int(u.get('input_tokens')) - cached), _int(u.get('output_tokens')), cached,
                  _int(u.get('cache_write_input_tokens')), 0))
    return rows, end


def scan_antigravity(f, start, meta, mtime=0.0):
    rows, end = {}, start
    for line, end in _lines(f, start):
        if b'PLANNER_RESPONSE' not in line[:400] or b'_tokens' not in line:
            continue
        j = U.loads(line)
        if not j or j.get('type') != 'PLANNER_RESPONSE':
            continue
        step = j.get('step_index')
        if isinstance(step, int):
            if step <= meta.get('step', -1):
                continue                        # a rewritten transcript: counted already
            meta['step'] = step
        _add(rows, when(j.get('created_at'), mtime), j.get('model') if isinstance(j.get('model'), str) else '',
             (_int(j.get('input_tokens')), _int(j.get('output_tokens')), _int(j.get('cache_read_tokens')), 0, 0))
    return rows, end


def source_files(cfg):
    """[(file, kind, session)]: every transcript that can hold usage. Honours discovery.sources."""
    src = ((cfg or {}).get('discovery') or {}).get('sources') or {}
    out = []
    if src.get('desktop', True) or src.get('claude_cli', True):
        from .doc_scan import claude_session_of
        root = U.path(cfg, 'claude_projects', '~/.claude/projects')
        fs = glob.glob(os.path.join(root, '*', '*.jsonl'))
        fs += glob.glob(os.path.join(root, '*', '*', 'subagents', '**', '*.jsonl'), recursive=True)
        out += [(f, 'claude', claude_session_of(f, root)) for f in fs]
    if src.get('codex', True):
        root = U.path(cfg, 'codex_sessions', '~/.codex/sessions')
        out += [(f, 'codex', '') for f in glob.glob(os.path.join(root, '*', '*', '*', 'rollout-*.jsonl'))]
    if src.get('antigravity', True):
        from .discover import antigravity as AG
        root = AG.root(cfg)
        for d in glob.glob(os.path.join(root, 'brain', '*')):
            cid = os.path.basename(d)
            f = AG.transcript_path(root, cid)
            if f:
                out.append((f, 'antigravity', cid))
    return out


UPSERT = ('INSERT INTO spend_day(session, day, model, input, output, cache_read, cache_write, cache_write_1h, msgs) '
          'VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(session, day, model) DO UPDATE SET input=input+excluded.input, '
          'output=output+excluded.output, cache_read=cache_read+excluded.cache_read, '
          'cache_write=cache_write+excluded.cache_write, cache_write_1h=cache_write_1h+excluded.cache_write_1h, '
          'msgs=msgs+excluded.msgs')


HOUR_UPSERT = ('INSERT INTO spend_hour(day, hour, model, input, output, cache_read, cache_write, cache_write_1h) '
               'VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(day, hour, model) DO UPDATE SET input=input+excluded.input, '
               'output=output+excluded.output, cache_read=cache_read+excluded.cache_read, '
               'cache_write=cache_write+excluded.cache_write, cache_write_1h=cache_write_1h+excluded.cache_write_1h')


def scan(cfg, store):
    """One incremental pass over every source file. Returns {'files', 'scanned', 'bytes', 'failed', 'seconds'};
    `failed` counts files whose counts could not be stored this time (they are read again by the next pass)."""
    ensure(store)
    t0 = time.time()
    db = store.db
    keep_from = time.strftime('%Y-%m-%d', time.localtime(U.now(cfg) - HOUR_KEEP_DAYS * 86400))
    prev = {r['file']: r for r in db.execute('SELECT file, size, mtime, offset, meta FROM spend_scan')}
    todo = []
    stats = {'files': 0, 'scanned': 0, 'bytes': 0, 'failed': 0}
    for f, kind, session in source_files(cfg):
        stats['files'] += 1
        try:
            st = os.stat(f)
        except OSError:
            continue
        row = prev.get(f)
        if row and row['size'] == st.st_size and row['mtime'] == st.st_mtime:
            continue
        todo.append((st.st_mtime, f, kind, session, st.st_size, row))
    seen = None
    for mtime, f, kind, session, size, row in sorted(todo):       # oldest first: a copy never beats its original
        start = row['offset'] if row and (row['offset'] or 0) <= size else 0
        try:
            meta = json.loads(row['meta']) if row and row['meta'] else {}
        except ValueError:
            meta = {}
        new = []
        try:
            if kind == 'claude':
                if seen is None:
                    seen = {r[0] for r in db.execute('SELECT k FROM spend_seen')}
                rows, new, end = scan_claude(f, start, meta, seen, mtime)
                sess = 'claude:' + session
            elif kind == 'codex':
                rows, end = scan_codex(f, start, meta, mtime)
                sess = 'codex:' + (meta.get('session') or '')
            else:
                rows, end = scan_antigravity(f, start, meta, mtime)
                sess = 'antigravity:' + session
        except (OSError, ValueError):
            continue
        if not _save(store, f, kind, sess, rows, new, size, mtime, end, meta, keep_from=keep_from):
            # the database stayed busy (the board writes too): this file is read again by the next pass
            stats['failed'] += 1
            if seen is not None:
                seen.difference_update(new)
            continue
        stats['scanned'] += 1
        stats['bytes'] += max(0, size - start)
    if todo:
        try:                                       # the per-hour counts are only kept for the recent days
            db.execute('DELETE FROM spend_hour WHERE day < ?', (keep_from,))
        except Exception:
            pass
    stats['seconds'] = round(time.time() - t0, 2)
    return stats


def _save(store, f, kind, sess, rows, new, size, mtime, end, meta, keep_from='', tries=4):
    """One file's counts and its new offset in one transaction, so a file is never half counted. Per-hour counts are
    stored for days from `keep_from` on."""
    import sqlite3
    for attempt in range(tries):
        try:
            with store.tx() as tx:
                if sess.partition(':')[2]:
                    days = {}
                    for (day, hour, model), v in rows.items():
                        cur = days.setdefault((day, model), [0, 0, 0, 0, 0, 0])
                        for i, x in enumerate(v):
                            cur[i] += x
                        if day >= keep_from:
                            tx.execute(HOUR_UPSERT, (day, hour, model, v[0], v[1], v[2], v[3], v[4]))
                    for (day, model), v in days.items():
                        tx.execute(UPSERT, (sess, day, model, v[0], v[1], v[2], v[3], v[4], v[5]))
                if new:
                    tx.executemany('INSERT OR IGNORE INTO spend_seen(k) VALUES (?)', [(k,) for k in new])
                tx.execute('INSERT INTO spend_scan(file, kind, size, mtime, offset, meta) VALUES (?,?,?,?,?,?) '
                           'ON CONFLICT(file) DO UPDATE SET kind=excluded.kind, size=excluded.size, '
                           'mtime=excluded.mtime, offset=excluded.offset, meta=excluded.meta',
                           (f, kind, size, mtime, end, json.dumps(meta, ensure_ascii=False)))
            return True
        except sqlite3.OperationalError:
            time.sleep(0.2 * (attempt + 1))
    return False


def ensure_scan(cfg, store, wait=False):
    """Starts a background pass when the last one is older than SCAN_EVERY_S (RETRY_S after a pass that did not get
    through). Returns {'running', 'at', 'ever'}: `ever` is False until one whole pass of this database has finished."""
    ensure(store)
    with _scan_lock:
        s = _scan_state.setdefault(store.path, {'running': False, 'at': 0.0, 'started': 0.0, 'ever': None, 'error': ''})
        if s['ever'] is None:                        # first call in this process: an earlier process may have scanned
            s['at'] = float(store.kv_get('spend.scanned_at', 0) or 0)
            s['ever'] = bool(s['at'])
        due = not s['running'] and time.time() - s['started'] >= SCAN_EVERY_S
        if due:
            s['running'] = True
            s['started'] = time.time()

    def run():
        done, err = False, ''
        try:
            stats = scan(cfg, store)
            done = not stats['failed']
            if done:
                store.kv_set('spend.scanned_at', time.time())
        except Exception as e:
            err = f'{type(e).__name__}: {e}'[:200]
        finally:
            with _scan_lock:
                s['running'] = False
                s['error'] = err
                if done:
                    s['at'] = time.time()
                    s['ever'] = True
                else:                                # not through: the next pass may start in RETRY_S, not a minute
                    s['started'] = time.time() - SCAN_EVERY_S + RETRY_S
            if not wait:
                store.close()                        # this thread's connection
    if due:
        if wait:
            run()
        else:
            threading.Thread(target=run, name='spend-scan', daemon=True).start()
    with _scan_lock:
        return {'running': s['running'], 'at': s['at'], 'ever': bool(s['ever']), 'error': s['error']}


# ---------------------------------------------------------------- conversations -> tasks and requirements

def resolver(cfg, store):
    """fn(raw 'claude:<uuid>' | 'codex:<thread>' | 'antigravity:<id>') -> board workspace key ('desktop:local_…',
    'claude-cli:<uuid>', 'hub-run:<id>', 'hub-chat:<id>', 'codex:<top thread>', 'antigravity:<id>')."""
    db = store.db
    try:
        from .doc_scan import desktop_sessions
        _, alias = desktop_sessions(cfg)
    except Exception:
        alias = {}
    runs, chats = {}, {}
    for table, into in (('run', runs), ('chat', chats)):
        try:
            for rid, sid in db.execute(f"SELECT id, session_id FROM {table} WHERE session_id IS NOT NULL AND session_id!=''"):
                into[sid] = rid
        except Exception:
            pass
    parents = {}
    for (meta,) in db.execute("SELECT meta FROM spend_scan WHERE kind='codex'"):
        try:
            m = json.loads(meta or '{}')
        except ValueError:
            continue
        if m.get('session') and m.get('parent'):
            parents[m['session']] = m['parent']

    def resolve(raw):
        kind, _, sid = (raw or '').partition(':')
        if kind == 'claude':
            if sid in runs:
                return 'hub-run:' + runs[sid]
            if sid in chats:
                return 'hub-chat:' + chats[sid]
            return 'desktop:' + alias[sid] if sid in alias else 'claude-cli:' + sid
        if kind == 'codex':
            seen = set()
            while sid in parents and sid not in seen:
                seen.add(sid)
                sid = parents[sid]
            if sid in runs:
                return 'hub-run:' + runs[sid]
            if sid in chats:
                return 'hub-chat:' + chats[sid]
            return 'codex:' + sid
        return raw
    return resolve


def reported_costs(store):
    """{workspace key: USD the CLI itself reported} for hub runs and board chats that have one."""
    out = {}
    for table, prefix in (('run', 'hub-run:'), ('chat', 'hub-chat:')):
        try:
            for rid, cost in store.db.execute(f'SELECT id, cost_usd FROM {table} WHERE cost_usd > 0'):
                out[prefix + rid] = float(cost)
        except Exception:
            pass
    return out


def _placement(store):
    """workspace key -> issue id; issue id -> {title, key, project}; project id -> title."""
    db = store.db
    ws = {f"{r['source']}:{r['native_id']}": r['issue_id'] for r in
          db.execute('SELECT source, native_id, issue_id FROM workspace WHERE issue_id IS NOT NULL')}
    issues = {r['id']: {'title': r['title_manual'] or r['title'] or '', 'key': r['key'] or '',
                        'project': r['project_id'] or ''}
              for r in db.execute('SELECT id, key, title, title_manual, project_id FROM issue')}
    projects = {r['id']: {'title': r['title_manual'] or r['title'] or '', 'key': r['key_manual'] or r['key'] or ''}
                for r in db.execute('SELECT id, key, key_manual, title, title_manual FROM project')}
    return ws, issues, projects


def days_of(range_, now=None):
    n = RANGES.get(range_, 7)
    now = now or time.time()
    lt = time.localtime(now)
    noon = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 12, 0, 0, 0, 0, -1))
    return [time.strftime('%Y-%m-%d', time.localtime(noon - 86400 * i)) for i in range(n - 1, -1, -1)]


def _blank():
    return {'tokens': 0, 'cost': 0.0, 'estimated': False}


def _bump(d, tokens, cost, est):
    d['tokens'] += tokens
    d['cost'] += cost
    d['estimated'] = d['estimated'] or est


def _antigravity_without_usage(cfg, store, lo):
    """Antigravity conversations changed since `lo` that have no usage line in any transcript the hub can read."""
    from .discover import antigravity as AG
    db_path = os.path.join(AG.root(cfg), AG.DB)
    if not os.path.isfile(db_path):
        return 0
    try:
        rows, _ = AG.read_rows(db_path)
    except Exception:
        return 0
    have = {r[0] for r in store.db.execute("SELECT DISTINCT session FROM spend_day WHERE session LIKE 'antigravity:%'")}
    n = 0
    for r in rows:
        cid = str(r.get('conversation_id') or '')
        if cid and AG._ts(r.get('last_modified_time')) >= lo and 'antigravity:' + cid not in have:
            n += 1
    return n


def not_counted_sources(cfg, store, days):
    """Sources whose conversations hold no usage the hub can read: [{source, label, reason, count, tokens}]."""
    out = []
    lo = time.mktime(time.strptime(days[0], '%Y-%m-%d'))
    if (((cfg or {}).get('discovery') or {}).get('sources') or {}).get('antigravity', True):
        n = _antigravity_without_usage(cfg, store, lo)
        if n:
            out.append({'source': 'antigravity', 'label': 'Antigravity', 'reason': 'no_usage', 'count': n, 'tokens': 0})
    root = os.path.expanduser(((cfg or {}).get('paths') or {}).get('gemini_cli') or '~/.gemini/tmp')
    n = 0
    for f in glob.glob(os.path.join(root, '*', 'chats', '*.json')):
        try:
            n += os.path.getmtime(f) >= lo
        except OSError:
            pass
    if n:
        out.append({'source': 'gemini-cli', 'label': 'Gemini CLI', 'reason': 'no_usage', 'count': n, 'tokens': 0})
    return out


def report(cfg, store, range_='7d', now=None):
    """The payload of GET /api/v2/spend (docs/api-v3.md § Spend)."""
    ensure(store)
    if range_ not in RANGES:
        range_ = '7d'
    days = days_of(range_, now)
    table = price_table(cfg)
    resolve = resolver(cfg, store)
    reported = reported_costs(store)
    ws_issue, issues, projects = _placement(store)
    rows = [dict(r) for r in store.db.execute(
        'SELECT session, day, model, input, output, cache_read, cache_write, cache_write_1h, msgs FROM spend_day '
        'WHERE day>=? AND day<=?', (days[0], days[-1]))]
    keys = {}
    for r in rows:
        r['key'] = keys.setdefault(r['session'], resolve(r['session']))
        r['tokens'] = sum(r[k] for k in FIELDS)
        p = price_for(table, r['model'])
        r['est'] = cost_of(p, r) if p else None
    # a conversation whose CLI reported its cost: that figure, spread over the conversation's days by estimated share
    scale = {}
    if reported:
        want = {k for k in keys.values() if k in reported}
        if want:
            total = {}
            raws = [s for s, k in keys.items() if k in want]
            for i in range(0, len(raws), 500):
                part = raws[i:i + 500]
                q = ('SELECT session, model, input, output, cache_read, cache_write, cache_write_1h FROM spend_day '
                     f"WHERE session IN ({','.join('?' * len(part))})")
                for r in store.db.execute(q, part):
                    p = price_for(table, r['model'])
                    if p:
                        k = keys[r['session']]
                        total[k] = total.get(k, 0.0) + cost_of(p, dict(r))
            scale = {k: reported[k] / v for k, v in total.items() if v > 0}

    by_day = {d: {'day': d, 'cost': 0.0, 'tokens': 0, 'vendors': {v: 0.0 for v in VENDORS}} for d in days}
    totals = _blank()
    reqs, tiers, tasks, unpriced = {}, {}, {}, {}
    for r in rows:
        source = r['session'].partition(':')[0]
        tid, tlabel, vendor = tier_of(r['model'], source)
        if r['est'] is None:
            u = unpriced.setdefault(r['model'] or source, {'tokens': 0, 'sessions': set()})
            u['tokens'] += r['tokens']
            u['sessions'].add(r['key'])
            cost, est = 0.0, False
        elif r['key'] in scale:
            cost, est = r['est'] * scale[r['key']], False
        else:
            cost, est = r['est'], True
        _bump(totals, r['tokens'], cost, est)
        d = by_day[r['day']]
        d['cost'] += cost
        d['tokens'] += r['tokens']
        if vendor in d['vendors']:
            d['vendors'][vendor] += cost
        iid = ws_issue.get(r['key']) or ''
        issue = issues.get(iid) or {}
        pid = issue.get('project') or ''
        if pid not in projects:
            pid = ''
        q = reqs.setdefault(pid, {**_blank(), 'tasks': set(), 'sessions': set()})
        _bump(q, r['tokens'], cost, est)
        q['sessions'].add(r['key'])
        if iid:
            q['tasks'].add(iid)
            tk = tasks.setdefault(iid, _blank())
            _bump(tk, r['tokens'], cost, est)
        t = tiers.setdefault(tid, {**_blank(), 'label': tlabel, 'vendor': vendor, 'sessions': set()})
        _bump(t, r['tokens'], cost, est)
        t['sessions'].add(r['key'])

    def money(v):
        return round(v, 4)

    top = max(tasks.items(), key=lambda kv: kv[1]['cost'], default=None)
    top_task = None
    if top and top[1]['cost'] > 0:
        i = issues.get(top[0]) or {}
        top_task = {'id': top[0], 'key': i.get('key') or '', 'title': i.get('title') or '', 'cost': money(top[1]['cost']),
                    'estimated': top[1]['estimated']}
    req_rows = []
    for pid, q in reqs.items():
        p = projects.get(pid) or {}
        req_rows.append({'id': pid or None, 'title': p.get('title') or '', 'key': p.get('key') or '',
                         # tasks of the requirement; conversations when it is Unsorted and they have no task yet
                         'tasks': len(q['tasks']) if pid else max(len(q['tasks']), len(q['sessions'])),
                         'tokens': q['tokens'], 'cost': money(q['cost']), 'estimated': q['estimated']})
    req_rows.sort(key=lambda x: (x['id'] is None, -x['cost'], -x['tokens']))
    tier_rows = [{'tier': tid, 'label': t['label'], 'vendor': t['vendor'] or None, 'conversations': len(t['sessions']),
                  'tokens': t['tokens'], 'cost': money(t['cost']), 'estimated': t['estimated']}
                 for tid, t in tiers.items()]
    tier_rows.sort(key=lambda x: (-x['cost'], -x['tokens']))
    not_counted = [{'source': 'no-price', 'label': m, 'reason': 'no_price', 'count': len(u['sessions']),
                    'tokens': u['tokens']} for m, u in sorted(unpriced.items(), key=lambda kv: -kv[1]['tokens'])]
    not_counted += not_counted_sources(cfg, store, days)
    return {
        'range': range_, 'days': len(days), 'from': days[0], 'to': days[-1],
        'totals': {'cost': money(totals['cost']), 'daily_average': money(totals['cost'] / len(days)),
                   'tokens': totals['tokens'], 'estimated': totals['estimated'], 'top_task': top_task},
        'by_day': [{'day': d['day'], 'cost': money(d['cost']), 'tokens': d['tokens'],
                    'vendors': {v: money(c) for v, c in d['vendors'].items()}} for d in by_day.values()],
        'by_requirement': req_rows, 'by_tier': tier_rows, 'not_counted': not_counted,
    }


def today(cfg, store, now=None):
    """The local day so far, for the Today page: {'day', 'cost', 'tokens', 'estimated', 'vendors': {claude, openai,
    gemini}, 'tiers': [{vendor, label, cost}], 'hours': [24 costs], 'hour_tokens': [24 counts], 'scanning'}. Read only: it starts no scan (GET
    /api/v2/spend and ensure_scan do), so the figures are as fresh as the last pass. cost / vendors are report()'s
    (a cost the CLI reported replaces the estimate); the hours are priced from the table and scaled to add up to
    cost. Tokens of models without a price count in tokens and hour_tokens, not in the costs."""
    ensure(store)
    rep = report(cfg, store, 'today', now)
    day = rep['by_day'][-1]
    table = price_table(cfg)
    hours, tokens = [0.0] * 24, [0] * 24
    for r in store.db.execute('SELECT hour, model, input, output, cache_read, cache_write, cache_write_1h '
                              'FROM spend_hour WHERE day=?', (day['day'],)):
        h = int(r['hour'])
        if not 0 <= h < 24:
            continue
        row = dict(r)
        tokens[h] += sum(row[k] for k in FIELDS)
        p = price_for(table, r['model'])
        if p:
            hours[h] += cost_of(p, row)
    est = sum(hours)
    k = rep['totals']['cost'] / est if est > 0 else 0.0
    with _scan_lock:
        st = _scan_state.get(store.path) or {}
    ever = st.get('ever')
    if ever is None:
        ever = bool(store.kv_get('spend.scanned_at', 0))
    return {'day': day['day'], 'cost': rep['totals']['cost'], 'tokens': rep['totals']['tokens'],
            'estimated': rep['totals']['estimated'], 'vendors': dict(day['vendors']),
            'tiers': [{'vendor': t['vendor'], 'label': t['label'], 'cost': t['cost']} for t in rep['by_tier'] if t['cost'] > 0],
            'hours': [round(h * k, 4) for h in hours], 'hour_tokens': tokens, 'scanning': not ever}
