"""Hub runs (dispatched agent processes) in SQLite: the `run` table lives in hub.db next to the store's tables.

The table is created here with CREATE TABLE IF NOT EXISTS (the store's schema versions are not touched). Every
function takes a Store; connections are the store's thread-local ones, so the scheduler thread and request threads
can both use them.

States: queued -> starting -> running -> done | failed | stopped. `starting` is a claim taken with a conditional
UPDATE so two processes can never launch the same queued run.
"""
from __future__ import annotations

import json
import os
import time

from .i18n import tr

STATES = ('queued', 'starting', 'running', 'done', 'failed', 'stopped')
ACTIVE = ('queued', 'starting', 'running')

COLUMNS = [
    ('id', 'TEXT PRIMARY KEY'), ('issue_id', 'TEXT'), ('issue_key', 'TEXT'), ('title', 'TEXT'),
    ('project', 'TEXT'), ('profile', 'TEXT'), ('label', 'TEXT'), ('runner', 'TEXT'), ('model', 'TEXT'),
    ('repo', 'TEXT'), ('repo_path', 'TEXT'), ('side', 'TEXT'), ('worktree', 'TEXT'), ('branch', 'TEXT'),
    ('base', 'TEXT'), ('slug', 'TEXT'), ('permission_mode', 'TEXT'), ('budget_usd', 'REAL'),
    ('cost_usd', 'REAL NOT NULL DEFAULT 0'), ('state', 'TEXT NOT NULL'), ('pid', 'INTEGER'), ('pgid', 'INTEGER'),
    ('session_id', 'TEXT'), ('turn', 'INTEGER NOT NULL DEFAULT 1'), ('exit_code', 'INTEGER'), ('error', 'TEXT'),
    ('needs', 'TEXT'), ('last_text', 'TEXT'), ('note', 'TEXT'), ('message', 'TEXT'), ('run_dir', 'TEXT'),
    ('stream_offset', 'INTEGER NOT NULL DEFAULT 0'), ('tokens', 'TEXT'), ('approved_by', 'TEXT'),
    ('created_at', 'REAL'), ('started_at', 'REAL'), ('ended_at', 'REAL'), ('updated_at', 'REAL'),
    # wave 3 (docs/api-v3.md § I)
    ('executor', 'TEXT'), ('phase', 'TEXT'), ('repos', 'TEXT'), ('sessions', 'TEXT'), ('extra_args', 'TEXT'),
    ('mcp_config', 'TEXT'), ('profile_mcp_config', 'TEXT'), ('fresh', 'INTEGER NOT NULL DEFAULT 0'), ('name', 'TEXT'),
    ('pinned', 'INTEGER NOT NULL DEFAULT 0'), ('archived', 'INTEGER NOT NULL DEFAULT 0'), ('deleted_at', 'REAL'),
    ('duplicate_of', 'TEXT'), ('images', 'TEXT'),
    # messages sent while the run was working: [{text, images?}], sent as the next turn once this one ends
    ('pending', 'TEXT'),
    # agent_hub.handover: {wid, who, at, repos: {repo: {commit, tree, base, branch}}, brief, asks}
    ('handover', 'TEXT'),
    # agent_hub.run_prs: the URLs of the PRs opened from the run's own branches
    ('prs', 'TEXT'),
    # agent_hub.plans: the local branch the worktree is cut from instead of the default branch
    ('base_from', 'TEXT'),
    # agent_hub.rework: {on, max, stopped, why, turn, rounds: [{…, prs: {url: what was sent}}]}
    ('rework', 'TEXT'),
]
JSON_COLUMNS = ('tokens', 'repos', 'sessions', 'extra_args', 'images', 'pending', 'handover', 'prs', 'rework')
PROCESS_COLUMNS = [
    ('id', 'TEXT PRIMARY KEY'), ('run_id', 'TEXT'), ('wid', 'TEXT'), ('kind', 'TEXT NOT NULL'), ('state', 'TEXT NOT NULL'),
    ('pid', 'INTEGER'), ('pgid', 'INTEGER'), ('cmd', 'TEXT'), ('cwd', 'TEXT'), ('log', 'TEXT'), ('port', 'INTEGER'),
    ('exit', 'INTEGER'), ('note', 'TEXT'), ('started_at', 'REAL'), ('ended_at', 'REAL'), ('updated_at', 'REAL'),
]
PROCESS_KINDS = ('setup', 'agent', 'cleanup', 'dev')
PROCESS_STATES = ('running', 'exited', 'failed', 'stopped', 'lost', 'timeout')
_PNAMES = [c for c, _ in PROCESS_COLUMNS]
_NAMES = [c for c, _ in COLUMNS]
_ready = set()


def ensure(store):
    """Creates the run table once per database path and process; adds columns a newer version introduced."""
    if store.path in _ready:
        return
    db = store.db
    db.execute('CREATE TABLE IF NOT EXISTS run (' + ', '.join(f'{c} {t}' for c, t in COLUMNS) + ')')
    have = {r[1] for r in db.execute('PRAGMA table_info(run)').fetchall()}
    for c, t in COLUMNS:
        if c not in have:
            db.execute(f'ALTER TABLE run ADD COLUMN {c} {t.replace("PRIMARY KEY", "")}')
    db.execute('CREATE INDEX IF NOT EXISTS run_issue ON run(issue_id)')
    db.execute('CREATE INDEX IF NOT EXISTS run_state ON run(state)')
    db.execute('CREATE TABLE IF NOT EXISTS process (' + ', '.join(f'{c} {t}' for c, t in PROCESS_COLUMNS) + ')')
    have = {r[1] for r in db.execute('PRAGMA table_info(process)').fetchall()}
    for c, t in PROCESS_COLUMNS:
        if c not in have:
            db.execute(f'ALTER TABLE process ADD COLUMN {c} {t.replace("PRIMARY KEY", "")}')
    db.execute('CREATE INDEX IF NOT EXISTS process_run ON process(run_id)')
    db.execute('CREATE INDEX IF NOT EXISTS process_wid ON process(wid)')
    _ready.add(store.path)


def insert(store, row: dict):
    ensure(store)
    now = time.time()
    row = dict(row)
    row.setdefault('created_at', now)
    row['updated_at'] = now
    keys = [k for k in row if k in _NAMES]
    store.db.execute(f'INSERT INTO run ({", ".join(keys)}) VALUES ({", ".join("?" for _ in keys)})',
                     [_enc(k, row[k]) for k in keys])
    return get(store, row['id'])


def update(store, run_id, only_state=None, **fields):
    """Updates fields; with only_state (a state or tuple of states) the row changes only while it is in one of
    them. Returns True when a row changed."""
    ensure(store)
    fields = {k: v for k, v in fields.items() if k in _NAMES and k != 'id'}
    fields['updated_at'] = time.time()
    sql = f'UPDATE run SET {", ".join(f"{k}=?" for k in fields)} WHERE id=?'
    args = [_enc(k, v) for k, v in fields.items()] + [run_id]
    if only_state:
        states = (only_state,) if isinstance(only_state, str) else tuple(only_state)
        sql += f' AND state IN ({", ".join("?" for _ in states)})'
        args += list(states)
    cur = store.db.execute(sql, args)
    return cur.rowcount > 0


def swap(store, run_id, column, old, new):
    """Writes a JSON column only while it still holds `old` (as get() returned it), so of two hub processes that decide
    the same thing one wins. True for the winner."""
    ensure(store)
    cur = store.db.execute(f'UPDATE run SET {column}=? WHERE id=? AND {column} IS ?', (_enc(column, new), run_id, _enc(column, old)))
    return cur.rowcount > 0


def get(store, run_id):
    ensure(store)
    r = store.db.execute('SELECT * FROM run WHERE id=?', (run_id,)).fetchone()
    return _row(r) if r else None


def all_runs(store, states=None, issue_id=None):
    ensure(store)
    sql, args = 'SELECT * FROM run', []
    where = []
    if states:
        where.append(f'state IN ({", ".join("?" for _ in states)})')
        args += list(states)
    if issue_id is not None:
        where.append('issue_id=?')
        args.append(issue_id)
    if where:
        sql += ' WHERE ' + ' AND '.join(where)
    sql += ' ORDER BY created_at, id'
    return [_row(r) for r in store.db.execute(sql, args).fetchall()]


def session_ids(store) -> set:
    """Every agent session id (claude session uuid / codex thread id) that belongs to a hub run."""
    ensure(store)
    return {r[0] for r in store.db.execute("SELECT session_id FROM run WHERE session_id IS NOT NULL AND session_id != ''")}


def workspace_id(run_id):
    """The board workspace id of a hub run (agent_hub.grouping.short_id of source hub-run)."""
    return 'w_hub-run_' + run_id


def to_json(run: dict, store=None) -> dict:
    """The run shape in docs/api-v2.md (workspace.run / issue.runs[]) plus a few display fields. With a store it also
    carries `processes` (setup / agent / cleanup / dev, newest last) and `dev` (docs/api-v3.md § I)."""
    if not run:
        return None
    keep = ('id', 'issue_id', 'issue_key', 'title', 'state', 'profile', 'label', 'runner', 'model', 'repo',
            'cost_usd', 'budget_usd', 'permission_mode', 'worktree', 'branch', 'base', 'started_at', 'ended_at',
            'created_at', 'error', 'session_id', 'turn', 'needs', 'last_text', 'pid', 'note', 'tokens',
            'executor', 'phase', 'name', 'duplicate_of', 'images')
    out = {k: run.get(k) for k in keep}
    out['cost_usd'] = round(float(run.get('cost_usd') or 0), 4)
    out['waiting'] = bool(run.get('needs')) and run.get('state') == 'done'
    out['pinned'] = bool(run.get('pinned'))
    out['archived'] = bool(run.get('archived'))
    out['deleted'] = bool(run.get('deleted_at'))
    out['repos'] = run.get('repos') or ([{'repo': run.get('repo'), 'worktree': run.get('worktree'),
                                          'branch': run.get('branch'), 'base': run.get('base')}]
                                        if run.get('worktree') else [])
    out['sessions'] = run.get('sessions') or []
    if run.get('handover'):
        out['handover'] = {k: run['handover'].get(k) for k in ('wid', 'who', 'at')}
    out['rework'] = rework_json(run.get('rework'))
    out['wid'] = workspace_id(run['id'])
    if store is not None:
        procs = processes(store, run_id=run['id'])
        out['processes'] = [proc_json(p, tail=0) for p in procs]
        out['dev'] = dev_json(next((p for p in reversed(processes(store, wid=out['wid'])) if p['kind'] == 'dev'), None))
    return out


REWORK_ROUNDS = 3
ROUND_KEYS = ('n', 'at', 'since', 'ended_at', 'kind', 'text', 'state', 'checks', 'comments', 'conflict')


def rework_json(rw) -> dict:
    """Auto rework as the API shows it (docs/api-v3.md § Auto rework); what was sent for which commit stays inside."""
    rw = rw or {}
    return {'on': bool(rw.get('on')), 'max': int(rw.get('max') or REWORK_ROUNDS), 'stopped': bool(rw.get('stopped')),
            'why': rw.get('why') or '', 'rounds': [{k: r.get(k) for k in ROUND_KEYS} for r in rw.get('rounds') or []]}


def reworking(rw) -> bool:
    """Auto rework is on and has not given up: what happens on this PR is the hub's to handle, not news for the user."""
    return bool((rw or {}).get('on')) and not rw.get('stopped')


def fixing(rw) -> bool:
    """A round was sent and its result is not in yet."""
    rounds = (rw or {}).get('rounds') or []
    return bool(rounds) and rounds[-1].get('state') == 'fixing'


def _enc(k, v):
    if k in JSON_COLUMNS and isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False)
    return v


def _row(r):
    d = {k: r[k] for k in r.keys()}
    for k in JSON_COLUMNS:
        if d.get(k):
            try:
                d[k] = json.loads(d[k])
            except Exception:
                d[k] = None
    return d


# ---------------------------------------------------------------- processes (setup / agent / cleanup / dev)

def proc_insert(store, row: dict):
    ensure(store)
    now = time.time()
    row = dict(row)
    row.setdefault('started_at', now)
    row.setdefault('state', 'running')
    row['updated_at'] = now
    keys = [k for k in row if k in _PNAMES]
    store.db.execute(f'INSERT INTO process ({", ".join(keys)}) VALUES ({", ".join("?" for _ in keys)})',
                     [row[k] for k in keys])
    return proc_get(store, row['id'])


def proc_update(store, pid, only_state=None, **fields):
    ensure(store)
    fields = {k: v for k, v in fields.items() if k in _PNAMES and k != 'id'}
    fields['updated_at'] = time.time()
    sql = f'UPDATE process SET {", ".join(f"{k}=?" for k in fields)} WHERE id=?'
    args = list(fields.values()) + [pid]
    if only_state:
        states = (only_state,) if isinstance(only_state, str) else tuple(only_state)
        sql += f' AND state IN ({", ".join("?" for _ in states)})'
        args += list(states)
    return store.db.execute(sql, args).rowcount > 0


def proc_get(store, pid):
    ensure(store)
    r = store.db.execute('SELECT * FROM process WHERE id=?', (pid,)).fetchone()
    return {k: r[k] for k in r.keys()} if r else None


def processes(store, run_id=None, wid=None, kind=None, states=None):
    ensure(store)
    where, args = [], []
    for col, val in (('run_id', run_id), ('wid', wid), ('kind', kind)):
        if val is not None:
            where.append(f'{col}=?')
            args.append(val)
    if states:
        where.append(f'state IN ({", ".join("?" for _ in states)})')
        args += list(states)
    sql = 'SELECT * FROM process' + (' WHERE ' + ' AND '.join(where) if where else '') + ' ORDER BY started_at, id'
    return [{k: r[k] for k in r.keys()} for r in store.db.execute(sql, args).fetchall()]


def log_tail(path, n=40, max_bytes=65536):
    """The last n non-empty lines of a log file (decoded leniently)."""
    try:
        with open(path, 'rb') as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - max_bytes))
            lines = fh.read().decode('utf-8', 'replace').splitlines()
    except (OSError, TypeError):
        return []
    return [x for x in lines if x.strip()][-n:] if n else []


def proc_json(p, tail=20):
    """The process shape in docs/api-v3.md § I."""
    if not p:
        return None
    out = {k: p.get(k) for k in ('id', 'run_id', 'wid', 'kind', 'state', 'pid', 'port', 'cwd', 'started_at', 'ended_at')}
    out['exit'] = p.get('exit')
    try:
        out['meta'] = json.loads(p.get('note') or '{}')
    except Exception:
        out['meta'] = {}
    out['log_tail'] = log_tail(p.get('log'), tail) if tail else []
    return out


def dev_json(p):
    """The workspace `dev` block from its latest dev process: {state, port, url, preview_url, error} — state none (never
    started) | starting (running, port not answering yet) | running | stopped (stopped by the user) | failed (exited
    on its own, lost, or never answered in time; error = the reason or the log's last line)."""
    if not p:
        return {'state': 'none', 'port': None, 'url': None, 'preview_url': None, 'error': None}
    st = p.get('state')
    try:
        note = json.loads(p.get('note') or '{}')
        note = note if isinstance(note, dict) else {}
    except Exception:
        note = {}
    host = note.get('host') or '127.0.0.1'
    url = (f"http://[{host}]:{p['port']}" if ':' in host else f"http://{host}:{p['port']}") if p.get('port') else None
    if st == 'running':
        state = 'running' if note.get('ready') else 'starting'
    elif st == 'stopped':
        state = 'stopped'
    else:
        state = 'failed'
    err = None
    if state == 'failed':
        lines = [x for x in log_tail(p.get('log'), 30) if not x.startswith('[agent-hub]')]
        err = note.get('error') or (lines[-1][:300] if lines else tr('The dev server exited (exit code {v0})', v0=p.get('exit')))
    ready = state == 'running'
    return {'state': state, 'port': p.get('port'), 'url': url if ready else None,
            'preview_url': (note.get('preview_url') or url) if ready else None, 'error': err, 'process_id': p['id']}


def run_dir(data_dir, run_id):
    return os.path.join(data_dir, 'runs', run_id)
