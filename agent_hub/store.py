"""SQLite store (WAL) at <data_dir>/hub.db. Schema versions by PRAGMA user_version.

Discovered data is a snapshot (rewritten every build). Manual fields live in their own columns / tables that a
snapshot write never touches, and they always win: membership locks, issue.column_manual, issue.archived_manual,
project.pinned, project.archived, project.title_manual.

One connection per thread (threading.local), busy_timeout 5 s.

v2 (phase 2): hand-made issues (created_by 'user', body, repo, title_manual, project_manual), hand-made projects
(source 'manual'), doc links, and the search tables (search_plain always; search_fts when the SQLite build has
FTS5 with the trigram tokenizer). Every manual write bumps config_kv 'write_gen', so a server that caches the board
notices writes made by another process (the CLI).

v4 (docs space, design D1): doc_found (docs discovered in place under config docs.roots; ids f_<hash of the real
path>, so a manual doc_link survives rediscovery), doc_touch (Write / Edit / Read tool calls on doc files, from Claude
transcripts and Codex apply_patch), transcript_scan (byte offset per transcript, so the scan is incremental), pr_link
(PRs a Claude session opened, with the time), and doc_fts when FTS5 + trigram exist. Written by agent_hub.doc_scan.

v5 (spaces, agent_hub.spaces): edit_file (files a transcript's Write / Edit / apply_patch calls changed, counted per
repo main checkout), session_edit (the same per board session key, rebuilt by every docs scan), issue_seq (per-space
task numbers, never renumbered), issue_space (current space of each task), issue.parent_manual (1 = parent_id was set
by hand, NULL included: a cleared parent stays cleared; else the parent comes from the spawn tree).

v6 (agent collaboration): hook_beat (latest Claude Code / Codex hook event per session), agent_claim (task or
requirement a session declares it works on, its own status line), project.theme (a requirement's big theme).

v7 (design H1, requirement hierarchy): issue.category / category_by (user | agent; agent_hub.categories),
issue.priority_by / tags_by (who set them: a user's choice is never overwritten by an agent), issue.estimate,
project.body / status / priority / eta (JSON {category: 'YYYY-MM-DD'}) / theme_manual (1 = the theme was set by
hand, agents no longer change it), project_seq (per-space requirement numbers: <SPACE>-R<n>, never renumbered).

v8 (no second copy of documents): doc.links (JSON {rel: {to, how: hard|soft}}: the links to originals
agent_hub.docs.add_file made in place of copies); doc_fts becomes a contentless FTS5 index (content='',
contentless_delete=1; SQLite >= 3.43) keyed by doc_fts_key (n = the FTS rowid, id = doc_found.id), so the text of a
found doc is stored nowhere: search snippets read the file. doc_found.text is no longer written; v8 sets it to NULL.
Without contentless_delete doc_fts keeps its own copy of the text (still once, not twice). The space comes back on
the next manual VACUUM (the hub keeps the database open, so the migration does not run one).

v3 (wave 3, track H): issue.priority / issue.parent_id, tag + issue_tag, relation (each link stored as two rows that
share `pair`, the second with the inverse type), run_request (MCP start_run waiting for the user's click) and
approval (permission prompts of runs). Reads and writes live in agent_hub/issue_meta.py and agent_hub/approvals.py.
"""
from __future__ import annotations

import json
import os
import secrets
import sqlite3
import threading
import time
import weakref

from .i18n import tr

SCHEMA = [
    # v1
    """
    CREATE TABLE IF NOT EXISTS project (
      id TEXT PRIMARY KEY, key TEXT, title TEXT, source TEXT, evidence TEXT, root_native_id TEXT,
      created_at REAL, last_seen_at REAL,
      pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, title_manual TEXT
    );
    CREATE TABLE IF NOT EXISTS issue (
      id TEXT PRIMARY KEY, key TEXT, title TEXT, project_id TEXT, type TEXT, column_derived TEXT,
      created_by TEXT NOT NULL DEFAULT 'auto', created_at REAL, last_at REAL, last_seen_at REAL,
      column_manual TEXT, archived_manual INTEGER
    );
    CREATE TABLE IF NOT EXISTS workspace (
      id TEXT PRIMARY KEY, issue_id TEXT, source TEXT NOT NULL, native_id TEXT NOT NULL,
      snapshot TEXT NOT NULL, first_seen REAL, last_seen REAL,
      UNIQUE (source, native_id)
    );
    CREATE TABLE IF NOT EXISTS membership (
      subject TEXT PRIMARY KEY, target TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', evidence TEXT,
      locked INTEGER NOT NULL DEFAULT 1, created_at REAL
    );
    CREATE TABLE IF NOT EXISTS pr_cache (url TEXT PRIMARY KEY, data TEXT, fetched_at REAL);
    CREATE TABLE IF NOT EXISTS event (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL, kind TEXT NOT NULL, ref TEXT, text TEXT,
      major INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0, dedupe TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS event_ts ON event(ts);
    CREATE TABLE IF NOT EXISTS doc (
      id TEXT PRIMARY KEY, title TEXT, kind TEXT, path TEXT, format TEXT, published_url TEXT,
      created_by TEXT, created_at REAL
    );
    CREATE TABLE IF NOT EXISTS config_kv (k TEXT PRIMARY KEY, v TEXT);
    """,
    # v2 (a function: the FTS table is optional)
    lambda db: _migrate_v2(db),
    # v3 (wave 3, track H): issue priority / parent, tags, relations, run requests, tool approvals
    lambda db: _migrate_v3(db),
    # v4 (docs space, design D1): docs found in place, tool calls that touched them, transcript scan offsets
    lambda db: _migrate_v4(db),
    # v5 (spaces): edited files per transcript / session, per-space task numbers, manual parent flag
    lambda db: _migrate_v5(db),
    # v6 (agent collaboration, agent_hub.collab): hook heartbeats, agent claims, requirement theme
    lambda db: _migrate_v6(db),
    # v7 (design H1): task category / estimate, who set priority and tags, requirement extras and numbers
    lambda db: _migrate_v7(db),
    # v8 (no second copy of documents): doc.links, doc_fts without stored text, doc_found.text emptied
    lambda db: _migrate_v8(db),
    # v9: an agent's own progress on its task ("60" percent or "3/5" steps), shown on the card
    lambda db: _add_col(db, 'agent_claim', 'progress', 'TEXT'),
    # v10: who named a task ('user' typed it, 'agent' named a task created without a title); the agent never
    # overwrites a title the user typed
    lambda db: _add_col(db, 'issue', 'title_by', 'TEXT'),
    # v11: who named a requirement ('user' by hand, 'agent' for one the board grouped without a name of its own)
    lambda db: _add_col(db, 'project', 'title_by', 'TEXT'),
    # v12: hook beats keep the last tool, the session's first prompt excerpt (a title for a conversation the app has
    # not named yet) and when the end-of-turn nudge was sent (the hub files a task itself 10 minutes later)
    lambda db: [_add_col(db, 'hook_beat', c, t) for c, t in (('tool', 'TEXT'), ('first_excerpt', 'TEXT'),
                                                              ('nudged_at', 'REAL'))],
    # v13: what an event is about beyond its text (JSON: the PR, the failed checks, who started, what it waits for),
    # for the Timeline (agent_hub.timeline)
    lambda db: _add_col(db, 'event', 'data', 'TEXT'),
]


def _add_col(db, table, col, typ):
    try:
        db.execute(f'ALTER TABLE {table} ADD COLUMN {col} {typ}')
    except sqlite3.OperationalError as e:
        if 'duplicate column' not in str(e):
            raise
V2_SQL = """
    ALTER TABLE issue ADD COLUMN body TEXT;
    ALTER TABLE issue ADD COLUMN repo TEXT;
    ALTER TABLE issue ADD COLUMN title_manual TEXT;
    ALTER TABLE issue ADD COLUMN project_manual TEXT;
    ALTER TABLE project ADD COLUMN key_manual TEXT;
    CREATE TABLE IF NOT EXISTS doc_link (
      doc_id TEXT NOT NULL, target TEXT NOT NULL, created_at REAL, PRIMARY KEY (doc_id, target)
    );
    CREATE INDEX IF NOT EXISTS doc_link_target ON doc_link(target);
    CREATE TABLE IF NOT EXISTS search_plain (kind TEXT, id TEXT, title TEXT, sub TEXT, body TEXT, href TEXT, prio INTEGER);
"""
FTS_SQL = ("CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(kind UNINDEXED, id UNINDEXED, title, sub, body, "
           "href UNINDEXED, prio UNINDEXED, tokenize='trigram')")


def _migrate_v2(db):
    for stmt in [x for x in V2_SQL.split(';') if x.strip()]:
        try:
            db.execute(stmt)
        except sqlite3.OperationalError as e:        # idempotent: a column added by an earlier partial run
            if 'duplicate column' not in str(e):
                raise
    try:
        db.execute('SAVEPOINT fts')
        db.execute(FTS_SQL)
        db.execute('RELEASE fts')
    except sqlite3.OperationalError:      # no FTS5 or no trigram tokenizer: search falls back to LIKE
        db.execute('ROLLBACK TO fts')
        db.execute('RELEASE fts')


V3_SQL = """
    ALTER TABLE issue ADD COLUMN priority TEXT;
    ALTER TABLE issue ADD COLUMN parent_id TEXT;
    CREATE INDEX IF NOT EXISTS issue_parent ON issue(parent_id);
    CREATE TABLE IF NOT EXISTS tag (
      id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, color TEXT, created_at REAL
    );
    CREATE TABLE IF NOT EXISTS issue_tag (
      issue_id TEXT NOT NULL, tag_id TEXT NOT NULL, created_at REAL, PRIMARY KEY (issue_id, tag_id)
    );
    CREATE INDEX IF NOT EXISTS issue_tag_tag ON issue_tag(tag_id);
    CREATE TABLE IF NOT EXISTS relation (
      id TEXT PRIMARY KEY, issue_id TEXT NOT NULL, related_id TEXT NOT NULL, type TEXT NOT NULL,
      pair TEXT NOT NULL, created_at REAL, UNIQUE (issue_id, related_id, type)
    );
    CREATE INDEX IF NOT EXISTS relation_pair ON relation(pair);
    CREATE TABLE IF NOT EXISTS run_request (
      id TEXT PRIMARY KEY, issue_id TEXT NOT NULL, profile TEXT, budget_usd REAL, note TEXT, requested_by TEXT,
      state TEXT NOT NULL DEFAULT 'pending', run_id TEXT, error TEXT, created_at REAL, decided_at REAL
    );
    CREATE TABLE IF NOT EXISTS approval (
      id TEXT PRIMARY KEY, run_id TEXT, tool TEXT NOT NULL, input_json TEXT, summary TEXT, tool_use_id TEXT,
      requested_by TEXT, state TEXT NOT NULL DEFAULT 'pending', remember INTEGER NOT NULL DEFAULT 0, message TEXT,
      created_at REAL, decided_at REAL
    );
    CREATE INDEX IF NOT EXISTS approval_state ON approval(state);
    CREATE INDEX IF NOT EXISTS approval_run ON approval(run_id, tool)
"""


def _migrate_v3(db):
    for stmt in [x for x in V3_SQL.split(';') if x.strip()]:
        try:
            db.execute(stmt)
        except sqlite3.OperationalError as e:        # idempotent: a column added by an earlier partial run
            if 'duplicate column' not in str(e):
                raise


V4_SQL = """
    CREATE TABLE IF NOT EXISTS doc_found (
      id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, root TEXT, rel TEXT, title TEXT, type TEXT, fmt TEXT,
      size INTEGER, mtime REAL, hash TEXT, repo TEXT, keys TEXT, text TEXT, dup_of TEXT,
      first_seen REAL, last_seen REAL,
      author_session TEXT, author_source TEXT, author_title TEXT, author_model TEXT, author_ts REAL,
      writers TEXT, readers TEXT, fts_sig TEXT
    );
    CREATE INDEX IF NOT EXISTS doc_found_hash ON doc_found(hash);
    CREATE TABLE IF NOT EXISTS doc_touch (
      path TEXT NOT NULL, session TEXT NOT NULL, op TEXT NOT NULL, first_ts REAL, last_ts REAL, model TEXT,
      PRIMARY KEY (path, session, op)
    );
    CREATE TABLE IF NOT EXISTS transcript_scan (
      file TEXT PRIMARY KEY, size INTEGER, mtime REAL, offset INTEGER, meta TEXT
    );
    CREATE TABLE IF NOT EXISTS pr_link (url TEXT NOT NULL, session TEXT NOT NULL, ts REAL, PRIMARY KEY (url, session))
"""
DOC_FTS_SQL = ("CREATE VIRTUAL TABLE IF NOT EXISTS doc_fts USING fts5(id UNINDEXED, title, sub, body, "
               "tokenize='trigram')")


def _migrate_v4(db):
    for stmt in [x for x in V4_SQL.split(';') if x.strip()]:
        db.execute(stmt)
    try:
        db.execute('SAVEPOINT dfts')
        db.execute(DOC_FTS_SQL)
        db.execute('RELEASE dfts')
    except sqlite3.OperationalError:      # no FTS5 / trigram: doc search falls back to LIKE over doc_found.text
        db.execute('ROLLBACK TO dfts')
        db.execute('RELEASE dfts')


V5_SQL = """
    CREATE TABLE IF NOT EXISTS edit_file (
      file TEXT NOT NULL, session TEXT NOT NULL, repo TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, last_ts REAL,
      PRIMARY KEY (file, session, repo)
    );
    CREATE INDEX IF NOT EXISTS edit_file_session ON edit_file(session);
    CREATE TABLE IF NOT EXISTS session_edit (
      key TEXT NOT NULL, repo TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, last_ts REAL, PRIMARY KEY (key, repo)
    );
    CREATE TABLE IF NOT EXISTS issue_seq (
      issue_id TEXT NOT NULL, space TEXT NOT NULL, seq INTEGER NOT NULL, created_at REAL,
      PRIMARY KEY (issue_id, space), UNIQUE (space, seq)
    );
    CREATE TABLE IF NOT EXISTS issue_space (issue_id TEXT PRIMARY KEY, space TEXT NOT NULL, since REAL);
    ALTER TABLE issue ADD COLUMN parent_manual INTEGER;
    UPDATE issue SET parent_manual=1 WHERE parent_id IS NOT NULL;
    DELETE FROM transcript_scan
"""


def _migrate_v5(db):
    """Every transcript is read once more from the start (transcript_scan emptied) so edit_file gets the edits of
    the past; doc_touch and pr_link upserts are idempotent. A parent set before v5 was set by hand."""
    for stmt in [x for x in V5_SQL.split(';') if x.strip()]:
        try:
            db.execute(stmt)
        except sqlite3.OperationalError as e:        # idempotent: a column added by an earlier partial run
            if 'duplicate column' not in str(e):
                raise


V6_SQL = """
    CREATE TABLE IF NOT EXISTS hook_beat (
      session TEXT PRIMARY KEY, agent TEXT NOT NULL, event TEXT NOT NULL, state TEXT, needs TEXT, cwd TEXT,
      transcript TEXT, model TEXT, ts REAL NOT NULL, first_ts REAL, n INTEGER NOT NULL DEFAULT 0,
      prompt_hash TEXT, prompt_excerpt TEXT, told TEXT
    );
    CREATE TABLE IF NOT EXISTS agent_claim (
      session TEXT PRIMARY KEY, agent TEXT, issue_id TEXT, project_id TEXT, text TEXT, state TEXT,
      claimed_at REAL, updated_at REAL, forced INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS agent_claim_issue ON agent_claim(issue_id);
    ALTER TABLE project ADD COLUMN theme TEXT
"""


def _migrate_v6(db):
    """hook_beat: the latest hook event per agent session (agent_hub.hooks); agent_claim: what a session says it
    works on (agent_hub.collab); project.theme: the requirement's broad theme, set by link_requirement."""
    for stmt in [x for x in V6_SQL.split(';') if x.strip()]:
        try:
            db.execute(stmt)
        except sqlite3.OperationalError as e:
            if 'duplicate column' not in str(e):
                raise


V7_SQL = """
    ALTER TABLE issue ADD COLUMN category TEXT;
    ALTER TABLE issue ADD COLUMN category_by TEXT;
    ALTER TABLE issue ADD COLUMN priority_by TEXT;
    ALTER TABLE issue ADD COLUMN tags_by TEXT;
    ALTER TABLE issue ADD COLUMN estimate REAL;
    ALTER TABLE project ADD COLUMN body TEXT;
    ALTER TABLE project ADD COLUMN status TEXT;
    ALTER TABLE project ADD COLUMN priority TEXT;
    ALTER TABLE project ADD COLUMN eta TEXT;
    ALTER TABLE project ADD COLUMN theme_manual INTEGER;
    UPDATE issue SET priority_by='user' WHERE priority IS NOT NULL;
    UPDATE issue SET tags_by='user' WHERE id IN (SELECT issue_id FROM issue_tag);
    CREATE TABLE IF NOT EXISTS project_seq (
      project_id TEXT NOT NULL, space TEXT NOT NULL, seq INTEGER NOT NULL, created_at REAL,
      PRIMARY KEY (project_id, space), UNIQUE (space, seq)
    )
"""


def _migrate_v7(db):
    """Priorities and tags set before v7 were set by hand (the panel) or by an agent through update_issue: both
    count as the user's, so no agent overwrites them."""
    for stmt in [x for x in V7_SQL.split(';') if x.strip()]:
        try:
            db.execute(stmt)
        except sqlite3.OperationalError as e:
            if 'duplicate column' not in str(e):
                raise


def doc_fts_sql(name='doc_fts', contentless=True):
    opts = ", content='', contentless_delete=1" if contentless else ''
    return f"CREATE VIRTUAL TABLE {name} USING fts5(title, sub, body, tokenize='trigram'{opts})"


def _create_doc_fts(db, name):
    """Contentless when this SQLite has contentless_delete, else a normal FTS5 table. False when FTS5 / trigram is
    missing (search then reads the files, agent_hub.search)."""
    for contentless in (True, False):
        try:
            db.execute('SAVEPOINT dfts8')
            db.execute(doc_fts_sql(name, contentless))
            db.execute('RELEASE dfts8')
            return True
        except sqlite3.OperationalError:
            db.execute('ROLLBACK TO dfts8')
            db.execute('RELEASE dfts8')
    return False


def doc_fts_is_v8(db):
    r = db.execute("SELECT sql FROM sqlite_master WHERE name='doc_fts'").fetchone()
    return bool(r) and 'id UNINDEXED' not in r[0]


def _migrate_v8(db):
    """Idempotent: each step checks what is already there. The old doc_fts (id + stored text) is copied into the new
    index (keys in doc_fts_key) so search keeps working without reading a file; then doc_found.text is emptied."""
    try:
        db.execute('ALTER TABLE doc ADD COLUMN links TEXT')
    except sqlite3.OperationalError as e:
        if 'duplicate column' not in str(e):
            raise
    db.execute('CREATE TABLE IF NOT EXISTS doc_fts_key (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE)')
    old = db.execute("SELECT 1 FROM sqlite_master WHERE name='doc_fts'").fetchone() is not None
    if not (old and doc_fts_is_v8(db)):
        rows = []
        if old:                     # held in memory (~10 MB of text) so the old pages are freed before the new
            rows = db.execute('SELECT id, title, sub, body FROM doc_fts').fetchall()   # index is written
            db.execute('DROP TABLE doc_fts')
        if _create_doc_fts(db, 'doc_fts'):
            db.execute('DELETE FROM doc_fts_key')
            for r in rows:
                k = db.execute('INSERT OR IGNORE INTO doc_fts_key(id) VALUES (?)', (r[0],)).lastrowid
                if k:
                    db.execute('INSERT INTO doc_fts(rowid, title, sub, body) VALUES (?,?,?,?)', (k, r[1], r[2], r[3]))
            if not old:             # no index before: the next docs scan fills it from the files
                db.execute('UPDATE doc_found SET fts_sig=NULL')
        else:                       # FTS5 / trigram went missing: search reads the files (agent_hub.search)
            db.execute('UPDATE doc_found SET fts_sig=NULL')
    db.execute('UPDATE doc_found SET text=NULL WHERE text IS NOT NULL')


def _ensure_wal(c, wait_s=5.0):
    """Switch to WAL once. Changing the journal mode does not wait on busy_timeout, so a second connection
    opening a fresh database at the same moment would get 'database is locked': retry for a few seconds."""
    import time as _t
    end = _t.time() + wait_s
    while True:
        try:
            if c.execute('PRAGMA journal_mode').fetchone()[0].lower() != 'wal':
                c.execute('PRAGMA journal_mode=WAL')
            return
        except sqlite3.OperationalError as e:
            if 'locked' not in str(e) or _t.time() > end:
                raise
            _t.sleep(0.05)


def _json_dict(v):
    try:
        d = json.loads(v) if v else {}
    except ValueError:
        return {}
    return d if isinstance(d, dict) else {}


def new_id(prefix):
    return prefix + secrets.token_hex(4)


class Missing(LookupError):
    """A write named an issue / project / doc / session the store does not know. str(e) is Chinese."""

# what the board payload carries (the bell, the banner) and the sidebar's last 24 hours count
BOARD_EVENT_KINDS = ('needs_attention', 'run_failed', 'run_done', 'ci_red', 'pr_ready', 'major', 'ai_filed')
# recorded for the Timeline only (agent_hub.timeline.record)
TIMELINE_EVENT_KINDS = ('merged', 'review', 'done', 'start', 'progress')
EVENT_KINDS = BOARD_EVENT_KINDS + TIMELINE_EVENT_KINDS
_BOARD_KINDS_SQL = "kind IN ('" + "','".join(BOARD_EVENT_KINDS) + "')"


def shown_kind(kind, dedupe):
    """The kind an event is read back with. The board's snapshot diff records a conversation ending a turn as
    'run_done' (dedupe "done|<session>|<time>"), the same kind as a hub run that finished (dedupe "run|…"). They are
    told apart here, for rows already stored too: a turn ending reads 'turn_done' (the bell lists it under Other and
    does not count it); a finished run stays 'run_done'."""
    return 'turn_done' if kind == 'run_done' and (dedupe or '').startswith('done|') else kind


_instances: 'weakref.WeakSet[Store]' = weakref.WeakSet()


def close_thread():
    """Close the calling thread's connection of every Store (call it when a request thread is done).

    A sqlite3 connection sits in a reference cycle with its statement cache, so one that is not closed lingers until
    the cyclic GC runs; 100 parallel board requests once left 122 open hub.db handles."""
    for st in list(_instances):
        try:
            st.close()
        except Exception:
            pass


class Store:
    def __init__(self, path):
        self.path = path
        self._local = threading.local()
        _instances.add(self)
        d = os.path.dirname(path)
        if d:
            os.makedirs(d, exist_ok=True)
        self.migrate()

    # -------------------------------------------------------------- plumbing
    @property
    def db(self) -> sqlite3.Connection:
        c = getattr(self._local, 'conn', None)
        if c is None:
            c = sqlite3.connect(self.path, timeout=5, isolation_level=None, check_same_thread=True)
            c.row_factory = sqlite3.Row
            c.execute('PRAGMA busy_timeout=5000')
            _ensure_wal(c)
            c.execute('PRAGMA foreign_keys=ON')
            self._local.conn = c
        return c

    def close(self):
        c = getattr(self._local, 'conn', None)
        if c is not None:
            c.close()
            self._local.conn = None

    def migrate(self):
        db = self.db
        v = db.execute('PRAGMA user_version').fetchone()[0]
        for i in range(v, len(SCHEMA)):
            db.execute('BEGIN IMMEDIATE')
            # another thread or process may have migrated while we waited for the write lock
            if db.execute('PRAGMA user_version').fetchone()[0] > i:
                db.execute('COMMIT')
                continue
            try:
                if callable(SCHEMA[i]):
                    SCHEMA[i](db)
                else:
                    for stmt in [s for s in SCHEMA[i].split(';') if s.strip()]:
                        db.execute(stmt)
                db.execute(f'PRAGMA user_version={i + 1}')
                db.execute('COMMIT')
            except Exception:
                db.execute('ROLLBACK')
                raise

    def version(self) -> int:
        return self.db.execute('PRAGMA user_version').fetchone()[0]

    def tx(self):
        return _Tx(self.db)

    # -------------------------------------------------------------- manual fields
    def write_gen(self) -> int:
        """Counter bumped by every manual write (any process). The server's board cache compares it."""
        r = self.db.execute("SELECT v FROM config_kv WHERE k='write_gen'").fetchone()
        try:
            return int(r['v']) if r else 0
        except (TypeError, ValueError):
            return 0

    def _bump(self):
        self.db.execute("INSERT INTO config_kv(k, v) VALUES ('write_gen', '1') ON CONFLICT(k) DO UPDATE SET "
                        "v=CAST(CAST(config_kv.v AS INTEGER) + 1 AS TEXT)")

    def memberships(self) -> dict:
        """{session key: {'target','evidence','locked'}} for locked memberships."""
        rows = self.db.execute('SELECT subject, target, evidence, locked FROM membership WHERE locked=1').fetchall()
        out = {}
        for r in rows:
            s = r['subject']
            if s.startswith('session:'):
                out[s[8:]] = {'target': r['target'], 'evidence': r['evidence'] or tr('filed by hand'), 'locked': True}
        return out

    def lock_membership(self, session_key, target, evidence=None):
        self.db.execute('INSERT INTO membership(subject, target, source, evidence, locked, created_at) '
                        'VALUES (?,?,?,?,1,?) ON CONFLICT(subject) DO UPDATE SET target=excluded.target, '
                        'evidence=excluded.evidence, locked=1', ('session:' + session_key, target, 'manual',
                                                                  evidence or tr('filed by hand'), time.time()))
        self._bump()

    def release_membership(self, session_key):
        self.db.execute('DELETE FROM membership WHERE subject=?', ('session:' + session_key,))
        self._bump()

    def set_column(self, issue_id, column):
        """column None releases the manual column."""
        self._ensure_issue(issue_id)
        self.db.execute('UPDATE issue SET column_manual=? WHERE id=?', (column, issue_id))
        self._bump()

    def set_issue_archived(self, issue_id, archived):
        self._ensure_issue(issue_id)
        self.db.execute('UPDATE issue SET archived_manual=? WHERE id=?', (None if archived is None else int(bool(archived)), issue_id))
        self._bump()

    def set_project(self, project_id, pinned=None, archived=None, title=None):
        self.db.execute('INSERT OR IGNORE INTO project(id, created_at) VALUES (?,?)', (project_id, time.time()))
        if pinned is not None:
            self.db.execute('UPDATE project SET pinned=? WHERE id=?', (int(bool(pinned)), project_id))
            # a pin set by hand also keeps it from being archived automatically (a new requirement is pinned by the hub
            # itself, which says nothing about how long it should stay)
            self.db.execute('UPDATE project SET archived=? WHERE id=? AND archived=?',
                            ((2, project_id, 0) if pinned else (0, project_id, 2)))
        if archived is not None:
            # 0 never touched, 1 archived by hand, 2 kept by hand (never archived automatically)
            self.db.execute('UPDATE project SET archived=? WHERE id=?', (1 if archived else 2, project_id))
        if title is not None:
            self.db.execute('UPDATE project SET title_manual=?, title_by=? WHERE id=?',
                            (title or None, 'user' if title else None, project_id))
        self._bump()

    def _ensure_issue(self, issue_id):
        self.db.execute('INSERT OR IGNORE INTO issue(id, created_at) VALUES (?,?)', (issue_id, time.time()))

    def issue_manual(self) -> dict:
        rows = self.db.execute('SELECT id, title, column_manual, archived_manual, created_at, created_by, body, repo, '
                               'title_manual, project_manual, last_at FROM issue').fetchall()
        return {r['id']: {'column': r['column_manual'], 'archived': r['archived_manual'], 'created_at': r['created_at'],
                          'created_by': r['created_by'] or 'auto', 'body': r['body'] or '', 'repo': r['repo'] or '',
                          'title': r['title_manual'], 'auto_title': r['title'] or '',
                          'project': r['project_manual'], 'last_at': r['last_at'] or 0} for r in rows}

    def project_manual(self) -> dict:
        rows = self.db.execute('SELECT id, key, title, source, pinned, archived, title_manual, title_by, key_manual, '
                               'created_at, theme, theme_manual, body, status, priority, eta FROM project').fetchall()
        return {r['id']: {'pinned': bool(r['pinned']), 'archived': r['archived'] == 1, 'kept': r['archived'] == 2,
                          'title': r['title_manual'],
                          'created_at': r['created_at'], 'source': r['source'] or '', 'key': r['key_manual'] or r['key'] or '',
                          'auto_title': r['title'] or '', 'title_by': r['title_by'] or None, 'theme': r['theme'] or None,
                          'theme_manual': bool(r['theme_manual']), 'body': r['body'] or '', 'status': r['status'] or None,
                          'priority': r['priority'] or None, 'eta': _json_dict(r['eta'])} for r in rows}

    def has_issue(self, issue_id) -> bool:
        return self.db.execute('SELECT 1 FROM issue WHERE id=?', (issue_id,)).fetchone() is not None

    def has_project(self, project_id) -> bool:
        return self.db.execute('SELECT 1 FROM project WHERE id=?', (project_id,)).fetchone() is not None

    def has_session(self, session_key) -> bool:
        src, _, nid = (session_key or '').partition(':')
        return bool(nid) and self.db.execute('SELECT 1 FROM workspace WHERE source=? AND native_id=?',
                                             (src, nid)).fetchone() is not None

    def issue_row(self, issue_id):
        r = self.db.execute('SELECT * FROM issue WHERE id=?', (issue_id,)).fetchone()
        return dict(r) if r else None

    # -------------------------------------------------------------- hand-made issues and projects (phase 2)
    def create_issue(self, title, body=None, project_id=None, repo=None, now=None):
        """A hand-made issue: created_by 'user', no sessions yet (column todo until one joins). Returns its id. An
        empty title is allowed: the task shows as Untitled until its agent names it (agent_hub.hierarchy.agent_meta)."""
        title = (title or '').strip()
        if project_id and not self.has_project(project_id):
            raise Missing(tr('No such requirement: {project_id}', project_id=project_id))
        now = now or time.time()
        iid = new_id('i_u')
        self.db.execute('INSERT INTO issue(id, key, title, title_manual, title_by, body, repo, project_id, project_manual, '
                        "type, column_derived, created_by, created_at, last_at, last_seen_at) "
                        "VALUES (?,?,?,?,?,?,?,?,?,?,?,'user',?,?,?)",
                        (iid, '', title, title or None, 'user' if title else None, body or '', repo or '',
                         project_id or None, project_id or '', 'task', 'todo', now, now, now))
        self._bump()
        return iid

    def update_issue(self, issue_id, **fields):
        """Any of title / body / column / archived / repo. A key that is absent is left alone; None releases
        (title None = back to the discovered title; column None = derived column; archived None = automatic)."""
        row = self.issue_row(issue_id)
        if not row:
            raise Missing(tr('No such task: {issue_id}', issue_id=issue_id))
        user = (row.get('created_by') or 'auto') == 'user'
        with self.tx() as db:
            if 'title' in fields:
                t = (fields['title'] or '').strip() or None
                if t is None and user:
                    raise ValueError(tr('The task title cannot be empty'))
                db.execute('UPDATE issue SET title_manual=?, title_by=? WHERE id=?',
                           (t, 'user' if t else None, issue_id))
                if user:
                    db.execute('UPDATE issue SET title=? WHERE id=?', (t, issue_id))
            if 'body' in fields:
                db.execute('UPDATE issue SET body=? WHERE id=?', (fields['body'] or '', issue_id))
            if 'repo' in fields:
                db.execute('UPDATE issue SET repo=? WHERE id=?', (fields['repo'] or '', issue_id))
            if 'column' in fields:
                db.execute('UPDATE issue SET column_manual=? WHERE id=?', (fields['column'], issue_id))
            if 'archived' in fields:
                a = fields['archived']
                db.execute('UPDATE issue SET archived_manual=? WHERE id=?', (None if a is None else int(bool(a)), issue_id))
        self._bump()

    def issue_members(self, issue_id) -> list:
        """Session keys placed in the issue at the last build."""
        rows = self.db.execute('SELECT source, native_id FROM workspace WHERE issue_id=?', (issue_id,)).fetchall()
        return [f"{r['source']}:{r['native_id']}" for r in rows]

    def set_issue_project(self, issue_id, project_id):
        """project_id: a project id, 'inbox' (back to Unsorted) or None (release). Every member session is locked to the
        issue so the issue keeps its sessions together; the issue remembers the project (project_manual: '' = inbox).
        None on a discovered issue releases those locks; on a hand-made issue it only clears the project."""
        row = self.issue_row(issue_id)
        if not row:
            raise Missing(tr('No such task: {issue_id}', issue_id=issue_id))
        if project_id not in (None, 'inbox') and not self.has_project(project_id):
            raise Missing(tr('No such requirement: {project_id}', project_id=project_id))
        user = (row.get('created_by') or 'auto') == 'user'
        members = self.issue_members(issue_id)
        now = time.time()
        with self.tx() as db:
            if project_id is None:
                db.execute('UPDATE issue SET project_manual=? WHERE id=?', ('' if user else None, issue_id))
                if not user:
                    for k in members:
                        db.execute("DELETE FROM membership WHERE subject=? AND target=?", ('session:' + k, 'issue:' + issue_id))
            else:
                pid = '' if project_id == 'inbox' else project_id
                db.execute('UPDATE issue SET project_manual=?, project_id=? WHERE id=?', (pid, pid or None, issue_id))
                ev = tr('moved back to Unsorted by hand') if not pid else tr('filed under the requirement by hand')
                for k in members:
                    db.execute('INSERT INTO membership(subject, target, source, evidence, locked, created_at) '
                               "VALUES (?,?,'manual',?,1,?) ON CONFLICT(subject) DO UPDATE SET target=excluded.target, "
                               'evidence=excluded.evidence, locked=1', ('session:' + k, 'issue:' + issue_id, ev, now))
        self._bump()

    def issue_seeds(self) -> dict:
        """{issue id: {'project_id', 'title', 'set_project'}} for hand-made issues and issues with a manual project or
        title: the grouper places locked sessions into them."""
        rows = self.db.execute("SELECT id, title, title_manual, project_manual, created_by FROM issue WHERE "
                               "created_by='user' OR project_manual IS NOT NULL OR title_manual IS NOT NULL").fetchall()
        return {r['id']: {'project_id': r['project_manual'] or None,
                          'title': r['title_manual'] or (r['title'] if r['created_by'] == 'user' else '') or '',
                          'set_project': r['project_manual'] is not None, 'user': r['created_by'] == 'user'}
                for r in rows}

    def create_project(self, title, key=None, now=None):
        """A hand-made requirement, pinned. With a key it is p_<KEY> (joins the auto ticket project of that key)."""
        title = (title or '').strip()
        if not title:
            raise ValueError(tr('The requirement title cannot be empty'))
        key = (key or '').strip()
        now = now or time.time()
        pid = ('p_' + key.upper()) if key else new_id('p_u')
        with self.tx() as db:
            db.execute("INSERT INTO project(id, key, title, source, evidence, created_at, last_seen_at) VALUES "
                       "(?,?,?,'manual',?,?,?) ON CONFLICT(id) DO NOTHING", (pid, key.upper(), title, tr('created by hand'), now, now))
            db.execute('UPDATE project SET pinned=1, archived=0, title_manual=?, key_manual=? WHERE id=?',
                       (title, key.upper() or None, pid))
        self._bump()
        return pid

    # -------------------------------------------------------------- docs
    def add_doc(self, doc_id, title, kind, path, fmt, created_by='user', now=None, links=None):
        self.db.execute('INSERT INTO doc(id, title, kind, path, format, created_by, created_at, links) '
                        'VALUES (?,?,?,?,?,?,?,?)',
                        (doc_id, title, kind, path, fmt, created_by, now or time.time(),
                         json.dumps(links, ensure_ascii=False) if links else None))
        self._bump()

    def doc(self, doc_id):
        r = self.db.execute('SELECT id, title, kind, path, format, created_by, created_at FROM doc WHERE id=?',
                            (doc_id,)).fetchone()
        return dict(r) if r else None

    def doc_file_links(self, doc_id) -> dict:
        """{rel: {to, how}}: the links to originals agent_hub.docs.add_file made for this doc ({} for older docs)."""
        r = self.db.execute('SELECT links FROM doc WHERE id=?', (doc_id,)).fetchone()
        try:
            v = json.loads(r[0]) if r and r[0] else {}
        except ValueError:
            return {}
        return v if isinstance(v, dict) else {}

    def delete_doc(self, doc_id):
        with self.tx() as db:
            db.execute('DELETE FROM doc_link WHERE doc_id=?', (doc_id,))
            db.execute('DELETE FROM doc WHERE id=?', (doc_id,))
        self._bump()

    def docs(self) -> list:
        rows = self.db.execute('SELECT id, title, kind, path, format, created_by, created_at FROM doc '
                               'ORDER BY created_at DESC').fetchall()
        return [dict(r) for r in rows]

    def link_doc(self, doc_id, target):
        if not self.doc(doc_id):
            raise Missing(tr('No such doc: {doc_id}', doc_id=doc_id))
        self.db.execute('INSERT OR IGNORE INTO doc_link(doc_id, target, created_at) VALUES (?,?,?)',
                        (doc_id, target, time.time()))
        self._bump()

    def unlink_doc(self, doc_id, target=None):
        """target None removes every link of the doc."""
        if target is None:
            self.db.execute('DELETE FROM doc_link WHERE doc_id=?', (doc_id,))
        else:
            self.db.execute('DELETE FROM doc_link WHERE doc_id=? AND target=?', (doc_id, target))
        self._bump()

    def doc_links(self, doc_id=None) -> list:
        if doc_id:
            rows = self.db.execute('SELECT doc_id, target, created_at FROM doc_link WHERE doc_id=? ORDER BY created_at',
                                   (doc_id,)).fetchall()
        else:
            rows = self.db.execute('SELECT doc_id, target, created_at FROM doc_link ORDER BY created_at').fetchall()
        return [dict(r) for r in rows]

    def found_doc(self, doc_id):
        r = self.db.execute('SELECT * FROM doc_found WHERE id=?', (doc_id,)).fetchone()
        return dict(r) if r else None

    def link_found_doc(self, doc_id, target):
        """A discovered doc belongs to one place: the new manual link replaces the old one. target 'inbox' pins it
        to Unsorted."""
        if not self.found_doc(doc_id):
            raise Missing(tr('No such doc: {doc_id}', doc_id=doc_id))
        with self.tx() as db:
            db.execute('DELETE FROM doc_link WHERE doc_id=?', (doc_id,))
            db.execute('INSERT INTO doc_link(doc_id, target, created_at) VALUES (?,?,?)', (doc_id, target, time.time()))
        self._bump()

    def docs_count(self) -> int:
        """Docs the Docs page lists: discovered ones (duplicates folded) plus copied ones."""
        n = self.db.execute('SELECT COUNT(*) FROM doc_found WHERE dup_of IS NULL').fetchone()[0]
        return int(n) + int(self.db.execute('SELECT COUNT(*) FROM doc').fetchone()[0])

    def docs_for(self, target) -> list:
        rows = self.db.execute('SELECT d.id, d.title, d.kind, d.path, d.format, d.created_at FROM doc d JOIN doc_link l '
                               'ON l.doc_id=d.id WHERE l.target=? ORDER BY d.created_at', (target,)).fetchall()
        return [dict(r) for r in rows]

    # -------------------------------------------------------------- snapshot
    def workspaces(self) -> dict:
        rows = self.db.execute('SELECT id, issue_id, source, native_id, snapshot, first_seen, last_seen FROM workspace').fetchall()
        out = {}
        for r in rows:
            try:
                snap = json.loads(r['snapshot'])
            except Exception:
                snap = {}
            out[f"{r['source']}:{r['native_id']}"] = {'id': r['id'], 'issue_id': r['issue_id'], 'snapshot': snap,
                                                      'first_seen': r['first_seen'], 'last_seen': r['last_seen']}
        return out

    def save_snapshot(self, projects, issues, workspaces, now=None):
        """projects: [{id,key,title,source,evidence,root}], issues: [{id,key,title,project_id,type,column,last_at}],
        workspaces: [{id,issue_id,source,native_id,snapshot(dict)}]. Manual columns are never written here."""
        now = now or time.time()
        with self.tx() as db:
            for p in projects:
                db.execute('INSERT INTO project(id, key, title, source, evidence, root_native_id, created_at, last_seen_at) '
                           # a requirement grouped without a name of its own (title '') keeps the title an older
                           # build stored, until an agent or the user names it
                           'VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET key=excluded.key, '
                           "title=CASE WHEN excluded.title='' THEN project.title ELSE excluded.title END, "
                           'source=excluded.source, evidence=excluded.evidence, root_native_id=excluded.root_native_id, '
                           'last_seen_at=excluded.last_seen_at',
                           (p['id'], p.get('key') or '', p.get('title') or '', p.get('source') or '', p.get('evidence') or '',
                            p.get('root') or '', now, now))
            for i in issues:
                db.execute('INSERT INTO issue(id, key, title, project_id, type, column_derived, created_at, last_at, last_seen_at) '
                           'VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET key=excluded.key, title=excluded.title, '
                           'project_id=excluded.project_id, type=excluded.type, column_derived=excluded.column_derived, '
                           'last_at=excluded.last_at, last_seen_at=excluded.last_seen_at, '
                           'created_at=COALESCE(issue.created_at, excluded.created_at)',
                           (i['id'], i.get('key') or '', i.get('title') or '', i.get('project_id'), i.get('type') or 'task',
                            i.get('column') or '', now, i.get('last_at') or 0, now))
            for w in workspaces:
                db.execute('INSERT INTO workspace(id, issue_id, source, native_id, snapshot, first_seen, last_seen) '
                           'VALUES (?,?,?,?,?,?,?) ON CONFLICT(source, native_id) DO UPDATE SET id=excluded.id, '
                           'issue_id=excluded.issue_id, snapshot=excluded.snapshot, last_seen=excluded.last_seen',
                           (w['id'], w.get('issue_id'), w['source'], w['native_id'],
                            json.dumps(w.get('snapshot') or {}, ensure_ascii=False), now, now))

    # -------------------------------------------------------------- PR cache
    def pr_get(self, url):
        r = self.db.execute('SELECT data, fetched_at FROM pr_cache WHERE url=?', (url,)).fetchone()
        if not r:
            return None, 0.0
        try:
            return json.loads(r['data']) if r['data'] else None, r['fetched_at'] or 0.0
        except Exception:
            return None, 0.0

    def pr_put(self, url, data, fetched_at=None):
        self.db.execute('INSERT INTO pr_cache(url, data, fetched_at) VALUES (?,?,?) ON CONFLICT(url) DO UPDATE SET '
                        'data=excluded.data, fetched_at=excluded.fetched_at',
                        (url, json.dumps(data, ensure_ascii=False) if data is not None else None, fetched_at or time.time()))

    # -------------------------------------------------------------- events
    def add_event(self, kind, ref, text, major=False, dedupe=None, ts=None, data=None):
        """Returns the new id, or None when the dedupe key was already recorded or the kind is not allowed."""
        if kind not in EVENT_KINDS:
            return None
        cur = self.db.execute('INSERT OR IGNORE INTO event(ts, kind, ref, text, major, dedupe, data) VALUES (?,?,?,?,?,?,?)',
                              (ts or time.time(), kind, ref, text, int(bool(major)), dedupe,
                               json.dumps(data, ensure_ascii=False) if data else None))
        return cur.lastrowid if cur.rowcount else None

    def events(self, limit=50):
        """The newest events of the kinds the board payload carries (the Timeline pages through all of them:
        agent_hub.timeline.page)."""
        rows = self.db.execute('SELECT id, ts, kind, ref, text, major, seen, dedupe FROM event '
                               f'WHERE {_BOARD_KINDS_SQL} ORDER BY id DESC LIMIT ?', (limit,)).fetchall()
        return [{'id': r['id'], 'ts': r['ts'], 'kind': shown_kind(r['kind'], r['dedupe']), 'ref': r['ref'],
                 'text': r['text'], 'major': bool(r['major']), 'seen': bool(r['seen'])} for r in rows]

    def activity_24h(self, now=None):
        """Events of the last 24 hours per local hour of day (index 0..23) and their total (sidebar design S3)."""
        now = now or time.time()
        hours = [0] * 24
        rows = self.db.execute(f'SELECT ts FROM event WHERE ts > ? AND ts <= ? AND {_BOARD_KINDS_SQL}',
                               (now - 86400, now)).fetchall()
        for r in rows:
            hours[time.localtime(r['ts']).tm_hour] += 1
        return hours, len(rows)

    def mark_seen(self, ids):
        with self.tx() as db:
            for i in ids:
                db.execute('UPDATE event SET seen=1 WHERE id=?', (i,))
        self._bump()

    # -------------------------------------------------------------- config
    def kv_get(self, k, default=None):
        r = self.db.execute('SELECT v FROM config_kv WHERE k=?', (k,)).fetchone()
        if not r:
            return default
        try:
            return json.loads(r['v'])
        except Exception:
            return default

    def kv_set(self, k, v):
        self.db.execute('INSERT INTO config_kv(k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v',
                        (k, json.dumps(v, ensure_ascii=False)))


class _Tx:
    def __init__(self, db):
        self.db = db

    def __enter__(self):
        self.db.execute('BEGIN IMMEDIATE')
        return self.db

    def __exit__(self, et, ev, tb):
        self.db.execute('COMMIT' if et is None else 'ROLLBACK')
        return False
