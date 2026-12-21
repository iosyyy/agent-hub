"""Board views for agents (MCP board_overview / list_tasks / get_task / list_unclaimed, docs/api-v3.md § M).
Pure functions over the GET /api/v2/board JSON, so they work on the hub's board or on one built in-process."""
from __future__ import annotations

from .i18n import N_, tr

COLUMNS = ('todo', 'attention', 'running', 'review', 'done')
COLUMN_LABEL = {'todo': N_('To do'), 'attention': N_('Needs you'), 'running': N_('Running'), 'review': N_('In review'), 'done': N_('Done')}


def label(i):
    """HUB-1 (space + number), else the ticket key, else the issue id."""
    if i.get('space') and i.get('seq'):
        return f"{i['space']}-{i['seq']}"
    return i.get('key') or i['id']


def _projects(board):
    return {p['id']: p for p in board.get('projects') or []}


def _req(board, i):
    p = _projects(board).get(i.get('project_id'))
    return {'id': p['id'], 'title': p.get('title') or p['id'], 'theme': p.get('theme')} if p else None


def _agents(i):
    out = []
    for w in i.get('workspaces') or []:
        a = {'source': w.get('source'), 'model': w.get('model') or '', 'state': w.get('state'),
             'state_source': w.get('state_source') or ''}
        if a not in out:
            out.append(a)
    return out


def task_row(board, i):
    r = _req(board, i)
    return {'id': label(i), 'issue_id': i['id'], 'title': i.get('title') or '', 'space': i.get('space') or '',
            'column': i.get('column'), 'column_label': tr(COLUMN_LABEL.get(i.get('column'), i.get('column') or '')),
            'agents': _agents(i)[:4], 'requirement': r['title'] if r else None,
            'requirement_id': r['id'] if r else None, 'needs': i.get('needs') or '',
            'claimed_by': [c['session'] for c in i.get('claims') or [] if c.get('live')],
            'updated': i.get('last_at') or 0,
            # a task created without a title: whoever takes it names it first (set_meta title)
            **({'untitled': True, 'note': tr('No title yet: after taking it, first give it a short title with set_meta')}
               if not (i.get('title') or '').strip() else {})}


def find(board, ref):
    """A task by HUB-1 (also an older alias), ticket key or issue id."""
    ref = (ref or '').strip()
    up = ref.upper()
    for i in board.get('issues') or []:
        if i['id'] == ref or label(i).upper() == up:
            return i
    for i in board.get('issues') or []:
        if up in [a.upper() for a in i.get('space_aliases') or []] or (i.get('key') and i['key'].upper() == up):
            return i
    return None


def overview(board):
    issues = [i for i in board.get('issues') or [] if not i.get('archived')]
    spaces = []
    for s in board.get('spaces') or []:
        mine = [i for i in issues if i.get('space') == s.get('key')]
        spaces.append({'key': s.get('key'), 'name': s.get('name'),
                       'counts': {c: sum(1 for i in mine if i.get('column') == c) for c in COLUMNS},
                       'requirements': sum(1 for p in board.get('projects') or []
                                           if p.get('space') == s.get('key') and not p.get('archived'))})
    waiting = [{'id': label(i), 'title': i.get('title'), 'needs': i.get('needs') or ''}
               for i in issues if i.get('column') == 'attention']
    running = []
    for i in issues:
        for w in i.get('workspaces') or []:
            if w.get('live'):
                running.append({'task': label(i), 'title': w.get('title') or i.get('title'), 'agent': w.get('source'),
                                'model': w.get('model') or '', 'state': w.get('state'),
                                'state_source': w.get('state_source') or '', 'session': w.get('native_id')})
    return {'columns': {c: sum(1 for i in issues if i.get('column') == c) for c in COLUMNS},
            'column_labels': {k: tr(v) for k, v in COLUMN_LABEL.items()}, 'spaces': spaces, 'waiting_for_user': waiting[:30],
            'running_sessions': running[:50], 'now': board.get('now')}


def list_tasks(board, space=None, column=None, requirement=None, text=None, limit=50, archived=False):
    projs = _projects(board)
    out = []
    t = (text or '').strip().lower()
    for i in board.get('issues') or []:
        if i.get('archived') and not archived:
            continue
        if space and (i.get('space') or '').upper() != space.upper():
            continue
        if column and i.get('column') != column:
            continue
        if requirement:
            p = projs.get(i.get('project_id'))
            names = {i.get('project_id') or ''} | ({(p.get('title') or '').lower(), (p.get('key') or '').lower()}
                                                   if p else set())
            if requirement not in names and requirement.lower() not in names:
                continue
        if t and t not in (i.get('title') or '').lower() and t not in label(i).lower():
            continue
        out.append(task_row(board, i))
    out.sort(key=lambda r: -(r['updated'] or 0))
    return out[:max(1, min(int(limit or 50), 200))]


def task_detail(board, i):
    row = task_row(board, i)
    sess = []
    for w in i.get('workspaces') or []:
        steps = [{'ts': s.get('ts'), 'status': s.get('status'), 'text': s.get('text') or s.get('step')}
                 for p in w.get('pages') or [] for s in (p.get('recent') or [])[-3:]]
        sess.append({'session': w.get('native_id'), 'agent': w.get('source'), 'model': w.get('model') or '',
                     'state': w.get('state'), 'state_source': w.get('state_source') or '', 'live': w.get('live'),
                     'branch': w.get('branch') or '', 'cwd': w.get('cwd') or w.get('worktree') or '',
                     'report': w.get('report') or '', 'needs': w.get('needs') or '', 'progress': steps[-5:],
                     'prs': [{'url': p.get('url'), 'state': p.get('state'), 'ci': p.get('ci') or {},
                              'review': p.get('review') or ''} for p in w.get('prs') or []]})
    return {**row, 'body': i.get('body') or '', 'membership': i.get('membership'), 'claims': i.get('claims') or [],
            'state_source': i.get('state_source'), 'sessions': sess, 'last_step': i.get('last_step') or '',
            'docs': [{k: d.get(k) for k in ('id', 'title', 'kind', 'url')} for d in i.get('docs') or []],
            'parent_id': i.get('parent_id'), 'children': i.get('children') or []}


def unclaimed(board, space=None, limit=20):
    """To-do tasks nobody holds: no live claim and no live session. A suggestion list; picking one up is the agent's
    own choice (nothing is dispatched)."""
    out = []
    for i in board.get('issues') or []:
        if i.get('archived') or i.get('column') != 'todo' or i.get('collapsed'):
            continue
        if space and (i.get('space') or '').upper() != space.upper():
            continue
        if any(c.get('live') for c in i.get('claims') or []) or any(w.get('live') for w in i.get('workspaces') or []):
            continue
        out.append(task_row(board, i))
    out.sort(key=lambda r: -(r['updated'] or 0))
    return out[:max(1, min(int(limit or 20), 100))]
