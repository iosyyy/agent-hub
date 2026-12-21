"""Line comments on a workspace's diff and the "Code review comments" message built from them (docs/api-v3.md § G).

Stored in hub.db, table review_comment, created here with CREATE TABLE IF NOT EXISTS through Store.db (the store's
schema versions are not touched). Each comment keeps the quoted line as it was when the comment was written, so the
message still quotes the right text after the agent edits the file.
"""
from __future__ import annotations

import secrets
import time

from .i18n import tr
from .store import Missing

MAX_TEXT = 5000
MAX_PATH = 1000
SIDES = ('new', 'old')
TABLE = """
CREATE TABLE IF NOT EXISTS review_comment (
  id TEXT PRIMARY KEY, wid TEXT NOT NULL, path TEXT NOT NULL, line INTEGER NOT NULL, side TEXT NOT NULL,
  text TEXT NOT NULL, quote TEXT NOT NULL DEFAULT '', sent INTEGER NOT NULL DEFAULT 0, sent_at REAL, created_at REAL
)"""
INDEX = 'CREATE INDEX IF NOT EXISTS review_comment_wid ON review_comment(wid)'
_ready = set()


def ensure(store):
    if store.path in _ready:
        return
    store.db.execute(TABLE)
    store.db.execute(INDEX)
    _ready.add(store.path)


def validate(body):
    """{path, line, side?, text} -> (path, line, side, text). ValueError with a Chinese message when malformed."""
    path = body.get('path')
    if not isinstance(path, str) or not path.strip() or len(path) > MAX_PATH:
        raise ValueError(tr('The file path (path) is missing'))
    line = body.get('line')
    if isinstance(line, bool) or not isinstance(line, int) or line < 1:
        raise ValueError(tr('The line number (line) must be a positive integer'))
    side = body.get('side') or 'new'
    if side not in SIDES:
        raise ValueError(tr('side can only be new or old'))
    text = body.get('text')
    if not isinstance(text, str) or not text.strip():
        raise ValueError(tr('The review comment (text) cannot be empty'))
    text = text.strip()
    if len(text) > MAX_TEXT:
        raise ValueError(tr('The review comment is too long (at most {MAX_TEXT} characters)', MAX_TEXT=MAX_TEXT))
    return path.strip(), line, side, text


def _row(r):
    return {'id': r['id'], 'wid': r['wid'], 'path': r['path'], 'line': r['line'], 'side': r['side'], 'text': r['text'],
            'quote': r['quote'] or '', 'sent': bool(r['sent']), 'sent_at': r['sent_at'], 'created_at': r['created_at']}


def add(store, wid, path, line, side, text, quote=''):
    ensure(store)
    cid = 'rc_' + secrets.token_hex(6)
    store.db.execute('INSERT INTO review_comment(id, wid, path, line, side, text, quote, created_at) '
                     'VALUES (?,?,?,?,?,?,?,?)', (cid, wid, path, int(line), side, text, quote or '', time.time()))
    return get(store, cid)


def get(store, cid):
    ensure(store)
    r = store.db.execute('SELECT * FROM review_comment WHERE id=?', (cid,)).fetchone()
    return _row(r) if r else None


def list_comments(store, wid, unsent_only=False):
    ensure(store)
    sql = 'SELECT * FROM review_comment WHERE wid=?' + (' AND sent=0' if unsent_only else '')
    rows = store.db.execute(sql + ' ORDER BY path, line, created_at', (wid,)).fetchall()
    return [_row(r) for r in rows]


def delete(store, wid, cid):
    ensure(store)
    cur = store.db.execute('DELETE FROM review_comment WHERE id=? AND wid=?', (cid, wid))
    if not cur.rowcount:
        raise Missing(tr('No such review comment: {cid}', cid=cid))


def mark_sent(store, ids):
    ensure(store)
    now = time.time()
    with store.tx() as db:
        for cid in ids:
            db.execute('UPDATE review_comment SET sent=1, sent_at=? WHERE id=?', (now, cid))


def compose(comments, extra=None):
    """The message for the agent: one numbered entry per comment (file:line, the quoted line, the comment)."""
    out = [tr('Code review comments ({n_comments} in all):', n_comments=len(comments)), '']
    for n, c in enumerate(comments, 1):
        where = f"{c['path']}:{c['line']}" + (tr(' (old version)') if c.get('side') == 'old' else '')
        out.append(f'{n}. {where}')
        q = (c.get('quote') or '').strip()
        if q:
            out.append(f'   > {q}')
        for i, ln in enumerate((c.get('text') or '').splitlines() or ['']):
            out.append((tr('   comment: ') if i == 0 else '   ') + ln)
        out.append('')
    extra = (extra or '').strip()
    if extra:
        out += [tr('More: ') + extra, '']
    return '\n'.join(out).rstrip() + '\n'
