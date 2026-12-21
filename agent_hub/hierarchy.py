"""Design H1 (docs/design-h1.md): theme (= Jira Initiative) -> requirement (= Epic) -> tasks by category.

  requirement IDs   project_seq (store v7): (requirement, space) -> seq, given the first time the requirement is seen
                    in a space, oldest first; never renumbered. The ID shown is "<space>-R<seq>" (HUB-R3); a
                    requirement that moves keeps its old ID as an alias.
  requirement extras  theme (a user's choice sets theme_manual and agents stop changing it), body (description), status
                    (null = derived from its tasks), priority, eta ({category: 'YYYY-MM-DD'}, Jira's "Set PRD ETA").
  agent meta        set_meta: an agent sets its task's category, priority and tags; a field the user set by hand is
                    kept (reported back as `kept`). Tags are given by name: an existing tag is reused (case
                    insensitive), a new short one is created.
  missing           what a task still lacks (requirement, category, priority, tags): the hook note and the Stop
                    nudge ask the agent for exactly these.
"""
from __future__ import annotations

import re
import sqlite3
import time

from . import categories as K
from . import issue_meta as M
from . import locale_zh_matchers as ZHM
from .i18n import N_, tr
from .model import PRIORITIES
from .store import Missing

STATUSES = ('todo', 'running', 'done')
STATUS_LABEL = {'todo': N_('To do'), 'running': N_('In progress'), 'done': N_('Complete')}
DATE_RX = re.compile(r'^\d{4}-\d{2}-\d{2}$')
MAX_THEME = 40
MAX_BODY = 4000
MAX_TAGS = 6
MISSING_LABEL = {'title': N_('title'), 'requirement': N_('requirement'), 'requirement_title': N_('requirement name'), 'category': N_('category'), 'priority': N_('priority'), 'tags': N_('tags')}


def missing_text(keys):
    """'title, category' (labels in the interface language) for the given MISSING_LABEL keys."""
    return tr(', ').join(tr(MISSING_LABEL[k]) for k in keys)
RID_RX = re.compile(r'^([A-Za-z][A-Za-z0-9]{0,9})-[Rr](\d+)$')


# ---------------------------------------------------------------- requirement numbers

def number(store, projects, now=None):
    """p['seq'], p['rid'] ("<space>-R<seq>") and p['rid_aliases'] on every project that has a space."""
    now = now or time.time()
    have = {}
    for r in store.db.execute('SELECT project_id, space, seq FROM project_seq'):
        have.setdefault(r['project_id'], {})[r['space']] = r['seq']
    need = [p for p in projects if p.get('space') and p['space'] not in have.get(p['id'], {})]
    if need:
        created = {r['id']: r['created_at'] or 0 for r in store.db.execute('SELECT id, created_at FROM project')}
        need.sort(key=lambda p: (created.get(p['id']) or p.get('last_at') or now, p['id']))
        with store.tx() as db:
            for p in need:
                hit = db.execute('SELECT seq FROM project_seq WHERE project_id=? AND space=?',
                                 (p['id'], p['space'])).fetchone()
                if hit:
                    have.setdefault(p['id'], {})[p['space']] = hit['seq']
                    continue
                seq = (db.execute('SELECT MAX(seq) FROM project_seq WHERE space=?', (p['space'],)).fetchone()[0] or 0) + 1
                db.execute('INSERT INTO project_seq(project_id, space, seq, created_at) VALUES (?,?,?,?)',
                           (p['id'], p['space'], seq, now))
                have.setdefault(p['id'], {})[p['space']] = seq
    for p in projects:
        mine = have.get(p['id'], {})
        if p.get('space') in mine:
            p['seq'] = mine[p['space']]
            p['rid'] = f"{p['space']}-R{p['seq']}"
        p['rid_aliases'] = [f'{s}-R{n}' for s, n in sorted(mine.items(), key=lambda kv: kv[1]) if s != p.get('space')]


def resolve_rid(st, ref):
    """'HUB-R3' (current or older ID) -> project id, or None."""
    m = RID_RX.match((ref or '').strip())
    if not m:
        return None
    r = st.db.execute('SELECT project_id FROM project_seq WHERE space=? AND seq=?',
                      (m.group(1).upper(), int(m.group(2)))).fetchone()
    return r['project_id'] if r else None


# ---------------------------------------------------------------- requirement extras

def set_project_meta(st, pid, **f):
    """Any of theme / body / status / priority / eta, set by the user (the page). A key absent is left alone; None
    clears (status None = derived from the tasks; theme None = no theme, still manual). Raises Missing / ValueError."""
    if not st.has_project(pid):
        raise Missing(tr('No such requirement: {pid}', pid=pid))
    sets = {}
    if 'theme' in f:
        t = ' '.join(str(f['theme'] or '').split())[:MAX_THEME] or None
        sets.update(theme=t, theme_manual=1)
    if 'body' in f:
        b = f['body']
        if b is not None and not isinstance(b, str):
            raise ValueError(tr('body must be text'))
        if b and len(b) > MAX_BODY:
            raise ValueError(tr('The description is too long (at most {MAX_BODY} characters)', MAX_BODY=MAX_BODY))
        sets['body'] = (b or '').strip() or None
    if 'status' in f:
        if f['status'] is not None and f['status'] not in STATUSES:
            raise ValueError(tr('status can only be ') + ' / '.join(STATUSES) + tr(' or null (follow the tasks)'))
        sets['status'] = f['status']
    if 'priority' in f:
        if f['priority'] is not None and f['priority'] not in PRIORITIES:
            raise ValueError(tr('priority can only be ') + ' / '.join(PRIORITIES) + tr(' or null'))
        sets['priority'] = f['priority']
    if 'eta' in f:
        sets['eta'] = _eta(f['eta'])
    if not sets:
        raise ValueError(tr('Nothing to change (theme / body / status / priority / eta)'))
    import json
    if 'eta' in sets:
        sets['eta'] = json.dumps(sets['eta'], ensure_ascii=False) if sets['eta'] else None
    cols = ', '.join(f'{k}=?' for k in sets)
    st.db.execute(f'UPDATE project SET {cols} WHERE id=?', (*sets.values(), pid))
    st._bump()


def _eta(v):
    """{category: 'YYYY-MM-DD' | None} -> cleaned dict (None / '' drops a date)."""
    if v is None:
        return {}
    if not isinstance(v, dict):
        raise ValueError(tr('Write eta as {category: "YYYY-MM-DD"}'))
    out = {}
    for k, d in v.items():
        cat = K.parse(k)
        if d in (None, ''):
            continue
        if not isinstance(d, str) or not DATE_RX.match(d):
            raise ValueError(tr('Write dates as YYYY-MM-DD'))
        try:
            time.strptime(d, '%Y-%m-%d')
        except ValueError:
            raise ValueError(tr('No such day: {d}', d=d)) from None
        out[cat] = d
    return out


def derived_status(issues):
    """A requirement's status from its live tasks: all done -> done, any not todo -> running, else todo."""
    live = [i for i in issues if not i.get('archived')]
    if live and all(i.get('column') == 'done' for i in live):
        return 'done'
    if any(i.get('column') not in ('todo', None) for i in live):
        return 'running'
    return 'todo'


# ---------------------------------------------------------------- agent meta

MAX_TITLE = 80


def agent_meta(st, iid, category=None, priority=None, tags=None, title=None, requirement_title=None, project_id=None):
    """An agent sets its task's title / category / priority / tags (any of them). A field the user set by hand is
    kept: a title the user typed (title_by 'user', or a manual title from before title_by existed) is never replaced.
    Returns {issue_id, set: [field], kept: [field], title, category, priority, tags: [name]}. Raises Missing /
    ValueError."""
    M._need_issue(st, iid)
    if category is None and priority is None and tags is None and title is None and requirement_title is None:
        raise ValueError(tr('Give at least one of title, requirement_title, category, priority, tags'))
    if title is not None:
        if not isinstance(title, str) or not ' '.join(title.split()):
            raise ValueError(tr('title cannot be empty'))
        title = ' '.join(title.split())
        if len(title) > MAX_TITLE:
            raise ValueError(tr('title is too long (at most {MAX_TITLE} characters)', MAX_TITLE=MAX_TITLE))
    cat = K.parse(category) if category is not None else None
    if priority is not None and priority not in PRIORITIES:
        raise ValueError(tr('priority can only be ') + ' / '.join(PRIORITIES))
    names = None
    if tags is not None:
        if isinstance(tags, str):
            tags = [x for x in re.split('[,' + ZHM.TAG_SEPARATORS + ']', tags)]
        if not isinstance(tags, list) or not all(isinstance(t, str) for t in tags):
            raise ValueError(tr('tags must be a list of tag names'))
        names = list(dict.fromkeys(' '.join(t.split()) for t in tags if t and t.strip()))[:MAX_TAGS]
    own = M.owner(st, iid)
    done, kept = [], []
    req_name = None
    if requirement_title is not None:
        if not project_id:
            raise ValueError(tr('This task is not under a requirement yet: file it with link_requirement first (a new requirement just needs a name)'))
        changed, req_name = agent_requirement_title(st, project_id, requirement_title)
        (done if changed else kept).append('requirement_title')
    if title is not None:
        t = st.db.execute('SELECT title_manual, title_by, created_by FROM issue WHERE id=?', (iid,)).fetchone()
        if t['title_by'] == 'user' or (t['title_manual'] and t['title_by'] != 'agent'):
            kept.append('title')
        else:
            st.db.execute('UPDATE issue SET title_manual=?, title_by=? WHERE id=?', (title, 'agent', iid))
            if t['created_by'] == 'user':
                st.db.execute('UPDATE issue SET title=? WHERE id=?', (title, iid))
            try:                    # the task's runs show the new name too (the run table may not exist yet)
                st.db.execute("UPDATE run SET title=? WHERE issue_id=? AND COALESCE(title, '')=''", (title, iid))
            except sqlite3.OperationalError:
                pass
            st._bump()
            done.append('title')
    if cat is not None:
        if own.get('category') == 'user':
            kept.append('category')
        else:
            M.set_category(st, iid, cat, by='agent')
            done.append('category')
    if priority is not None:
        if own.get('priority') == 'user':
            kept.append('priority')
        else:
            M.set_priority(st, iid, priority, by='agent')
            done.append('priority')
    if names is not None:
        if own.get('tags') == 'user':
            kept.append('tags')
        else:
            ids = []
            for n in names:
                t = M.tag_by_name(st, n)
                if not t:
                    try:
                        t = M.create_tag(st, n)
                    except M.Conflict:
                        t = M.tag_by_name(st, n)
                ids.append(t['id'])
            M.set_issue_tags(st, iid, ids, by='agent')
            done.append('tags')
    r = st.db.execute('SELECT category, priority, COALESCE(title_manual, title) AS title FROM issue WHERE id=?',
                      (iid,)).fetchone()
    tag_names = [x['name'] for x in st.db.execute('SELECT t.name FROM issue_tag it JOIN tag t ON t.id=it.tag_id '
                                                  'WHERE it.issue_id=? ORDER BY it.created_at, t.name', (iid,))]
    return {'issue_id': iid, 'set': done, 'kept': kept, 'title': r['title'] or '', 'category': r['category'],
            'priority': r['priority'],
            'tags': tag_names, **({'requirement_title': req_name} if req_name is not None else {}),
            **({'note': tr('Kept because the user set them by hand: ') + missing_text(kept)} if kept else {})}


def requirement_untitled(st, pid):
    """A requirement with no name yet (the board grouped it without one, nobody has named it)."""
    if not pid:
        return False
    r = st.db.execute('SELECT title, title_manual FROM project WHERE id=?', (pid,)).fetchone()
    return r is not None and not (r['title_manual'] or r['title'] or '').strip()


def agent_requirement_title(st, pid, title):
    """An agent names the requirement its task is in. A name the user set by hand (title_by 'user', or a manual title
    from before title_by existed) is kept; the agent may rename one it named itself. Returns (set, kept, name)."""
    if not isinstance(title, str) or not ' '.join(title.split()):
        raise ValueError(tr('requirement_title cannot be empty'))
    title = ' '.join(title.split())
    if len(title) > MAX_TITLE:
        raise ValueError(tr('requirement_title is too long (at most {MAX_TITLE} characters)', MAX_TITLE=MAX_TITLE))
    r = st.db.execute('SELECT title, title_manual, title_by FROM project WHERE id=?', (pid,)).fetchone()
    if r is None:
        raise Missing(tr('No such requirement: {pid}', pid=pid))
    if r['title_by'] == 'user' or (r['title_manual'] and r['title_by'] != 'agent'):
        return False, r['title_manual'] or r['title'] or ''
    st.db.execute('UPDATE project SET title_manual=?, title_by=? WHERE id=?', (title, 'agent', pid))
    st._bump()
    return True, title


def missing(st, iid, project_id=None):
    """Fields the task still lacks, in asking order: title (a task created without one), requirement (no
    requirement), category (none chosen by an agent or the user — a derived one does not count), priority, tags."""
    out = []
    t = st.db.execute('SELECT title, title_manual FROM issue WHERE id=?', (iid,)).fetchone()
    if t is not None and not (t['title_manual'] or t['title'] or '').strip():
        out.append('title')
    if not project_id:
        out.append('requirement')
    elif requirement_untitled(st, project_id):
        out.append('requirement_title')
    r = st.db.execute('SELECT category, category_by, priority FROM issue WHERE id=?', (iid,)).fetchone()
    if not r or not r['category'] or r['category_by'] not in ('user', 'agent'):
        out.append('category')
    if not r or not r['priority']:
        out.append('priority')
    if not st.db.execute('SELECT 1 FROM issue_tag WHERE issue_id=? LIMIT 1', (iid,)).fetchone():
        out.append('tags')
    return out


def top_tags(st, limit=8):
    """Names of the most used tags (to offer an agent before it makes a new one)."""
    return [r['name'] for r in st.db.execute('SELECT t.name, COUNT(it.issue_id) n FROM tag t LEFT JOIN issue_tag it '
                                             'ON it.tag_id=t.id GROUP BY t.id ORDER BY n DESC, t.name LIMIT ?', (limit,))]
