"""AI suggestions for 未归类.

One `claude -p` call (no tools, no MCP, no saved session, a budget cap, a JSON schema) reads the inbox tasks and the
requirements and answers per task: put it in requirement X, make a new requirement, archive it, or leave it. It sees
only what the board already shows — titles, sources, repo, branch, folder names, age — never a transcript. Nothing is
applied: the answers become the inbox's 建议 and a person confirms each one.

State lives in config_kv `inbox.ai`: {state: running|done|failed, at, finished_at, cost, error, items: {issue_id: {...}}}.
"""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time

from .categories import CATEGORIES, menu

KEY = 'inbox.ai'
MAX_ITEMS = 80
BUDGET_USD = 0.60
TIMEOUT_S = 240
STALE_RUNNING_S = TIMEOUT_S + 60
ACTIONS = ('project', 'new', 'archive', 'keep')
MAX_CATEGORIZE = 80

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
        },
        'required': ['issue_id', 'action', 'reason'],
    }}},
    'required': ['items'],
}

PROMPT = """你在整理一个本地 agent 工作台的「未归类」任务。每个任务是一个或几个 AI 编程对话；需求是一组相关任务。
只根据下面给的标题、来源、仓库、分支、目录名和时间判断，不要编造。

对每个未归类任务给一个建议（action）：
- project：明显属于某个已有需求，给出 project_id（只能用下面列出的 id）
- new：和已有需求都不相关，但值得单独成一个需求，给出简短中文 new_title（不超过 20 个字）
- archive：一次性的小事、测试、闲聊、已经没有意义的探索
- keep：拿不准，先放着
reason 用中文写一句依据，不超过 30 个字。拿不准就用 keep，宁可少给建议。
每个任务（包括下面「还没定类别的任务」）都给一个 category（工作类别），只能是：{menu}。
「还没定类别的任务」只要 category，action 一律写 keep。

已有需求（JSON）：
{projects}

未归类任务（JSON）：
{items}

还没定类别的任务（JSON）：
{categorize}
"""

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


def argv(binary, model):
    return [binary, '-p', '--model', model, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
            '--no-session-persistence', '--max-budget-usd', f'{BUDGET_USD:.2f}', '--json-schema', json.dumps(SCHEMA)]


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
            return False, 'AI 正在分类，等它跑完'
        items, projects = inputs(board)
        if not items:
            return False, '没有未归类或没定类别的任务'
        if not binary:
            return False, '没找到 claude 命令，分不了类'
        store.kv_set(KEY, {**cur, 'state': 'running', 'at': time.time(), 'error': '', 'count': len(items)})
    t = threading.Thread(target=_run, args=(store, items, projects, cfg, binary, run), daemon=True)
    t.start()
    return True, f'AI 开始分类 {len(items)} 个任务'


def _run(store, items, projects, cfg, binary, run):
    inbox = [{k: v for k, v in x.items()} for x in items if not x.get('categorize_only')]
    rest = [{k: v for k, v in x.items() if k != 'categorize_only'} for x in items if x.get('categorize_only')]
    prompt = PROMPT.format(projects=json.dumps(projects, ensure_ascii=False), menu=menu(),
                           items=json.dumps(inbox, ensure_ascii=False), categorize=json.dumps(rest, ensure_ascii=False))
    out = {'state': 'failed', 'at': time.time(), 'finished_at': 0, 'cost': 0.0, 'error': '', 'items': {},
           'count': len(items)}
    try:
        r = run(argv(binary, model_of(cfg)), input=prompt, capture_output=True, text=True, timeout=TIMEOUT_S,
                cwd=os.path.expanduser('~'))
        d = json.loads(r.stdout or '{}') if (r.stdout or '').strip().startswith('{') else {}
        out['cost'] = float(d.get('total_cost_usd') or 0)
        if r.returncode != 0 or d.get('is_error') or not isinstance(d.get('structured_output'), dict):
            msg = d.get('result') or (r.stderr or '').strip().splitlines()[-1:] or ['没有结果']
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
        out['error'] = f'超过 {TIMEOUT_S} 秒没有结果'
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
        rec = {'issue_id': iid, 'project_id': a.get('project_id') or '', 'evidence': 'AI：' + (a.get('reason') or ''),
               'source': 'ai', 'action': a.get('action')}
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
