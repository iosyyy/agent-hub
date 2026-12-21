"""Issue extras (store v3, docs/api-v3.md § H): priority, parent / children, tags, relations.

Every function takes a Store. Writes bump the store's write_gen so a running server rebuilds its board. Errors:
Missing (unknown issue / tag / relation, 404), ValueError (bad value, 400), Conflict (duplicate tag name, 409);
str(e) is Chinese.

Relations: one link is two rows sharing `pair` — (a, b, type) and (b, a, inverse type) — so each issue lists its own
side and a delete of either side removes both. blocks <-> blocked_by; related and duplicate are symmetric.
"""
from __future__ import annotations

import re
import sqlite3
import time

from .grouping import color_for
from .i18n import N_, tr
from .model import PRIORITIES, RELATION_INVERSE, RELATION_TYPES
from .store import Missing, new_id

COLOR_RX = re.compile(r'^#[0-9a-fA-F]{6}$')
MAX_TAG = 40
PRIORITY_ZH = {'urgent': N_('Urgent'), 'high': N_('High'), 'medium': N_('Medium'), 'low': N_('Low')}


class Conflict(ValueError):
    status = 409


def _need_issue(st, iid):
    if not isinstance(iid, str) or not iid or not st.has_issue(iid):
        raise Missing(tr('No such task: {iid}', iid=iid))


# ---------------------------------------------------------------- priority / parent

BY = ('user', 'agent')


def _by(by):
    if by not in BY:
        raise ValueError(tr('by can only be user / agent'))
    return by


def set_priority(st, iid, priority, by='user'):
    """priority one of PRIORITIES, or None to clear. `by` records who chose it (a user's choice beats an agent's)."""
    _need_issue(st, iid)
    if priority is not None and priority not in PRIORITIES:
        raise ValueError(tr('priority can only be ') + ' / '.join(PRIORITIES) + tr(' or null'))
    st.db.execute('UPDATE issue SET priority=?, priority_by=? WHERE id=?',
                  (priority, _by(by) if priority is not None else None, iid))
    st._bump()


def set_category(st, iid, category, by='user'):
    """category one of agent_hub.categories.CATEGORIES (a label such as Frontend, in either language, works too), or None to go back to the
    derived one."""
    from . import categories as K
    _need_issue(st, iid)
    cat = K.parse(category) if category is not None else None
    st.db.execute('UPDATE issue SET category=?, category_by=? WHERE id=?', (cat, _by(by) if cat else None, iid))
    st._bump()
    return cat


def set_estimate(st, iid, estimate):
    """Estimate (Jira story points): a number 0..1000, or None to clear."""
    _need_issue(st, iid)
    if estimate is not None:
        if isinstance(estimate, bool) or not isinstance(estimate, (int, float)) or not (0 <= estimate <= 1000):
            raise ValueError(tr('estimate must be a number from 0 to 1000, or null'))
        estimate = float(estimate)
    st.db.execute('UPDATE issue SET estimate=? WHERE id=?', (estimate, iid))
    st._bump()


def owner(st, iid):
    """{'category': by, 'priority': by, 'tags': by} — who set each field last (None = nobody)."""
    r = st.db.execute('SELECT category_by, priority_by, tags_by FROM issue WHERE id=?', (iid,)).fetchone()
    return {'category': r['category_by'], 'priority': r['priority_by'], 'tags': r['tags_by']} if r else {}


def set_parent(st, iid, parent_id):
    """parent_id an issue id, or None to make it top-level. Refuses itself and cycles. Either way the choice is
    manual (issue.parent_manual=1) and wins over the parent the board reads from the spawn tree, also when cleared."""
    _need_issue(st, iid)
    if parent_id is not None:
        _need_issue(st, parent_id)
        if parent_id == iid:
            raise ValueError(tr('A task cannot be its own subtask'))
        seen, cur = set(), parent_id
        while cur:
            if cur == iid:
                raise ValueError(tr('That would make a loop: the parent is already its subtask'))
            if cur in seen:
                break
            seen.add(cur)
            r = st.db.execute('SELECT parent_id FROM issue WHERE id=?', (cur,)).fetchone()
            cur = r['parent_id'] if r else None
    st.db.execute('UPDATE issue SET parent_id=?, parent_manual=1 WHERE id=?', (parent_id, iid))
    st._bump()


# ---------------------------------------------------------------- tags

def _tag_name(name):
    if not isinstance(name, str) or not name.strip():
        raise ValueError(tr('The tag name cannot be empty'))
    name = ' '.join(name.split())
    if len(name) > MAX_TAG:
        raise ValueError(tr('The tag name is too long (at most {MAX_TAG} characters)', MAX_TAG=MAX_TAG))
    return name


def _color(color, name):
    if color is None or color == '':
        return color_for('tag:' + name).lower()
    if not isinstance(color, str) or not COLOR_RX.match(color):
        raise ValueError(tr('Write the colour as #rrggbb'))
    return color.lower()


def tag(st, tag_id):
    r = st.db.execute('SELECT id, name, color, created_at FROM tag WHERE id=?', (tag_id,)).fetchone()
    return dict(r) if r else None


def tag_by_name(st, name):
    r = st.db.execute('SELECT id, name, color, created_at FROM tag WHERE name=?', (' '.join((name or '').split()),)).fetchone()
    return dict(r) if r else None


def list_tags(st):
    """[{id, name, color, count}] by name; count = issues carrying the tag."""
    rows = st.db.execute('SELECT t.id, t.name, t.color, t.created_at, COUNT(it.issue_id) AS n FROM tag t '
                         'LEFT JOIN issue_tag it ON it.tag_id=t.id GROUP BY t.id ORDER BY t.name').fetchall()
    return [{'id': r['id'], 'name': r['name'], 'color': r['color'], 'count': r['n']} for r in rows]


def create_tag(st, name, color=None):
    name = _tag_name(name)
    color = _color(color, name)
    if tag_by_name(st, name):
        raise Conflict(tr('A tag named "{name}" already exists', name=name))
    tid = new_id('t_')
    try:
        st.db.execute('INSERT INTO tag(id, name, color, created_at) VALUES (?,?,?,?)', (tid, name, color, time.time()))
    except sqlite3.IntegrityError:                   # another writer took the name between the check and here
        raise Conflict(tr('A tag named "{name}" already exists', name=name))
    st._bump()
    return tag(st, tid)


def update_tag(st, tag_id, name=None, color=None):
    t = tag(st, tag_id)
    if not t:
        raise Missing(tr('No such tag: {tag_id}', tag_id=tag_id))
    if name is not None:
        name = _tag_name(name)
        other = tag_by_name(st, name)
        if other and other['id'] != tag_id:
            raise Conflict(tr('A tag named "{name}" already exists', name=name))
        try:
            st.db.execute('UPDATE tag SET name=? WHERE id=?', (name, tag_id))
        except sqlite3.IntegrityError:
            raise Conflict(tr('A tag named "{name}" already exists', name=name))
    if color is not None:
        st.db.execute('UPDATE tag SET color=? WHERE id=?', (_color(color, t['name']), tag_id))
    st._bump()
    return tag(st, tag_id)


def delete_tag(st, tag_id):
    if not tag(st, tag_id):
        raise Missing(tr('No such tag: {tag_id}', tag_id=tag_id))
    with st.tx() as db:
        db.execute('DELETE FROM issue_tag WHERE tag_id=?', (tag_id,))
        db.execute('DELETE FROM tag WHERE id=?', (tag_id,))
    st._bump()


def set_issue_tags(st, iid, tag_ids, by='user'):
    """Replaces the issue's tags with tag_ids (a list of tag ids). `by` records who chose them."""
    _need_issue(st, iid)
    if not isinstance(tag_ids, list) or not all(isinstance(t, str) for t in tag_ids):
        raise ValueError(tr('tags must be a list of tag ids'))
    for t in tag_ids:
        if not tag(st, t):
            raise Missing(tr('No such tag: {t}', t=t))
    now = time.time()
    with st.tx() as db:
        db.execute('DELETE FROM issue_tag WHERE issue_id=?', (iid,))
        for t in dict.fromkeys(tag_ids):
            db.execute('INSERT INTO issue_tag(issue_id, tag_id, created_at) VALUES (?,?,?)', (iid, t, now))
        db.execute('UPDATE issue SET tags_by=? WHERE id=?', (_by(by) if tag_ids else None, iid))
    st._bump()


def add_issue_tag(st, iid, name_or_id, color=None, by='user'):
    """Adds one tag to the issue: a tag id, or a name (the tag is created when no tag has that name). A user's add
    makes the tags the user's; an agent's add leaves a user's ownership as it is."""
    _need_issue(st, iid)
    _by(by)
    t = tag(st, name_or_id) if isinstance(name_or_id, str) and name_or_id.startswith('t_') else None
    t = t or tag_by_name(st, _tag_name(name_or_id)) or create_tag(st, name_or_id, color)
    st.db.execute('INSERT OR IGNORE INTO issue_tag(issue_id, tag_id, created_at) VALUES (?,?,?)', (iid, t['id'], time.time()))
    st.db.execute("UPDATE issue SET tags_by=CASE WHEN ?='user' OR tags_by IS NULL THEN ? ELSE tags_by END WHERE id=?",
                  (by, by, iid))
    st._bump()
    return t


# ---------------------------------------------------------------- relations

def create_relation(st, iid, rtype, related_id):
    """Links iid to related_id with rtype (iid's side). Returns {id, type, issue_id, related_id} of iid's row; an
    existing link (either direction) is returned as it is."""
    if rtype not in RELATION_TYPES:
        raise ValueError(tr('type can only be ') + ' / '.join(RELATION_TYPES))
    _need_issue(st, iid)
    _need_issue(st, related_id)
    if iid == related_id:
        raise ValueError(tr('A task cannot be related to itself'))
    have = st.db.execute('SELECT id FROM relation WHERE issue_id=? AND related_id=? AND type=?',
                         (iid, related_id, rtype)).fetchone()
    if have:
        return {'id': have['id'], 'type': rtype, 'issue_id': related_id, 'from_id': iid}
    pair, now = new_id('rp_'), time.time()
    rid = new_id('rl_')
    with st.tx() as db:
        db.execute('INSERT INTO relation(id, issue_id, related_id, type, pair, created_at) VALUES (?,?,?,?,?,?)',
                   (rid, iid, related_id, rtype, pair, now))
        db.execute('INSERT OR IGNORE INTO relation(id, issue_id, related_id, type, pair, created_at) VALUES (?,?,?,?,?,?)',
                   (new_id('rl_'), related_id, iid, RELATION_INVERSE[rtype], pair, now))
    st._bump()
    return {'id': rid, 'type': rtype, 'issue_id': related_id, 'from_id': iid}


def delete_relation(st, rid):
    r = st.db.execute('SELECT pair FROM relation WHERE id=?', (rid,)).fetchone()
    if not r:
        raise Missing(tr('No such relation: {rid}', rid=rid))
    st.db.execute('DELETE FROM relation WHERE pair=?', (r['pair'],))
    st._bump()


# ---------------------------------------------------------------- board

def meta_maps(st):
    """{'priority': {iid: p}, 'parent': {iid: parent}, 'children': {parent: [iid]}, 'tags': {iid: [tag id]},
    'relations': {iid: [{id, type, issue_id}]}, 'category': {iid: (cat, by)}, 'by': {iid: {field: by}},
    'estimate': {iid: n}} — only issues that have the value."""
    out = {'priority': {}, 'parent': {}, 'children': {}, 'tags': {}, 'relations': {}, 'parent_manual': set(),
           'category': {}, 'by': {}, 'estimate': {}}
    for r in st.db.execute('SELECT id, priority, parent_id, parent_manual, category, category_by, priority_by, tags_by, '
                           'estimate FROM issue WHERE priority IS NOT NULL OR parent_id IS NOT NULL OR parent_manual IS '
                           'NOT NULL OR category IS NOT NULL OR tags_by IS NOT NULL OR estimate IS NOT NULL '
                           'ORDER BY created_at, id'):
        if r['category']:
            out['category'][r['id']] = (r['category'], r['category_by'])
        if r['estimate'] is not None:
            out['estimate'][r['id']] = r['estimate']
        out['by'][r['id']] = {'category': r['category_by'], 'priority': r['priority_by'], 'tags': r['tags_by']}
        if r['parent_manual']:
            out['parent_manual'].add(r['id'])
        if r['priority']:
            out['priority'][r['id']] = r['priority']
        if r['parent_id']:
            out['parent'][r['id']] = r['parent_id']
            out['children'].setdefault(r['parent_id'], []).append(r['id'])
    for r in st.db.execute('SELECT it.issue_id, it.tag_id FROM issue_tag it JOIN tag t ON t.id=it.tag_id '
                           'ORDER BY it.created_at, t.name'):
        out['tags'].setdefault(r['issue_id'], []).append(r['tag_id'])
    for r in st.db.execute('SELECT id, issue_id, related_id, type FROM relation ORDER BY created_at, id'):
        out['relations'].setdefault(r['issue_id'], []).append({'id': r['id'], 'type': r['type'], 'issue_id': r['related_id']})
    return out
