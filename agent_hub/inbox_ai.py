"""AI suggestions for Unsorted.

One `claude -p` call (no tools, no MCP, no saved session, a budget cap, a JSON schema) reads the inbox tasks and the
requirements and answers per task: put it in requirement X, make a new requirement, archive it, or leave it, with a
confidence (high / medium / low). It sees only what the board already shows — titles, sources, repo, branch, folder
names, age — never a transcript. The answers become the inbox's Suggestions and a person confirms each one; the one
exception is agent_hub.autofile, which applies a high-confidence "put it in X" / "new requirement" itself for a task
whose agent was asked to file it and did not.

State lives in config_kv `inbox.ai`: {state: running|done|failed, at, finished_at, cost, error, items: {issue_id: {...}}}.

suggest_name() is the same kind of call for one requirement: a short name from the titles and one-line summaries of
its tasks ("Rename with AI"). It only answers; the web shows the proposal and a person accepts, edits or drops it.
"""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time

from .categories import CATEGORIES, menu
from .i18n import N_, punct, tr

KEY = 'inbox.ai'
MAX_ITEMS = 80
BUDGET_USD = 0.60
TIMEOUT_S = 240
STALE_RUNNING_S = TIMEOUT_S + 60
ACTIONS = ('project', 'new', 'archive', 'keep')
MAX_CATEGORIZE = 80
CONFIDENCE = ('high', 'medium', 'low')

SCHEMA = {
    'type': 'object',
    'properties': {'items': {'type': 'array', 'items': {
        'type': 'object',
        'properties': {
            'issue_id': {'type': 'string'},
            'action': {'type': 'string', 'enum': list(ACTIONS)},
            'project_id': {'type': 'string'},
            'new_title': {'type': 'string'},
            'reason': {'type': 'string'},
            'category': {'type': 'string', 'enum': list(CATEGORIES)},
            'confidence': {'type': 'string', 'enum': list(CONFIDENCE)},
        },
        'required': ['issue_id', 'action', 'reason'],
    }}},
    'required': ['items'],
}

PROMPT = N_('You are sorting the "Unsorted" tasks of a local agent workspace. Each task is one or a few AI coding conversations; a requirement is a group of related tasks.\nJudge only from the titles, sources, repos, branches, directory names and times given below; do not make anything up.\n\nGive each unsorted task one suggestion (action):\n- project: it clearly belongs to an existing requirement; give its project_id (only ids listed below)\n- new: it fits no existing requirement but deserves one of its own; give a short new_title (at most 8 words)\n- archive: a one-off small thing, a test, small talk, or an exploration that no longer matters\n- keep: not sure; leave it\nreason: one sentence of evidence, at most 20 words. When unsure, use keep; fewer suggestions are better.\nconfidence: high only when the evidence is clear (the hub may file the task by itself on a high one), else medium or low.\nGive every task (including the "tasks without a category" below) a category (kind of work), one of: {menu}.\nFor the "tasks without a category" give only the category; action is always keep.\n\nExisting requirements (JSON):\n{projects}\n\nUnsorted tasks (JSON):\n{items}\n\nTasks without a category (JSON):\n{categorize}\n')

_lock = threading.Lock()


def state(store):
    s = store.kv_get(KEY, {}) or {}
    return s if isinstance(s, dict) else {}


def _folder(path):
    return os.path.basename((path or '').rstrip('/'))


def inputs(board):
    """(items, projects) for the prompt: only fields the board already shows."""
    now = board.get('now') or time.time()
    items = []
    for i in board.get('issues') or []:
        if i.get('project_id') or i.get('archived'):
            continue
        ws = i.get('workspaces') or []
        items.append({
            'issue_id': i['id'], 'title': (i.get('title') or '')[:120], 'repo': i.get('repo') or '',
            'sources': sorted({w.get('source') or '' for w in ws} - {''}),
            'branches': sorted({w.get('branch') or '' for w in ws} - {''})[:3],
            'folders': sorted({_folder(w.get('cwd')) for w in ws} - {''})[:3],
            'runs': len(ws), 'days_ago': round(max(0.0, now - float(i.get('last_at') or now)) / 86400, 1),
        })
    items.sort(key=lambda x: x['days_ago'])
    items = items[:MAX_ITEMS]
    have = {x['issue_id'] for x in items}
    categorize = [{'issue_id': i['id'], 'title': (i.get('title') or '')[:120], 'repo': i.get('repo') or ''}
                  for i in board.get('issues') or [] if not i.get('archived') and i['id'] not in have
                  and i.get('category_source') not in ('user', 'agent', 'title')][:MAX_CATEGORIZE]
    projects = [{'project_id': p['id'], 'key': p.get('key') or '', 'title': (p.get('title') or '')[:80],
                 'repos': p.get('repos') or []} for p in board.get('projects') or [] if not p.get('archived')]
    return items + [{**x, 'categorize_only': True} for x in categorize], projects


def clean(raw, items, projects):
    """Keep only answers about the given tasks with a valid action; drop project ids that do not exist. A task that
    was only asked for its category keeps the category (action keep)."""
    ids = {x['issue_id'] for x in items}
    only = {x['issue_id'] for x in items if x.get('categorize_only')}
    pids = {p['project_id'] for p in projects}
    out = {}
    for a in (raw or {}).get('items') or []:
        if not isinstance(a, dict):
            continue
        iid, act = a.get('issue_id'), a.get('action')
        if iid in only:
            act = 'keep'
        if iid not in ids or act not in ACTIONS or iid in out:
            continue
        rec = {'action': act, 'reason': str(a.get('reason') or '')[:60]}
        if a.get('confidence') in CONFIDENCE and iid not in only:
            rec['confidence'] = a['confidence']
        if a.get('category') in CATEGORIES:
            rec['category'] = a['category']
        elif iid in only:
            continue
        if act == 'project':
            if a.get('project_id') not in pids:
                continue
            rec['project_id'] = a['project_id']
        if act == 'new':
            t = str(a.get('new_title') or '').strip()[:40]
            if not t:
                continue
            rec['new_title'] = t
        out[iid] = rec
    return out


def argv(binary, model, schema=SCHEMA):
    return [binary, '-p', '--model', model, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
            '--no-session-persistence', '--max-budget-usd', f'{BUDGET_USD:.2f}', '--json-schema', json.dumps(schema)]


def model_of(cfg):
    """The sonnet tier's model when configured, else the default tier's, else claude-sonnet-5-5."""
    disp = (cfg or {}).get('dispatch') or {}
    profs = disp.get('profiles') or {}
    for name in ('sonnet', disp.get('default_profile') or ''):
        p = profs.get(name) or {}
        if isinstance(p, dict) and p.get('model') and (p.get('runner') or 'claude-print') == 'claude-print':
            return p['model']
    return 'claude-sonnet-5-5'


def start(store, board, cfg, binary, run=subprocess.run):
    """Start one classification in a thread. Returns (started, message)."""
    with _lock:
        cur = state(store)
        if cur.get('state') == 'running' and time.time() - float(cur.get('at') or 0) < STALE_RUNNING_S:
            return False, tr('AI sorting in progress; please wait')
        items, projects = inputs(board)
        if not items:
            return False, tr('No unsorted or uncategorised tasks')
        if not binary:
            return False, tr("claude not found; can't sort")
        store.kv_set(KEY, {**cur, 'state': 'running', 'at': time.time(), 'error': '', 'count': len(items)})
    t = threading.Thread(target=_run, args=(store, items, projects, cfg, binary, run), daemon=True)
    t.start()
    return True, tr('The AI started sorting {n_items} tasks', n_items=len(items))


def _run(store, items, projects, cfg, binary, run):
    inbox = [{k: v for k, v in x.items()} for x in items if not x.get('categorize_only')]
    rest = [{k: v for k, v in x.items() if k != 'categorize_only'} for x in items if x.get('categorize_only')]
    prompt = tr(PROMPT).format(projects=json.dumps(projects, ensure_ascii=False), menu=menu(),
                           items=json.dumps(inbox, ensure_ascii=False), categorize=json.dumps(rest, ensure_ascii=False))
    out = {'state': 'failed', 'at': time.time(), 'finished_at': 0, 'cost': 0.0, 'error': '', 'items': {},
           'count': len(items)}
    try:
        r = run(argv(binary, model_of(cfg)), input=prompt, capture_output=True, text=True, timeout=TIMEOUT_S,
                cwd=os.path.expanduser('~'))
        d = json.loads(r.stdout or '{}') if (r.stdout or '').strip().startswith('{') else {}
        out['cost'] = float(d.get('total_cost_usd') or 0)
        if r.returncode != 0 or d.get('is_error') or not isinstance(d.get('structured_output'), dict):
            msg = d.get('result') or (r.stderr or '').strip().splitlines()[-1:] or [tr('No result')]
            out['error'] = (msg if isinstance(msg, str) else msg[0])[:200]
            try:
                from . import health
                health.note_failure(store, 'claude', out['error'])
            except Exception:
                pass
        else:
            out['items'] = clean(d['structured_output'], items, projects)
            out['state'] = 'done'
    except subprocess.TimeoutExpired:
        out['error'] = tr('No result after {TIMEOUT_S} seconds', TIMEOUT_S=TIMEOUT_S)
    except Exception as e:                      # never leave the state on running
        out['error'] = str(e)[:200]
    out['finished_at'] = time.time()
    store.kv_set(KEY, out)
    try:
        store._bump()
    except Exception:
        pass
    from .store import close_thread
    close_thread()


def categories(store):
    """{issue id: category} the last finished AI pass suggested (the board uses one only for a task that has no
    category chosen by the user or its agent)."""
    return {iid: a['category'] for iid, a in (state(store).get('items') or {}).items()
            if isinstance(a, dict) and a.get('category') in CATEGORIES}


def merge(board_suggestions, store, board_issues, projects=()):
    """Rule suggestions first; AI ones fill the inbox tasks that have none. A "new requirement" whose title already
    names a requirement (made from an earlier row) becomes a suggestion to put the task there. Returns
    (suggestions, summary)."""
    s = state(store)
    by_title = {(p.get('title') or '').strip().lower(): p['id'] for p in projects or [] if not p.get('archived')}
    out = list(board_suggestions or [])
    have = {x['issue_id'] for x in out}
    inbox = {i['id'] for i in board_issues or [] if not i.get('project_id') and not i.get('archived')}
    n = 0
    for iid, a in (s.get('items') or {}).items():
        if iid in have or iid not in inbox or a.get('action') == 'keep':
            continue
        rec = {'issue_id': iid, 'project_id': a.get('project_id') or '', 'evidence': 'AI' + punct('colon') + (a.get('reason') or ''),
               'source': 'ai', 'action': a.get('action'), **({'confidence': a['confidence']} if a.get('confidence') else {})}
        if a.get('new_title'):
            rec['new_title'] = a['new_title']
            hit = by_title.get(a['new_title'].strip().lower())
            if a.get('action') == 'new' and hit:
                rec.update(action='project', project_id=hit)
        out.append(rec)
        n += 1
    summary = {k: s.get(k) for k in ('state', 'at', 'finished_at', 'cost', 'error', 'count') if k in s}
    if summary:
        summary['suggested'] = n
    return out, (summary or None)


# ---------------------------------------------------------------- "Rename with AI" for one requirement

NAME_TIMEOUT_S = 90
NAME_MAX_TASKS = 30
MAX_NAME = 40
NAME_SCHEMA = {'type': 'object', 'properties': {'name': {'type': 'string'}}, 'required': ['name']}
NAME_PROMPT = N_('Give a requirement in a local agent workspace a short name. A requirement is a group of related tasks; each task is one or a few AI coding conversations.\nIts current name is often the first sentence of a conversation, not a name.\nJudge only from the task titles and summaries below; do not make anything up.\nname: what the work is about, at most 6 words, no quotes, no full stop, no ticket numbers.\n\nCurrent name: {current}\n\nTasks (JSON):\n{tasks}\n')
_name_lock = threading.Lock()


class NameFailed(Exception):
    """suggest_name could not answer; `status` is the HTTP status the API replies with."""

    def __init__(self, status, msg):
        super().__init__(msg)
        self.status = status


def name_inputs(board, pid):
    """(current name, tasks) for the prompt: titles and the one-line summaries the board already shows."""
    p = next((x for x in board.get('projects') or [] if x['id'] == pid), None)
    if p is None:
        raise NameFailed(404, tr('No such requirement: {pid}', pid=pid))
    its = sorted((i for i in board.get('issues') or [] if i.get('project_id') == pid),
                 key=lambda i: (bool(i.get('archived')), -float(i.get('last_at') or 0)))
    tasks = []
    for i in its[:NAME_MAX_TASKS]:
        ws = i.get('workspaces') or []
        summary = i.get('last_step') or next((w.get('report') for w in ws if w.get('report')), '') or ''
        tasks.append({'title': (i.get('title') or '')[:120], 'summary': ' '.join(str(summary).split())[:200],
                      'repo': i.get('repo') or ''})
    return (p.get('title') or '')[:120], tasks


def clean_name(raw):
    """One line, no wrapping quotes or closing full stop, at most MAX_NAME characters; '' when there is nothing."""
    s = ' '.join(str((raw or {}).get('name') or '').split()).strip('"\'`').rstrip('.').strip()
    return s[:MAX_NAME].rstrip()


def suggest_name(board, pid, cfg, binary, run=subprocess.run, store=None):
    """One capped `claude -p` call that proposes a name for the requirement. Returns {'name', 'cost'}; nothing is
    saved. Raises NameFailed when there is nothing to name it from, no claude, another request in flight, or no
    usable answer."""
    current, tasks = name_inputs(board, pid)
    if not tasks:
        raise NameFailed(409, tr('No tasks to name it from'))
    if not binary:
        raise NameFailed(503, tr("claude not found; can't rename"))
    if not _name_lock.acquire(blocking=False):
        raise NameFailed(409, tr('The AI is naming another requirement; please wait'))
    try:
        prompt = tr(NAME_PROMPT).format(current=current or tr('Untitled requirement'),
                                        tasks=json.dumps(tasks, ensure_ascii=False))
        try:
            r = run(argv(binary, model_of(cfg), NAME_SCHEMA), input=prompt, capture_output=True, text=True,
                    timeout=NAME_TIMEOUT_S, cwd=os.path.expanduser('~'))
        except subprocess.TimeoutExpired:
            raise NameFailed(504, tr('No result after {TIMEOUT_S} seconds', TIMEOUT_S=NAME_TIMEOUT_S)) from None
        except OSError as e:
            raise NameFailed(503, str(e)[:200]) from None
        d = json.loads(r.stdout or '{}') if (r.stdout or '').strip().startswith('{') else {}
        cost = float(d.get('total_cost_usd') or 0)
        name = clean_name(d.get('structured_output')) if isinstance(d.get('structured_output'), dict) else ''
        if r.returncode != 0 or d.get('is_error') or not name:
            msg = d.get('result') or (r.stderr or '').strip().splitlines()[-1:] or [tr('No result')]
            err = (msg if isinstance(msg, str) else msg[0])[:200]
            if store is not None and (r.returncode != 0 or d.get('is_error')):
                try:
                    from . import health
                    health.note_failure(store, 'claude', err)
                except Exception:
                    pass
            raise NameFailed(502, err)
        return {'name': name, 'cost': cost}
    finally:
        _name_lock.release()
