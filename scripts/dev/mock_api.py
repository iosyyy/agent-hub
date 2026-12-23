#!/usr/bin/env python3
"""Development-only mock of the Agent Hub API (docs/api-v2.md, phase 2): the dev fixture server.

NOT part of the product: the real server never imports or serves this file. Ported from the phase-1 front end's
web/dev/mock-api.py (branch p2/actions). It serves fake /api/v2/* replies seeded from
packages/web/src/fixtures/board-v2.json (kept in memory, lost on exit), a tiny read-only "content port" with /d/<id>/
pages, and, with --static, a built static export (packages/web/out) the way the Python server will serve it.

    python3 scripts/dev/mock_api.py [--port 18962] [--content-port 18963] [--static packages/web/out]
                                    [--allow-origin http://127.0.0.1:3000] [--skin material3]

`pnpm dev --mock` starts it behind `next dev`; the Playwright e2e starts one per worker with --static on free ports
(--port 0 --content-port 0 --stdin-lifeline) and calls POST /api/v2/_mock/reset before every test. Writes follow the real
rules: header X-Agent-Hub: 1 and an allowed Origin, else 403; errors are {"ok": false, "error": "<message>"}.
GET /api/v2/board answers with an ETag and 304 on If-None-Match, like the real server is meant to.
Wave 3 (docs/api-v3.md § G/H, added for the web track J1): priority / tags / parent via PATCH …/meta, tags, relations
(DELETE too), approvals and run requests (decisions need X-Agent-Hub-Token, stamped into served HTML as
<meta name="agent-hub-token">), and POST /api/v2/uploads.
Docs space (design D1): the found-docs tree, a doc's detail, link, the blog and the docs roots (scripts/dev/mock_docs.py).
Design H1 (docs/design-h1.md): the artboard's sample requirements and tasks in space HUB (themes Frontend / Collaboration / Data,
requirement IDs HUB-R<n>, tasks by category), every task's category / source, PATCH …/meta {category, estimate},
PATCH projects/<id> {theme, body, status, priority, eta}, column WIP limits (board `wip`, settings ui.wip).
"""

import argparse
import copy
import hashlib
import html
import json
import os
import re
import secrets
import socketserver
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import mock_docs  # docs space (design D1)
import mock_j2  # J2: workspace UI routes (git / review / chats / settings / worktrees), kept in their own module
import mock_live  # live conversations of dispatched runs and sessions started elsewhere
import mock_plans  # Split into tasks
import mock_rework
import mock_setup_spend  # Setup check and Spend pages (designs T2 / T3)
import mock_timeline  # GET /api/v2/events
import mock_today  # the Today page and the PRs page's extra data

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from agent_hub import categories as K  # noqa: E402  (pure: the same category rules as the real board)

FIXTURE = os.path.join(ROOT, 'packages', 'web', 'src', 'fixtures', 'board-v2.json')
TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
}
COLS = ('todo', 'attention', 'running', 'review', 'done')
LOCK = threading.Lock()
RUN_SECONDS = 25  # a dispatched or messaged run finishes on its own after this long
TOKEN = secrets.token_urlsafe(16)  # decision token, like agent_hub.approvals.decision_token()
mock_j2.TOKEN = TOKEN  # one token for both mocks
PRIORITIES = ('urgent', 'high', 'medium', 'low')
INVERSE = {'blocks': 'blocked_by', 'blocked_by': 'blocks', 'related': 'related', 'duplicate': 'duplicate'}


V3_FIELDS = (
    ('priority', None),
    ('tags', []),
    ('parent_id', None),
    ('children', []),
    ('relations', []),
    ('approvals', []),
    ('run_requests', []),
)


def with_v3(i):
    """Wave-3 issue fields (docs/api-v3.md § H) with their empty values."""
    for k, v in V3_FIELDS:
        i.setdefault(k, copy.deepcopy(v))
    return i


# Spaces (Jira-style projects, board `spaces`) for the project switcher. The fixture predates them; the mock files each
# task and requirement by its key, requirement and repo, and leaves `seq` out so task IDs stay as the fixture has them.
# Same spaces and colours as the docs mock (mock_docs.py): ACME tickets belong to Shop.
MOCK_SPACES = [('SHOP', 'Shop', '#4c9aff'), ('HUB', 'Agent Hub', '#6cc3e0'), ('MISC', 'Other', '#8c8f94')]
_SPACE_PREFIX = (('SHOP', 'SHOP'), ('ACME', 'SHOP'), ('HUB', 'HUB'))


def _space_of(key, project_id, repo):
    for prefix, k in _SPACE_PREFIX:  # the task's own key first, then its requirement's
        if (key or '').upper().startswith(prefix):
            return k
    for prefix, k in _SPACE_PREFIX:
        if (project_id or '').upper().startswith('P_' + prefix):
            return k
    if repo == 'agent-hub' or project_id == 'p_agent-hub':
        return 'HUB'
    return 'MISC'


def mock_spaces(out):
    """Sets issue / project `space` (when missing) and the board's `spaces` with live counts."""
    for p in out['projects']:
        p.setdefault('space', _space_of(p.get('key') or p['id'][2:], p['id'], (p.get('repos') or [''])[0]))
    for i in out['issues']:
        i.setdefault('space', _space_of(i.get('key'), i.get('project_id'), i.get('repo')))
    live = [i for i in out['issues'] if not i.get('archived')]
    out['spaces'] = [{'key': k, 'name': n, 'color': c,
                      'issue_count': sum(1 for i in live if i['space'] == k),
                      'waiting': sum(1 for i in live if i['space'] == k and (i.get('column') == 'attention' or i.get('ci_red'))),
                      'running': sum(1 for i in live if i['space'] == k and i.get('column') == 'running')}
                     for k, n, c in MOCK_SPACES]


# Design H1: the artboard's sample (design/hierarchy-h1.dc.html) — requirements by theme in space HUB, and the five child
# tasks of HUB-R3 "Jira-style board" split by category. Task numbers are HUB-21…25 (the artboard's HUB-12 / 14 are taken by
# the fixture's own tasks).
H1_PROJECTS = [
    # id, title, theme, rid, body
    ('p_hub-jira', 'Jira-style board', 'Frontend', 'HUB-R3',
     'Board, cards, sidebar and docs space work like Jira; task IDs are links and the details show the project / theme '
     '/ requirement / task path. Agents file their own requirement; the rest lands in Unsorted, where an AI suggests a home.'),
    ('p_hub-docs', 'Docs space D1', 'Frontend', 'HUB-R4', ''),
    ('p_hub-side', 'Sidebar S3', 'Frontend', 'HUB-R5', ''),
    ('p_hub-collab', 'agents report their state + MCP', 'Collaboration', 'HUB-R6', ''),
    ('p_hub-seq', 'by project key', 'Data', 'HUB-R7', ''),
]
H1_TASKS = [
    # id, seq, title, category, source, column, model or ''
    ('i_h1_pm', 22, '[PM] Jira-style board - write down the requirement and acceptance', 'pm', 'agent', 'done', 'Opus 5.5'),
    ('i_h1_design', 23, '[Design] Jira-style board - direction B, sidebar S3, project switcher P2', 'design', 'agent', 'done', 'Opus 5.5'),
    ('i_h1_be', 24, '[Backend] Jira-style board - project keys, subtasks, doc scanning', 'backend', 'agent', 'done', 'Sonnet 5.5'),
    ('i_h1_fe', 21, '[Frontend] Jira-style board - Material 3, S3 sidebar, docs page', 'frontend', 'agent', 'running', 'Opus 5.5'),
    ('i_h1_qa', 25, '[QA] Jira-style board - side-by-side check against the design + e2e', 'qa', 'title', 'todo', ''),
]


def mock_h1(b):
    """Adds the H1 sample and fills every task's category / source and every requirement's H1 fields."""
    now = b['now']
    proto = next(p for p in b['projects'] if p['id'] == 'p_agent-hub')
    new = []
    for pid, title, theme, rid, body in H1_PROJECTS:
        new.append({**copy.deepcopy(proto), 'id': pid, 'key': None, 'title': title, 'pinned': False, 'docs': [],
                    'theme': theme, 'rid': rid, 'seq': int(rid.rsplit('R', 1)[1]), 'body': body, 'space': 'HUB',
                    'source': 'auto:agent', 'evidence': 'declared by the agent itself', 'last_at': now - 600})
    b['projects'] = new + b['projects']
    tmpl = next(i for i in b['issues'] if i['id'] == 'i_hub12')
    now = time.time()  # the mock's clock runs on real time (tick): fresh, so Done shows them
    for n, (iid, seq, title, cat, src, col, model) in enumerate(H1_TASKS):
        ws = []
        if model:
            w = copy.deepcopy(tmpl['workspaces'][0])
            w.update(id='w_' + iid, native_id=iid + '-0000', model=model, state='running' if col == 'running' else 'idle',
                     live=col == 'running', progress=None, report='', branch='hub/h1', last_at=now - 900 + n * 60)
            ws = [w]
        b['issues'].append(with_v3({
            **{k: copy.deepcopy(v) for k, v in tmpl.items() if k not in ('workspaces', 'docs', 'runs')},
            'id': iid, 'key': '', 'title': title, 'type': 'task', 'project_id': 'p_hub-jira', 'repo': 'agent-hub',
            'column': col, 'column_source': 'derived', 'needs': None, 'last_step': '', 'context': None,
            'workspaces': ws, 'docs': [], 'runs': [], 'space': 'HUB', 'seq': seq, 'last_at': now - 900 + n * 60,
            'tags': [], 'relations': [], 'children': [], 'parent_id': None, 'priority': None, 'approvals': [],
            'run_requests': [], 'ci_red': False,
            'category': cat, 'category_source': src, 'claims': [], 'estimate': {'pm': 1, 'design': 2, 'backend': 3,
                                                                                 'frontend': 5}.get(cat),
            'membership': {'source': 'agent', 'evidence': 'declared by the agent itself: filed under requirement', 'locked': False}}))
    agent_set = {'i_hub12': ('backend', 'high'), 'i_acme1924': ('frontend', None)}
    for i in b['issues']:
        i.setdefault('estimate', None)
        i.setdefault('created_at', (i.get('last_at') or now) - 3 * 86400)  # Created on the task page
        if i['id'] in agent_set:
            i['category'], i['category_source'] = agent_set[i['id']][0], 'agent'
            if agent_set[i['id']][1]:
                i['priority'], i['priority_source'] = agent_set[i['id']][1], 'agent'
        if not i.get('category'):
            i['category'], i['category_source'] = K.derive(i)
        i.setdefault('priority_source', 'user' if i.get('priority') else None)
        i.setdefault('tags_source', 'user' if i.get('tags') else None)
    for p in b['projects']:
        p.setdefault('theme', None)
        p.setdefault('body', '')
        p.setdefault('priority', None)
        p.setdefault('eta', {})
        p.setdefault('status_manual', None)
    next(p for p in b['projects'] if p['id'] == 'p_agent-hub')['theme'] = 'Collaboration'
    b['projects'][0]['priority'] = 'medium'
    b['projects'][0]['eta'] = {'pm': '2026-12-10', 'frontend': '2026-12-24', 'qa': '2026-12-15'}
    b['wip'] = {}


# A Google Antigravity (Gemini) conversation discovered on this machine, not filed yet (Unsorted), with two
# sub-agents folded into its task: its card shows the Gemini mark and the filter bar gets a Gemini chip (fictional
# data).
AG_TASK = 'i_ag_cart'


def mock_antigravity(b):
    now = time.time()
    tmpl = next(i for i in b['issues'] if i['id'] == 'i_hub12')
    w = copy.deepcopy(tmpl['workspaces'][0])
    w.update(id='w_ag_aaaaaaaa', source='antigravity', native_id='aaaaaaaa-1111-4111-8111-000000000001',
             title='Cart totals in the checkout', model='gemini-test-pro', state='running', live=True,
             state_guessed=False, state_source='record', progress=None, pages=[], prs=[], report='', needs='',
             branch='feat/cart-totals', worktree='', cwd='~/code/agent-hub', open_url='', context=None,
             last_at=now - 120)
    w.pop('run', None)
    w.pop('chat', None)
    w['vendor'] = 'gemini'
    # two sub-agents of the conversation: helpers on the same task, named after their agent; the newest has no
    # model yet, so its card avatar comes from the source (Antigravity = Gemini)
    helpers = []
    for n, (name, model, live, ago) in enumerate((('verifier', 'gemini-test-pro', False, 300),
                                                 ('monitor', '', True, 30)), 1):
        h = copy.deepcopy(w)
        h.update(id=f'w_ag_bbbbbbb{n}', native_id=f'bbbbbbb{n}-2222-4222-8222-00000000000{n}', title=name,
                 agent_name=name, parent_title=w['title'], model=model, live=live,
                 state='running' if live else 'idle', branch='', last_at=now - ago)
        helpers.append(h)
    b['issues'].append(with_v3({
        **{k: copy.deepcopy(v) for k, v in tmpl.items() if k not in ('workspaces', 'docs', 'runs')},
        'id': AG_TASK, 'key': '', 'title': 'Cart totals in the checkout', 'type': 'task', 'project_id': None,
        'repo': 'agent-hub', 'column': 'running', 'column_source': 'derived', 'needs': None, 'last_step': '',
        'context': None, 'workspaces': [w] + helpers, 'docs': [], 'runs': [], 'space': 'HUB', 'seq': 31,
        'last_at': now - 30,
        'tags': [], 'relations': [], 'children': [], 'parent_id': None, 'priority': None, 'approvals': [],
        'run_requests': [], 'ci_red': False, 'claims': [],
        'membership': {'source': 'inbox', 'evidence': 'no ticket, spawn link or shared branch / PR', 'locked': False}}))
    b['agents'].append({'profile': 'gemini', 'label': 'Gemini', 'running': 2, 'cap': 0})
    b['health'].append({'source': 'antigravity', 'ok': True, 'count': 3, 'note': 'Antigravity: 3 conversations'})


# Unsorted (design R2): several AI suggestions that share a destination, one "new requirement", the folded one-off
# Codex runs with their ready "archive", a task with no suggestion, a task the hub filed itself (Undo), a requirement
# still named after a conversation's first sentence ("Rename with AI"), and a mix of bell events. All fictional.
ONEOFF_ID = 'i_codex_oneoff'
INBOX_TASKS = [
    # id, seq, title, source, model, repo, hours ago, suggestion (action, target, confidence, reason) or None
    # (the Agent Hub ones are less than a day old: the board's Done column shows a day, and spaces.spec counts its cards)
    ('i_in_check', 41, 'Add an Antigravity setup check to the board', 'codex', 'Codex gpt-test', 'agent-hub', 20,
     ('project', 'p_agent-hub', 'high', 'same repo and the hub/ branch prefix')),
    ('i_in_ci', 42, 'Repair the macOS job in CI', 'desktop', 'Opus 5.5', 'agent-hub', 3,
     ('project', 'p_agent-hub', 'high', 'edits the hub workflow files')),
    ('i_in_gif', 43, 'Add a screen recording to the README', 'codex', 'Codex gpt-test', 'agent-hub', 22,
     ('project', 'p_agent-hub', 'high', 'same repo, docs for the hub')),
    ('i_in_de', None, 'Translate the checkout to German', 'antigravity', 'gemini-test-pro', '', 22,
     ('new', 'German checkout', '', 'no requirement covers translations')),
    ('i_in_notes', None, 'Compare two date libraries for the report page', 'desktop', 'Sonnet 5.5', '', 30, None),
]
INBOX_FILED = 'i_in_filed'
RENAME_PROJECT = 'p_in_first'
RENAME_ANSWERS = {RENAME_PROJECT: 'Faster report charts'}


def inbox_ws(tmpl, wid, source, model, title, last_at, state='done'):
    w = copy.deepcopy(tmpl['workspaces'][0])
    w.update(id=wid, source=source, native_id=wid[2:] + '-0000-4000-8000-000000000000', model=model, title=title,
             state=state, live=False, branch='', worktree='', open_url='', progress=None, prs=[], report='',
             last_at=last_at)
    if source == 'antigravity':
        w['vendor'] = 'gemini'
    return w


def inbox_task(tmpl, iid, title, repo, last_at, wss=None, **kw):
    """An Unsorted task shaped like the fixture's own (tmpl), with one finished conversation unless wss is given."""
    base = {k: copy.deepcopy(v) for k, v in tmpl.items() if k not in ('workspaces', 'docs', 'runs')}
    if wss is None:
        wss = [inbox_ws(tmpl, 'w_' + iid[2:], 'codex', 'Codex gpt-test', title, last_at)]
    return with_v3({**base, 'id': iid, 'key': '', 'title': title, 'type': 'task', 'project_id': None,
                    'repo': repo, 'column': 'done', 'column_source': 'derived', 'needs': None, 'ci_red': False,
                    'last_step': '', 'context': None, 'workspaces': wss, 'docs': [], 'runs': [],
                    'archived': False, 'last_at': last_at, 'tags': [], 'relations': [], 'children': [],
                    'parent_id': None, 'priority': None, 'approvals': [], 'run_requests': [], 'claims': [],
                    'membership': {'source': 'inbox', 'evidence': 'no ticket, spawn link or shared branch / PR',
                                   'locked': False}, **kw})


def mock_inbox(b):
    now = time.time()
    tmpl = next(i for i in b['issues'] if i['id'] == 'i_codex_cli')

    def ws(wid, source, model, title, last_at):
        return inbox_ws(tmpl, wid, source, model, title, last_at)

    def task(iid, title, repo, last_at, wss, **kw):
        return inbox_task(tmpl, iid, title, repo, last_at, wss, **kw)

    b['tags'].append({'id': 't_in_docs', 'name': 'Docs', 'color': '#4bce97', 'count': 1})
    for iid, seq, title, source, model, repo, hours, sg in INBOX_TASKS:
        at = now - hours * 3600
        extra = {'space': 'HUB', 'seq': seq} if seq else {}
        b['issues'].append(task(iid, title, repo, at, [ws('w_' + iid[2:], source, model, title, at)], **extra))
        if sg:
            action, target, confidence, reason = sg
            b['inbox_suggestions'].append({
                'issue_id': iid, 'project_id': target if action == 'project' else '', 'evidence': 'AI: ' + reason,
                'source': 'ai', 'action': action, **({'new_title': target} if action == 'new' else {}),
                **({'confidence': confidence} if confidence else {})})
    # three tags on one task: the list keeps two on the line and folds the third into "+1"
    next(i for i in b['issues'] if i['id'] == 'i_in_gif').update(tags=['t_ip_hub', 't_ip_jira', 't_in_docs'],
                                                                 tags_source='user')
    # the folded one-off Codex runs: one card, one row, twelve runs behind it
    runs = [ws(f'w_oneoff{n}', 'codex', 'Codex gpt-test', f'Review change {n}', now - n * 7200) for n in range(1, 4)]
    b['issues'].append(task(ONEOFF_ID, 'One-off Codex runs · 12', '', now - 7200, runs,
                            collapsed={'count': 12, 'issue_ids': [f'i_oneoff{n}' for n in range(1, 13)]},
                            membership={'source': 'inbox', 'evidence': 'No branch, and its source conversation is unknown',
                                        'locked': False}))
    b['inbox_suggestions'].append({'issue_id': ONEOFF_ID, 'project_id': '', 'action': 'archive', 'confidence': 'high',
                                   'evidence': 'No branch, no follow-up · last 7 days'})
    # a task the hub filed itself ten minutes after its agent was asked to
    at = now - 5 * 3600
    b['issues'].append(task(INBOX_FILED, 'Count orders from the counter table', 'acme-data', at,
                            [ws('w_in_filed', 'codex', 'Codex gpt-test', 'Count orders from the counter table', at)],
                            project_id='p_orders',
                            membership={'source': 'ai', 'evidence': 'Filed by AI: same branch as the orders work',
                                        'locked': False, 'filed_at': at + 600}))
    b['inbox_ai'] = {'state': 'done', 'at': now - 2 * 86400 - 40, 'finished_at': now - 2 * 86400, 'cost': 0.23,
                     'count': 9, 'suggested': 4}
    # a requirement nobody named: it still carries the first sentence of the conversation that started it
    old = now - 30 * 86400
    for p in b['projects']:
        # the H1 sample's requirements were named by their agents (they carry a theme); ticket ones by nobody
        p.setdefault('title_source', 'agent' if p.get('theme') else
                     'auto' if (p.get('source') or '').startswith('auto') else 'user')
    b['projects'].append({
        'id': RENAME_PROJECT, 'key': '', 'title': 'please take over the report page chat and make the charts load faster',
        'color': '#8c8f94', 'source': 'auto:spawn', 'evidence': 'spawn tree: 2 related child conversations',
        'pinned': False, 'issue_count': 0, 'repos': [], 'last_at': old, 'archived': False, 'docs': [],
        'title_source': 'auto'})
    b['issues'].append(task('i_in_first', 'Charts on the report page load in one request', '', old,
                            [ws('w_in_first', 'desktop', 'Sonnet 5.5', 'report charts', old)],
                            project_id=RENAME_PROJECT, archived=True,
                            membership={'source': 'spawn', 'evidence': 'spawn tree', 'locked': False}))
    # bell: the three kinds that count (a task that waits now, red CI, a finished and a failed run), a "needs you"
    # whose task no longer waits, and turn ends / other kinds that never count
    ev = [
        ('needs_attention', 'i_local_0f0f0f0f', 'Waiting for your approval · Bash git push', 5),
        ('needs_attention', 'i_in_check', 'Needs you · Codex · agent-hub', 55),
        ('run_done', 'i_hub12', 'Finished · HUB-12 split the P0 core ($0.84)', 20),
        ('run_failed', 'i_hub12', 'Failed · HUB-12 split the P0 core: tests', 90),
        ('turn_done', AG_TASK, 'Turn finished · Cart totals in the checkout', 8),
        ('needs_attention', AG_TASK, 'Needs you · Cart totals in the checkout', 9),
        ('turn_done', AG_TASK, 'Turn finished · Cart totals in the checkout', 10),
        ('turn_done', 'i_in_ci', 'Turn finished · Repair the macOS job in CI', 180),
        ('pr_ready', 'i_shop033', 'Ready to merge · acme-h5#3140', 45),
        ('ai_filed', INBOX_FILED, 'Filed by AI under "Orders total reads the counter table"', 290),
    ]
    for n, (kind, iid, text, minutes) in enumerate(ev):
        b['events'].append({'id': 2001 + n, 'ts': now - minutes * 60, 'kind': kind, 'ref': f'issue:{iid}', 'text': text,
                            'major': False, 'seen': False})


# The task page's sample (design/issue-page.html): HUB-1 "Local agent dashboard" in "Agent Hub local workbench", worked on by
# a dispatched Opus run that reports through hooks, with two finished sub-tasks (HUB-5 frontend, HUB-8 backend) and a merged PR.
IP_TASKS = [
    # id, seq, title, category, column
    ('i_ip_fe', 5, 'Board cards reworked like Jira', 'frontend', 'done'),
    ('i_ip_be', 8, 'hook reports and automatic grouping', 'backend', 'done'),
]


def mock_issue_page(b):
    """Adds the task page's sample task with its sub-tasks (after mock_h1, before the runs are seeded)."""
    now = time.time()
    tmpl = next(i for i in b['issues'] if i['id'] == 'i_hub12')
    run_ws = next(w for w in tmpl['workspaces'] if w['id'] == 'w_r_hub12a')
    desk = next(w for w in tmpl['workspaces'] if w['id'] == 'w_hub12')
    b['tags'] += [{'id': 't_ip_hub', 'name': 'Agent Hub', 'color': '#6cc3e0', 'count': 1},
                  {'id': 't_ip_jira', 'name': 'Jira', 'color': '#579dff', 'count': 1}]
    base = {k: copy.deepcopy(v) for k, v in tmpl.items() if k not in ('workspaces', 'docs', 'runs')}
    common = {'key': '', 'type': 'task', 'project_id': 'p_agent-hub', 'repo': 'agent-hub', 'column_source': 'derived',
              'needs': None, 'last_step': '', 'context': None, 'docs': [], 'space': 'HUB', 'tags': [], 'relations': [],
              'children': [], 'parent_id': None, 'priority': None, 'approvals': [], 'run_requests': [], 'ci_red': False,
              'claims': [], 'estimate': None, 'archived': False, 'state_source': 'hook', 'state_guessed': False,
              'membership': {'source': 'agent', 'evidence': 'declared by the agent itself: filed under requirement', 'locked': False}}
    w = copy.deepcopy(run_ws)
    run = dict(w['run'], id='r_ip_dash', state='running', cost_usd=0.84, budget_usd=None, started_at=now - 252,
               worktree='agent-hub/.claude/worktrees/hub-dashboard', branch='hub/dashboard',
               session_id='ipdash-0000-4000-8000-000000000000')
    w.update(id='w_r_ip_dash', native_id='ipdash-0000-4000-8000-000000000000', model='Opus 5.5', live=True,
             state='running', state_source='hook', branch='hub/dashboard', worktree=run['worktree'], run=run,
             progress=None, report='', last_at=now - 30,
             prs=[{'url': 'https://github.com/example/agent-hub/pull/12', 'repo': 'example/agent-hub', 'number': 12,
                   'title': 'Local agent dashboard', 'state': 'MERGED', 'draft': False, 'ci': {'pass': 3, 'fail': 0},
                   'review': 'APPROVED', 'merge_state': 'CLEAN', 'branch': 'hub/dashboard',
                   'updated_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(now - 3600))}])
    b['issues'].append(with_v3({
        **base, **common, 'id': 'i_ip_dash', 'seq': 1, 'title': 'Local agent dashboard', 'column': 'running',
        'body': 'Group every Claude Code / Codex conversation on this machine by requirement on a Jira-style board; agents report their state, progress and category through hooks and MCP.',
        'workspaces': [w], 'runs': [{k: v for k, v in run.items()}], 'last_at': now - 30, 'created_by': 'auto',
        'children': [t[0] for t in IP_TASKS], 'priority': 'high', 'priority_source': 'user',
        'tags': ['t_ip_hub', 't_ip_jira'], 'tags_source': 'user', 'category': 'frontend', 'category_source': 'agent',
        'estimate': 3, 'created_at': now - 3 * 86400,
        'claims': [{'session': 'ipdash-0000-4000-8000-000000000000', 'agent': 'claude', 'issue_id': 'i_ip_dash',
                    'issue_key': 'HUB-1', 'requirement_id': 'p_agent-hub', 'requirement': 'Agent Hub local workspace',
                    'theme': None, 'text': 'drawing the two missing project icons', 'state': 'running', 'claimed_at': now - 252,
                    'updated_at': now - 30, 'forced': False, 'progress': '90', 'live': True}]}))
    for n, (iid, seq, title, cat, col) in enumerate(IP_TASKS):
        kw = copy.deepcopy(desk)
        kw.update(id='w_' + iid, native_id=iid + '-0000', live=False, state='idle', progress=None, report='',
                  last_at=now - 7200 + n * 60, prs=[])
        b['issues'].append(with_v3({
            **base, **common, 'id': iid, 'seq': seq, 'title': title, 'column': col, 'body': '', 'workspaces': [kw],
            'runs': [], 'last_at': now - 7200 + n * 60, 'parent_id': 'i_ip_dash', 'category': cat,
            'category_source': 'agent', 'created_at': now - 3 * 86400}))


def project_rids(out):
    """Requirement IDs for the fixture's own requirements (after spaces are known), and every requirement's status."""
    used = {}
    for p in out['projects']:
        if p.get('rid'):
            used.setdefault(p['space'], set()).add(p['seq'])
    for p in out['projects']:
        if not p.get('rid'):
            n = 1
            while n in used.setdefault(p['space'], set()):
                n += 1
            used[p['space']].add(n)
            p['seq'], p['rid'] = n, f"{p['space']}-R{n}"
        live = [i for i in out['issues'] if i.get('project_id') == p['id'] and not i.get('archived')]
        derived = ('done' if live and all(i['column'] == 'done' for i in live) else
                   'running' if any(i['column'] != 'todo' for i in live) else 'todo')
        p['status'] = p.get('status_manual') or derived


class Mock:
    def __init__(self, content_port, skin=None, lang='en'):
        self.seed_args = (content_port, skin, lang)  # POST /api/v2/_mock/reset builds the same mock again
        with open(FIXTURE, encoding='utf-8') as fh:
            b = json.load(fh)
        b['_note'] = 'Mock API (scripts/dev/mock_api.py), not real data'
        b['capabilities']['content_port'] = content_port
        b['capabilities']['ui'] = {'skin': skin or 'material3', 'skins': ['board-v2', 'material3'], 'lang': lang,
                                   'langs': ['en', 'zh']}
        b['lang'] = lang
        for i in b['issues']:
            for d in i['docs']:
                d['url'] = f'http://127.0.0.1:{content_port}/d/{d["id"]}/'
        for p in b['projects']:
            for d in p.get('docs', []):
                d['url'] = f'http://127.0.0.1:{content_port}/d/{d["id"]}/'
        b.setdefault('tags', [])
        b.setdefault('approvals', [])
        b.setdefault('run_requests', [])
        for i in b['issues']:
            with_v3(i)
        mock_h1(b)
        mock_issue_page(b)
        mock_antigravity(b)
        mock_inbox(b)
        self.uploads = {}
        self.b = b
        self.content_port = content_port
        self.j2 = mock_j2.WorkspaceMock(self)  # J2
        self.seq = 100
        self.logs = {}
        self.docs = {}
        for i in b['issues']:
            for w in i['workspaces']:
                r = w.get('run')
                if r:
                    self.logs[r['id']] = self.seed_log(r)
                    if r['state'] == 'running':
                        r['_until'] = time.time() + RUN_SECONDS
        for d in self.all_docs():
            self.docs[d['id']] = {
                'id': d['id'],
                'title': d['title'],
                'kind': d['kind'],
                'url': d['url'],
                'html': f'<h1>{html.escape(d["title"])}</h1><p>Sample doc (mock).</p>',
            }
        self.dm = mock_docs.DocsMock(self)  # docs space (design D1)
        self.td = mock_today.TodayMock(self, lambda: self.handle('GET', '/api/v2/board', {}, {}))
        self.tl = mock_timeline.TimelineMock(self)
        self.pl = mock_plans.PlansMock(self)
        self.ss = mock_setup_spend.SetupSpendMock(self)  # Setup check and Spend pages

    # ---- helpers ------------------------------------------------------------------------------
    def nid(self, prefix):
        self.seq += 1
        return f'{prefix}{self.seq}'

    def issue(self, iid):
        return next((i for i in self.b['issues'] if i['id'] == iid), None)

    def project(self, pid):
        return next((p for p in self.b['projects'] if p['id'] == pid), None)

    def all_docs(self):
        seen = {}
        for i in self.b['issues']:
            for d in i['docs']:
                seen.setdefault(d['id'], d)
        for p in self.b['projects']:
            for d in p.get('docs', []):
                seen.setdefault(d['id'], d)
        return list(seen.values())

    def seed_log(self, r):
        t = r.get('started_at') or time.time()
        out = [
            {
                'ts': t,
                'kind': 'system',
                'text': f'Start: {r["model"]} · permissions {r["permission_mode"]} · budget ' + (f'${r["budget_usd"]}' if r['budget_usd'] else 'no cap'),
            },
            {'ts': t + 5, 'kind': 'text', 'text': 'Reading the task description and the related files first.'},
            {'ts': t + 9, 'kind': 'tool', 'text': 'Read web/js/views/panel.js'},
            {'ts': t + 12, 'kind': 'tool', 'text': 'Bash git status --short'},
            {'ts': t + 14, 'kind': 'result', 'text': 'Workspace clean, on ' + (r.get('branch') or 'hub/…') + ''},
        ]
        if r['state'] == 'failed':
            out.append({'ts': t + 900, 'kind': 'error', 'text': r.get('error') or 'Run failed'})
        if r['state'] in ('done', 'stopped'):
            out.append({'ts': t + 600, 'kind': 'system', 'text': 'Stopped' if r['state'] == 'stopped' else 'Done'})
        return out

    def derive(self, i):
        if i.get('column_source') == 'manual':
            return
        ws = i['workspaces']
        waiting = any(a.get('state') == 'pending' for a in i.get('approvals', [])) or any(
            r.get('state') == 'pending' for r in i.get('run_requests', [])
        )
        if waiting or any(w.get('state') == 'waiting' for w in ws) or i.get('ci_red'):
            c = 'attention'
        elif any(w.get('live') or (w.get('run') or {}).get('state') in ('running', 'queued') for w in ws):
            c = 'running'
        elif any(p.get('state') == 'OPEN' for w in ws for p in w.get('prs', [])):
            c = 'review'
        elif not ws:
            c = 'todo'
        else:
            c = 'done'
        i['column'] = mock_rework.column(i) or c

    def profile(self, name):
        return next((p for p in self.b['capabilities']['profiles'] if p['name'] == name), None)

    def recount(self):
        caps = self.b['capabilities']
        for p in caps['profiles']:
            p['running'] = p['queued'] = 0
        for i in self.b['issues']:
            for w in i['workspaces']:
                r = w.get('run')
                if r and r['state'] in ('running', 'queued'):
                    p = self.profile(r['profile'])
                    if p:
                        p['running' if r['state'] == 'running' else 'queued'] += 1
        for a in self.b['agents']:
            p = self.profile(a['profile'])
            if p:
                a['running'] = p['running']
        for t in self.b['tags']:
            t['count'] = sum(1 for i in self.b['issues'] if t['id'] in i.get('tags', []) and not i.get('archived'))
        for i in self.b['issues']:
            i['children'] = [c['id'] for c in self.b['issues'] if c.get('parent_id') == i['id']]
        self.b['approvals'] = [a for i in self.b['issues'] for a in i.get('approvals', []) if a['state'] == 'pending']
        self.b['run_requests'] = [
            r for i in self.b['issues'] for r in i.get('run_requests', []) if r['state'] == 'pending'
        ]
        for p in self.b['projects']:
            p['issue_count'] = sum(
                1 for i in self.b['issues'] if i.get('project_id') == p['id'] and not i.get('archived')
            )

    def tick(self):
        now = time.time()
        for i in self.b['issues']:
            for w in i['workspaces']:
                r = w.get('run')
                if not r:
                    continue
                if r['state'] == 'running':
                    r['cost_usd'] = round(min(r['budget_usd'] or 1e9, r['cost_usd'] + 0.03), 2)
                    log = self.logs.setdefault(r['id'], [])
                    if len(log) < 60:
                        n = len(log)
                        log.append(
                            {
                                'ts': now,
                                'kind': ('tool', 'text', 'result')[n % 3],
                                'text': (f'Edit web/js/file{n}.js', f'Step {n}: one place done, on to the next.', 'ok')[
                                    n % 3
                                ],
                            }
                        )
                    if r.get('_until') and now > r['_until']:
                        r['state'] = 'done'
                        r['ended_at'] = now
                        w['live'] = False
                        w['state'] = 'done'
                        log.append({'ts': now, 'kind': 'system', 'text': 'Done'})
                        self.event('run_done', i, f'{i["title"]} · run finished')
                        self.start_queued()
        for i in self.b['issues']:
            self.derive(i)
        self.recount()
        self.b['now'] = now

    def start_queued(self):
        for i in self.b['issues']:
            for w in i['workspaces']:
                r = w.get('run')
                if r and r['state'] == 'queued' and not self.busy(r['profile'], exclude=r['id']):
                    r['state'] = 'running'
                    r['started_at'] = time.time()
                    r['_until'] = time.time() + RUN_SECONDS
                    w['live'] = True
                    w['state'] = 'running'
                    self.logs[r['id']] = self.seed_log(r)
                    return

    def busy(self, profile, exclude=''):
        p = self.profile(profile)
        n = sum(
            1
            for i in self.b['issues']
            for w in i['workspaces']
            if (w.get('run') or {}).get('profile') == profile
            and w['run']['state'] == 'running'
            and w['run']['id'] != exclude
        )
        return n >= (p or {}).get('cap', 1)

    def event(self, kind, i, text):
        self.b['events'].append(
            {
                'id': int(time.time() * 1000) % 10_000_000,
                'ts': time.time(),
                'kind': kind,
                'ref': f'issue:{i["id"]}',
                'text': text,
                'major': False,
                'seen': False,
            }
        )

    def start_run(self, i, profile, budget, mode, repo=None, rework=False):
        p = self.profile(profile)
        if not p:
            raise ApiErr(400, f'No such profile: {profile}')
        if mode == 'bypassPermissions':
            raise ApiErr(400, 'bypassPermissions is not allowed')
        repo = repo or i.get('repo')
        caps_repo = next((r for r in self.b['capabilities']['repos'] if r['name'] == repo or r['short'] == repo), None)
        if not caps_repo or not caps_repo.get('path'):
            raise ApiErr(400, f'No local checkout of {repo or "(no repo chosen)"} found')
        rid = self.nid('r_')
        slug = (i.get('key') or i['id']).lower()
        queued = self.busy(profile)
        r = {
            'id': rid,
            'state': 'queued' if queued else 'running',
            'profile': profile,
            'model': p['model'],
            'cost_usd': 0.0,
            'budget_usd': budget,
            'permission_mode': mode,
            'worktree': f'{caps_repo["short"]}/.claude/worktrees/hub-{slug}',
            'branch': f'hub/{slug}',
            'started_at': None if queued else time.time(),
            'ended_at': None,
            'error': '',
            'session_id': rid + '-sess',
            'rework': {**mock_rework.EMPTY, 'on': bool(rework), 'rounds': []},
        }
        if not queued:
            r['_until'] = time.time() + RUN_SECONDS
        label = {'opus': 'Opus 5.5', 'sonnet': 'Sonnet 5.5', 'codex': 'Codex gpt-6.3'}.get(profile, p['label'])
        w = {
            'id': 'w_' + rid,
            'source': 'hub-run',
            'native_id': rid,
            'model': label,
            'state': r['state'],
            'live': not queued,
            'branch': r['branch'],
            'worktree': r['worktree'],
            'open_url': '',
            'progress': None,
            'prs': [],
            'report': '',
            'last_at': time.time(),
            'run': r,
        }
        i['workspaces'].append(w)
        i.setdefault('runs', []).append(r)
        self.logs[rid] = (
            self.seed_log(r) if not queued else [{'ts': time.time(), 'kind': 'system', 'text': 'Queued, waiting for a free slot'}]
        )
        self.event('run_start', i, f'{i["title"]} · sent to {p["label"]}')
        return r

    # ---- routes -------------------------------------------------------------------------------
    def handle(self, method, path, q, body):
        seg = [urllib.parse.unquote(s) for s in path.split('/') if s][2:]  # after api/v2
        if method == 'POST' and seg == ['_mock', 'reset']:
            # e2e only: back to the seed data (issues, runs and their clocks, chats, settings, docs), so a test
            # never sees what an earlier one created, moved or switched
            self.__init__(*self.seed_args)
            return {'ok': True}
        self.tick()
        b = self.b
        if method == 'POST' and seg == ['_mock', 'move']:
            # e2e only: a card changes column by itself, the way a session's state change moves it on the next poll
            it = next((i for i in b['issues'] if i['id'] == body.get('id')), None)
            if not it or body.get('column') not in ('todo', 'attention', 'running', 'review', 'done'):
                raise ApiErr(400, 'id / column')
            it['column'] = body['column']
            it['column_source'] = 'manual'  # keep it there (derive() would put a task without sessions back in To do)
            it['last_at'] = time.time()
            return {'ok': True}
        if method == 'POST' and seg == ['_mock', 'inbox']:
            # e2e only: one more Unsorted task of the test's own, with an AI suggestion when `action` is given, or
            # already filed by the hub when `filed` names a requirement. It lives in a space of its own (E2E, not in
            # the switcher), so the per-space counts other specs read stay what they were
            iid = self.nid('i_e2e_in_')
            self.inbox_seq = getattr(self, 'inbox_seq', 500) + 1
            i = inbox_task(next(x for x in b['issues'] if x['id'] == 'i_codex_cli'), iid,
                           str(body.get('title') or iid), 'agent-hub', time.time(),
                           space='E2E', seq=self.inbox_seq)
            if body.get('filed'):
                i['project_id'] = body['filed']
                i['membership'] = {'source': 'ai', 'evidence': 'Filed by AI: e2e', 'locked': False,
                                   'filed_at': time.time()}
            elif body.get('action') in ('project', 'new', 'archive'):
                act = body['action']
                b['inbox_suggestions'].append({
                    'issue_id': iid, 'project_id': body.get('target') if act == 'project' else '',
                    'evidence': 'AI: e2e', 'source': 'ai', 'action': act,
                    **({'new_title': body.get('target')} if act == 'new' else {}),
                    **({'confidence': body['confidence']} if body.get('confidence') else {})})
            b['issues'].append(i)
            return {'ok': True, 'issue_id': iid}
        if method == 'POST' and seg == ['_mock', 'rework']:
            # one task in a state of auto rework's PR card (mock_rework.STATES)
            hub = next(x for x in b['issues'] if x['id'] == 'i_hub12')
            iid = self.nid('i_rework_')
            if body.get('state') not in mock_rework.STATES:
                raise ApiErr(400, 'state')
            i = mock_rework.task(hub, next(w for w in hub['workspaces'] if w.get('run')), iid, body['state'], time.time(), body)
            i.update(space='E2E', seq=int(body.get('seq') or 13))
            b['issues'].append(i)
            return {'ok': True, 'issue_id': iid}
        if method == 'POST' and seg == ['_mock', 'event']:
            # e2e only: one bell event of the given kind for a task
            i = self.issue(body.get('issue_id')) or self.missing('task')
            self.event_seq = getattr(self, 'event_seq', 9000) + 1
            b['events'].append({'id': self.event_seq, 'ts': time.time(), 'kind': str(body.get('kind')),
                                'ref': f'issue:{i["id"]}', 'text': str(body.get('text') or ''), 'major': False,
                                'seen': False})
            return {'ok': True, 'id': self.event_seq}
        if method == 'GET' and len(seg) == 3 and seg[0] == 'workspaces' and seg[2] == 'conversation':
            conv = mock_live.conversation(b, seg[1])
            if not conv:
                raise ApiErr(404, 'This workspace has no conversation to follow')
            return {'conversation': conv}
        if method == 'GET' and seg == ['board']:
            out = copy.deepcopy(b)
            for i in out['issues']:
                for w in i['workspaces']:
                    if w.get('run'):
                        w['run'].pop('_until', None)
                        w['run'].pop('_pending', None)
                for r in i.get('runs', []):
                    r.pop('_until', None)
            self.j2.decorate_board(out)  # J2
            self.td.decorate_board(out)  # Maybe stuck, PR details, merged PRs
            out['docs_count'] = len(self.dm.items) + len(self.all_docs())
            mock_spaces(out)
            project_rids(out)  # design H1
            # sidebar Last 24 hours (design S3): the fixture's events per local hour, as the real board counts its event table
            # (the fixture's events are dated; when all are older than a day, count back from the newest one)
            ref = out['now'] if any(e['ts'] > out['now'] - 86400 for e in out['events']) else max([e['ts'] for e in out['events']] or [out['now']])
            recent = [e['ts'] for e in out['events'] if ref - 86400 < e['ts'] <= ref]
            out['activity_24h'] = [sum(1 for t in recent if time.localtime(t).tm_hour == h) for h in range(24)]
            out['events_24h'] = len(recent)
            return out
        if method == 'GET' and seg == ['search']:
            t = (q.get('q', [''])[0]).strip().lower()
            res = []
            if t:
                for i in b['issues']:
                    hay = ' '.join(
                        filter(
                            None,
                            [i['title'], i.get('key'), i.get('body')]
                            + [w.get('report') or '' for w in i['workspaces']],
                        )
                    ).lower()
                    if t in hay:
                        hit = next((w['report'] for w in i['workspaces'] if t in (w.get('report') or '').lower()), '')
                        res.append(
                            {
                                'kind': 'issue',
                                'id': i['id'],
                                'title': i['title'],
                                'sub': 'mock search',
                                'hit': hit,
                                'href': f'/?issue={i["id"]}',
                            }
                        )
                for d in self.docs.values():
                    if t in d['title'].lower() or t in d['html'].lower():
                        res.append(
                            {
                                'kind': 'doc',
                                'id': d['id'],
                                'title': d['title'],
                                'sub': 'doc body',
                                'hit': '',
                                'href': f'#/d/{d["id"]}',  # as the real server (docs/api-v2.md)
                            }
                        )
            return {'results': res[:30]}
        out = self.dm.handle(method, seg, q, body)  # docs space (design D1)
        if out is not mock_docs.UNHANDLED:
            return out
        out = self.tl.handle(method, seg, q, lambda: self.handle('GET', '/api/v2/board', {}, {}))  # Timeline
        if out is not mock_timeline.UNHANDLED:
            return out
        out = self.td.handle(method, seg, q, body)  # Today
        if out is not mock_today.UNHANDLED:
            return out
        try:  # Split into tasks
            out = self.pl.handle(method, seg, q, body)
        except mock_plans.Err as e:
            raise ApiErr(e.code, e.msg) from None
        if out is not mock_plans.UNHANDLED:
            return out
        try:  # Setup check and Spend pages
            out = self.ss.handle(method, seg, q, body)
        except mock_setup_spend.Err as e:
            raise ApiErr(e.code, e.msg) from None
        if out is not mock_setup_spend.UNHANDLED:
            return out
        if method == 'GET' and len(seg) == 2 and seg[0] == 'runs':
            r = self.find_run(seg[1])
            tail = int(q.get('tail', ['200'])[0])
            return {'run': {k: v for k, v in r.items() if k != '_until'}, 'log': self.logs.get(r['id'], [])[-tail:]}
        if method == 'GET' and len(seg) == 2 and seg[0] == 'docs':
            d = self.docs.get(seg[1])
            if not d:
                raise ApiErr(404, 'No such doc')
            links = [{'issue_id': i['id']} for i in b['issues'] if any(x['id'] == d['id'] for x in i['docs'])]
            links += [
                {'project_id': p['id']} for p in b['projects'] if any(x['id'] == d['id'] for x in p.get('docs', []))
            ]
            return {'doc': {k: v for k, v in d.items() if k != 'html'}, 'links': links}
        if method == 'POST' and seg == ['issues']:
            title = (body.get('title') or '').strip()  # empty is allowed, as in the hub: the task is Untitled until named
            pid = body.get('project_id')
            if pid and not self.project(pid):
                raise ApiErr(404, 'No such requirement')
            iid = self.nid('i_user_')
            i = {
                'id': iid,
                'key': '',
                'title': title,
                'type': 'task',
                'project_id': pid,
                'repo': self.short(body.get('repo')),
                'column': 'todo',
                'column_source': 'derived',
                'needs': '',
                'ci_red': False,
                'last_step': '',
                'context': None,
                'membership': {'source': 'manual' if pid else 'inbox', 'evidence': 'created by hand', 'locked': bool(pid)},
                'state_guessed': False,
                'workspaces': [],
                'docs': [],
                'runs': [],
                'archived': False,
                'created_by': 'user',
                'body': body.get('body') or '',
                'last_at': time.time(),
            }
            with_v3(i)
            if body.get('category') is not None and body['category'] not in K.CATEGORIES:
                raise ApiErr(400, 'category can only be ' + K.menu())
            i['category'], i['category_source'] = (body['category'], 'user') if body.get('category') else K.derive(i)
            i.update(estimate=None, priority_source=None, tags_source=None)
            out = {'ok': True, 'issue_id': iid}
            if body.get('then') == 'dispatch':
                if not body.get('profile'):
                    raise ApiErr(400, 'Choose a profile to dispatch')
                b['issues'].append(i)
                try:
                    out['run'] = self.start_run(
                        i,
                        body['profile'],
                        (float(body['budget_usd']) if body.get('budget_usd') else None),
                        body.get('permission_mode') or 'acceptEdits',
                        body.get('repo'),
                        body.get('rework'),
                    )
                except ApiErr:
                    b['issues'].remove(i)
                    raise
            else:
                b['issues'].append(i)
            self.derive(i)
            return out
        if method == 'PATCH' and len(seg) == 2 and seg[0] == 'issues':
            i = self.issue(seg[1]) or self.missing('task')
            if 'title' in body:
                i['title'] = body['title']
            if 'body' in body:
                i['body'] = body['body']
            if 'column' in body:
                c = body['column']
                if c is None:
                    i['column_source'] = 'derived'
                    self.derive(i)
                elif c in COLS:
                    i['column'] = c
                    i['column_source'] = 'manual'
                else:
                    raise ApiErr(400, f'No such column: {c}')
            if 'archived' in body:
                i['archived'] = bool(body['archived'])
            if 'project_id' in body:
                self.set_project(i, body['project_id'])
            return {'ok': True}
        if method == 'POST' and seg == ['sessions', 'move']:
            src, _, native = (body.get('session') or '').partition(':')
            target = body.get('target')
            owner = next(
                (i for i in b['issues'] for w in i['workspaces'] if w['source'] == src and w['native_id'] == native),
                None,
            )
            if not owner:
                raise ApiErr(404, 'No such conversation')
            w = next(w for w in owner['workspaces'] if w['source'] == src and w['native_id'] == native)
            if target and target.startswith('issue:'):
                dest = self.issue(target[6:]) or self.missing('task')
                owner['workspaces'].remove(w)
                dest['workspaces'].append(w)
                self.derive(dest)
            elif target and target.startswith('project:'):
                if len(owner['workspaces']) > 1:
                    owner['workspaces'].remove(w)
                    ni = copy.deepcopy(owner)
                    ni.update(
                        {
                            'id': self.nid('i_moved_'),
                            'workspaces': [w],
                            'docs': [],
                            'runs': [],
                            'column_source': 'derived',
                        }
                    )
                    b['issues'].append(ni)
                    owner = ni
                self.set_project(owner, target[8:])
            elif target == 'inbox':
                self.set_project(owner, 'inbox')
            elif target is None:
                owner['membership']['locked'] = False
            else:
                raise ApiErr(400, 'Bad target')
            self.derive(owner)
            return {'ok': True}
        if method == 'POST' and seg == ['projects']:
            title = (body.get('title') or '').strip()
            if not title:
                raise ApiErr(400, 'The requirement name cannot be empty')
            pid = self.nid('p_user_')
            b['projects'].append(
                {
                    'id': pid,
                    'key': body.get('key') or '',
                    'title': title,
                    'color': '#6cc3e0',
                    'source': 'manual',
                    'evidence': 'created by hand',
                    'pinned': True,
                    'issue_count': 0,
                    'repos': [],
                    'last_at': time.time(),
                    'archived': False,
                    'docs': [],
                    'title_source': 'user',
                }
            )
            return {'ok': True, 'project_id': pid}
        if method == 'PATCH' and len(seg) == 2 and seg[0] == 'projects':
            p = self.project(seg[1]) or self.missing('requirement')
            if body.get('status') not in (None, 'todo', 'running', 'done'):
                raise ApiErr(400, 'status can only be todo / running / done or null')
            for k in ('title', 'pinned', 'archived', 'theme', 'body', 'priority'):
                if k in body:
                    p[k] = body[k]
            if 'title' in body:
                p['title_source'] = 'user'
            if 'status' in body:
                p['status_manual'] = body['status']
            if 'theme' in body:
                p['theme_manual'] = True
            if 'eta' in body:
                eta = dict(p.get('eta') or {})
                for c, d in (body['eta'] or {}).items():
                    if d:
                        eta[c] = d
                    else:
                        eta.pop(c, None)
                p['eta'] = eta
            return {'ok': True}
        if method == 'POST' and seg == ['inbox', 'classify']:
            n = sum(1 for i in b['issues'] if not i.get('project_id') and not i.get('archived'))
            b['inbox_ai'] = {'state': 'done', 'at': time.time(), 'finished_at': time.time(), 'cost': 0.11, 'count': n,
                             'suggested': len(b['inbox_suggestions'])}
            return {'ok': True, 'started': True, 'message': f'The AI started sorting {n} tasks'}
        if method == 'POST' and seg == ['inbox', 'autofile', 'undo']:
            i = self.issue(body.get('issue_id')) or self.missing('task')
            had = (i.get('membership') or {}).get('source') == 'ai'
            if had:
                i['project_id'] = None
                i['membership'] = {'source': 'inbox', 'evidence': 'filing undone', 'locked': False}
            return {'ok': True, 'undone': had}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'projects' and seg[2] == 'suggest-name':
            p = self.project(seg[1]) or self.missing('requirement')
            return {'ok': True, 'name': RENAME_ANSWERS.get(p['id'], 'A short name'), 'cost': 0.02}
        if method == 'POST' and seg == ['inbox', 'accept']:
            i = self.issue(body.get('issue_id')) or self.missing('task')
            self.set_project(i, body.get('project_id'))
            b['inbox_suggestions'] = [s for s in b['inbox_suggestions'] if s['issue_id'] != i['id']]
            return {'ok': True}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'issues' and seg[2] == 'dispatch':
            i = self.issue(seg[1]) or self.missing('task')
            r = self.start_run(
                i,
                body.get('profile'),
                (float(body['budget_usd']) if body.get('budget_usd') else None),
                body.get('permission_mode') or 'acceptEdits',
                body.get('repo'),
                body.get('rework'),
            )
            if body.get('note'):
                self.logs[r['id']].insert(1, {'ts': time.time(), 'kind': 'system', 'text': 'More details: ' + body['note']})
            if body.get('images'):
                self.logs[r['id']].insert(
                    1, {'ts': time.time(), 'kind': 'system', 'text': f'{len(body["images"])} images attached'}
                )
            self.derive(i)
            return {'ok': True, 'run': {k: v for k, v in r.items() if k != '_until'}}
        if len(seg) == 3 and seg[0] == 'workspaces' and seg[2] == 'handover':
            i, w = next(((i, w) for i in b['issues'] for w in i['workspaces'] if w['id'] == seg[1]), (None, None))
            if not w:
                raise ApiErr(404, 'No such workspace')
            run = w.get('run') or {}
            active = run.get('state') in ('queued', 'running')
            if method == 'GET':
                branch = w.get('branch') or 'main'
                return {
                    'wid': w['id'], 'issue_id': i['id'], 'who': w['model'], 'vendor': w.get('vendor') or '',
                    'stops': active, 'live': bool(w.get('live') and not run), 'missing': [],
                    'code': [{'repo': i.get('repo') or 'agent-hub', 'branch': branch, 'base': 'origin/main', 'commit': '4f1c2d9ab0',
                              'commit_count': 3, 'files': ['src/board.ts', 'src/board.test.ts'], 'big': False}],
                    'brief': f"## Handed over from {w['model']}\n\nAnother agent worked on this task before you.\n\n"
                             f"### What the user asked\n> {i['title']}",
                }
            if method == 'POST':
                if active:
                    run.update(state='stopped', ended_at=time.time())
                    w.update(state='stopped', live=False)
                r = self.start_run(i, body.get('profile'), body.get('budget_usd'), body.get('permission_mode') or 'auto', i.get('repo') or 'agent-hub', body.get('rework'))
                r['handover'] = {'wid': w['id'], 'who': w['model'], 'at': time.time()}
                return {'run': r}
        r = mock_rework.handle(self, seg, body, RUN_SECONDS) if method == 'POST' else None
        if r:
            self.derive(next(i for i in b['issues'] for w in i['workspaces'] if w.get('run') is r))
            return {'run': {k: v for k, v in r.items() if k[0] != '_'}}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'runs' and seg[2] == 'stop':
            r = self.find_run(seg[1])
            if r['state'] not in ('running', 'queued'):
                raise ApiErr(409, 'This run has already stopped')
            r['state'] = 'stopped'
            r['ended_at'] = time.time()
            for i in b['issues']:
                for w in i['workspaces']:
                    if w.get('run') is r:
                        w['live'] = False
                        w['state'] = 'stopped'
            self.logs.setdefault(r['id'], []).append({'ts': time.time(), 'kind': 'system', 'text': 'You stopped this run'})
            self.start_queued()
            return {'ok': True}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'runs' and seg[2] == 'message':
            r = self.find_run(seg[1])
            text = (body.get('text') or '').strip()
            if not text:
                raise ApiErr(400, 'The message cannot be empty')
            if r['state'] in ('running', 'queued'):
                # like the real hub: into the same run, sent as its next turn once this one ends
                r.setdefault('_pending', []).append(text)
                return {'ok': True, 'run': {'state': r['state'], 'turn': r.get('turn') or 1}}
            r['state'] = 'running'
            r['ended_at'] = None
            r['error'] = ''
            r['_until'] = time.time() + RUN_SECONDS
            for i in b['issues']:
                for w in i['workspaces']:
                    if w.get('run') is r:
                        w['live'] = True
                        w['state'] = 'running'
                        w['report'] = ''
            self.logs.setdefault(r['id'], []).append({'ts': time.time(), 'kind': 'system', 'text': 'You said: ' + text})
            return {'ok': True}
        if method == 'POST' and seg == ['docs']:
            title = (body.get('title') or '').strip()  # empty is allowed, as in the hub: the task is Untitled until named
            path = body.get('path') or ''
            content = body.get('content')
            if path:
                path = os.path.expanduser(path)
                if not os.path.isabs(path) or not os.path.isfile(path):
                    raise ApiErr(400, f'File not found: {path}')
                content = open(path, encoding='utf-8', errors='replace').read()
            if content is None:
                raise ApiErr(400, 'Give a file path or content')
            if body.get('format') == 'md':
                content = '<pre style="white-space:pre-wrap;font:14px/1.6 system-ui">' + html.escape(content) + '</pre>'
            did = self.nid('d_')
            url = f'http://127.0.0.1:{self.content_port}/d/{did}/'
            d = {'id': did, 'title': title, 'kind': body.get('kind') or 'note', 'url': url}
            self.docs[did] = dict(d, html=content)
            if body.get('issue_id'):
                (self.issue(body['issue_id']) or self.missing('task'))['docs'].append(d)
            elif body.get('project_id'):
                (self.project(body['project_id']) or self.missing('requirement')).setdefault('docs', []).append(d)
            return {'ok': True, 'doc_id': did, 'url': url}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'docs' and seg[2] == 'link':
            d = self.docs.get(seg[1]) or self.missing('doc')
            ref = {k: v for k, v in d.items() if k in ('id', 'title', 'kind', 'url')}
            owner = self.issue(body['issue_id']) if body.get('issue_id') else self.project(body.get('project_id'))
            if not owner:
                self.missing('task or requirement')
            lst = owner.setdefault('docs', [])
            if body.get('unlink'):
                owner['docs'] = [x for x in lst if x['id'] != d['id']]
            elif not any(x['id'] == d['id'] for x in lst):
                lst.append(ref)
            return {'ok': True}
        if method == 'POST' and seg == ['events', 'seen']:
            ids = set(body.get('ids') or [])
            for e in b['events']:
                if e['id'] in ids:
                    e['seen'] = True
            return {'ok': True}
        out = self.handle_v3(method, seg, q, body)
        if out is not None:
            return out
        try:  # J2
            out = self.j2.handle(method, seg, q, body)
        except mock_j2.Err as e:
            raise ApiErr(e.code, e.msg) from None
        if out is not mock_j2.UNHANDLED:
            return out
        raise ApiErr(404, f'The mock API has no {method} {path}')

    # ---- wave 3 (docs/api-v3.md § G/H) -------------------------------------------------------------------
    def tag(self, tid):
        return next((t for t in self.b['tags'] if t['id'] == tid), None)

    def tag_by_name(self, name):
        return next((t for t in self.b['tags'] if t['name'].lower() == str(name).lower()), None)

    def new_tag(self, name, color=None):
        name = (name or '').strip()
        if not name:
            raise ApiErr(400, 'A tag name cannot be empty')
        t = {'id': self.nid('t_'), 'name': name, 'color': color or '#738496', 'count': 0}
        self.b['tags'].append(t)
        return t

    def find_approval(self, aid):
        for i in self.b['issues']:
            for a in i.get('approvals', []):
                if a['id'] == aid:
                    return i, a
        raise ApiErr(404, f'No such approval request: {aid}')

    def find_request(self, rid):
        for i in self.b['issues']:
            for r in i.get('run_requests', []):
                if r['id'] == rid:
                    return i, r
        raise ApiErr(404, f'No such dispatch request: {rid}')

    def handle_v3(self, method, seg, q, body):
        b = self.b
        if method == 'GET' and seg == ['tags']:
            return {'tags': b['tags']}
        if method == 'POST' and seg == ['tags']:
            if self.tag_by_name(body.get('name')):
                raise ApiErr(409, 'This tag already exists')
            return {'ok': True, 'tag': self.new_tag(body.get('name'), body.get('color'))}
        if method in ('PATCH', 'POST') and len(seg) == 3 and seg[0] == 'issues' and seg[2] == 'meta':
            i = self.issue(seg[1]) or self.missing('task')
            keys = [k for k in ('priority', 'tags', 'parent_id', 'category', 'estimate') if k in body]
            if not keys:
                raise ApiErr(400, 'Nothing to change (priority / tags / parent_id / category / estimate)')
            if body.get('category') is not None and body['category'] not in K.CATEGORIES:
                raise ApiErr(400, 'category can only be ' + K.menu())
            if 'estimate' in body and body['estimate'] is not None and not isinstance(body['estimate'], (int, float)):
                raise ApiErr(400, 'estimate must be a number or null')
            if 'priority' in body and body['priority'] is not None and body['priority'] not in PRIORITIES:
                raise ApiErr(400, 'priority can only be urgent / high / medium / low or null')
            if 'tags' in body:
                if not isinstance(body['tags'], list) or not all(isinstance(t, str) for t in body['tags']):
                    raise ApiErr(400, 'tags must be a list of tag ids')
                for t in body['tags']:
                    if not self.tag(t):
                        raise ApiErr(404, f'No such tag: {t}')
            pid = body.get('parent_id')
            if pid:
                self.issue(pid) or self.missing('parent task')
                x = pid
                while x:
                    if x == i['id']:
                        raise ApiErr(400, 'A parent task cannot be the task itself or one of its subtasks')
                    x = (self.issue(x) or {}).get('parent_id')
            if 'priority' in body:
                i['priority'] = body['priority']
                i['priority_source'] = 'user' if body['priority'] else None
            if 'tags' in body:
                i['tags'] = list(dict.fromkeys(body['tags']))
                i['tags_source'] = 'user' if i['tags'] else None
            if 'category' in body:
                if body['category']:
                    i['category'], i['category_source'] = body['category'], 'user'
                else:
                    i['category'], i['category_source'] = K.derive({**i, 'category': None})
            if 'estimate' in body:
                i['estimate'] = body['estimate']
            if 'parent_id' in body:
                i['parent_id'] = pid or None
            self.recount()
            return {'ok': True, 'issue_id': i['id'], 'changed': keys}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'issues' and seg[2] == 'tags':
            i = self.issue(seg[1]) or self.missing('task')
            t = self.tag(body.get('tag_id')) if body.get('tag_id') else self.tag_by_name(body.get('name'))
            if not t and body.get('tag_id'):
                raise ApiErr(404, 'No such tag')
            t = t or self.new_tag(body.get('name'), body.get('color'))
            if t['id'] not in i['tags']:
                i['tags'].append(t['id'])
            self.recount()
            return {'ok': True, 'tag': t}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'issues' and seg[2] == 'relations':
            i = self.issue(seg[1]) or self.missing('task')
            typ = body.get('type')
            if typ not in INVERSE:
                raise ApiErr(400, 'type can only be blocks / blocked_by / related / duplicate')
            other = self.issue(body.get('issue_id')) or self.missing('task')
            if other['id'] == i['id']:
                raise ApiErr(400, 'A task cannot be linked to itself')
            old = next((r for r in i['relations'] if r['type'] == typ and r['issue_id'] == other['id']), None)
            if old:
                return {'ok': True, 'relation': old}
            rid = self.nid('rl_')
            r = {'id': rid, 'type': typ, 'issue_id': other['id']}
            i['relations'].append(r)
            other['relations'].append({'id': rid, 'type': INVERSE[typ], 'issue_id': i['id']})
            return {'ok': True, 'relation': r}
        if method == 'DELETE' and len(seg) == 2 and seg[0] == 'relations':
            found = False
            for i in b['issues']:
                n = len(i['relations'])
                i['relations'] = [r for r in i['relations'] if r['id'] != seg[1]]
                found = found or len(i['relations']) != n
            if not found:
                raise ApiErr(404, 'No such link')
            return {'ok': True}
        if method == 'GET' and seg == ['approvals']:
            return {'approvals': b['approvals']}
        if method == 'POST' and seg == ['approvals']:
            # what `bin/hub mcp` sends for a run in permission mode approve (needs X-Agent-Hub-Caller: mcp)
            if getattr(self, 'request_caller', None) != 'mcp':
                raise ApiErr(403, 'This endpoint is for the agent_hub MCP only (missing X-Agent-Hub-Caller: mcp)')
            tool = (body.get('tool_name') or '').strip()
            if not tool:
                raise ApiErr(400, 'Missing tool_name')
            run = self.find_run(body.get('run_id') or '')
            owner = next(i for i in b['issues'] for w in i['workspaces'] if w.get('run') is run)
            inp = body.get('input') or {}
            summary = inp.get('command') or inp.get('file_path') or json.dumps(inp, ensure_ascii=False)[:200]
            a = {
                'id': self.nid('ap_'),
                'run_id': run['id'],
                'tool': tool,
                'summary': summary,
                'input_summary': summary,
                'state': 'pending',
                'remember': False,
                'requested_by': run['id'],
                'message': '',
                'created_at': time.time(),
                'decided_at': None,
                'issue_id': owner['id'],
            }
            owner['approvals'].append(a)
            for w in owner['workspaces']:
                if w.get('run') is run:
                    w['state'] = 'waiting'
                    w['report'] = f'Waiting for your approval: {tool} {summary}'
            self.derive(owner)
            self.recount()
            return {'ok': True, 'approval': a}
        if method == 'POST' and len(seg) == 2 and seg[0] == 'approvals':
            self.need_token()
            i, a = self.find_approval(seg[1])
            if a['state'] != 'pending':
                raise ApiErr(409, 'This approval request was already handled')
            if body.get('decision') not in ('allow', 'deny'):
                raise ApiErr(400, 'decision can only be allow or deny')
            a['state'] = 'allowed' if body['decision'] == 'allow' else 'denied'
            a['remember'] = bool(body.get('remember')) and a['state'] == 'allowed'
            a['decided_at'] = time.time()
            for w in i['workspaces']:
                if (w.get('run') or {}).get('id') == a['run_id']:
                    w['state'] = 'running'
                    w['report'] = ('Allowed ' if a['state'] == 'allowed' else 'Denied ') + a['tool']
                    self.logs.setdefault(a['run_id'], []).append(
                        {
                            'ts': time.time(),
                            'kind': 'system',
                            'text': w['report'] + (' · allowed for the rest of this run' if a['remember'] else ''),
                        }
                    )
            i['approvals'] = [x for x in i['approvals'] if x['state'] == 'pending']
            self.derive(i)
            self.recount()
            return {'ok': True, 'approval': a}
        if method == 'GET' and seg == ['run-requests']:
            return {'run_requests': b['run_requests']}
        if method == 'POST' and seg == ['run-requests']:
            i = self.issue(body.get('issue_id')) or self.missing('task')
            if not self.profile(body.get('profile')):
                raise ApiErr(400, f'No such profile: {body.get("profile")}')
            r = {
                'id': self.nid('rq_'),
                'issue_id': i['id'],
                'profile': body['profile'],
                'budget_usd': body.get('budget_usd'),
                'note': body.get('note') or '',
                'requested_by': body.get('requested_by') or 'agent',
                'state': 'pending',
                'run_id': None,
                'error': None,
                'created_at': time.time(),
                'decided_at': None,
            }
            i['run_requests'].append(r)
            self.derive(i)
            self.recount()
            return {'ok': True, 'run_request': r}
        if method == 'POST' and len(seg) == 3 and seg[0] == 'run-requests' and seg[2] in ('approve', 'reject'):
            self.need_token()
            i, r = self.find_request(seg[1])
            if r['state'] != 'pending':
                raise ApiErr(409, 'This dispatch request was already handled')
            run = None
            if seg[2] == 'approve':
                budget = body.get('budget_usd', r.get('budget_usd'))
                if budget is not None and (not isinstance(budget, (int, float)) or isinstance(budget, bool) or budget <= 0):
                    raise ApiErr(400, 'budget_usd must be a number (dollars)')
                try:
                    run = self.start_run(i, r['profile'], float(budget), body.get('permission_mode') or 'acceptEdits')
                except ApiErr as e:
                    r['error'] = e.msg
                    raise
                r.update(state='approved', run_id=run['id'], decided_at=time.time(), error=None)
            else:
                r.update(state='rejected', decided_at=time.time())
            i['run_requests'] = [x for x in i['run_requests'] if x['state'] == 'pending']
            self.derive(i)
            self.recount()
            out = {'ok': True, 'run_request': r}
            if run:
                out['run'] = {k: v for k, v in run.items() if k != '_until'}
            return out
        if method == 'POST' and seg == ['uploads']:
            mime = body.get('mime') or ''
            if mime not in ('image/png', 'image/jpeg', 'image/gif', 'image/webp'):
                raise ApiErr(400, 'Only png / jpg / gif / webp images are accepted')
            data = body.get('data_base64') or ''
            if not isinstance(data, str) or len(data) * 3 // 4 > 10 * 1024 * 1024:
                raise ApiErr(400, 'The image is over 10 MB')
            uid = self.nid('up_')
            name = re.sub(r'[^A-Za-z0-9._-]+', '_', body.get('name') or 'image')[:80]
            self.uploads[uid] = {'name': name, 'mime': mime, 'bytes': len(data) * 3 // 4}
            return {'ok': True, 'id': uid, 'path': f'/mock-uploads/{uid}/{name}', 'url': f'/api/v2/uploads/{uid}'}
        return None

    def need_token(self):
        if getattr(self, 'request_token', None) != TOKEN:
            raise ApiErr(403, 'Needs the confirmation token from the board page (X-Agent-Hub-Token); act from the board page')

    def short(self, repo):
        r = next((x for x in self.b['capabilities']['repos'] if x['name'] == repo), None)
        return r['short'] if r else repo

    def set_project(self, i, pid):
        if pid is None:
            i['membership']['locked'] = False
            return
        if pid == 'inbox':
            i['project_id'] = None
        else:
            if not self.project(pid):
                raise ApiErr(404, 'No such requirement')
            i['project_id'] = pid
        i['membership'] = {'source': 'manual', 'evidence': 'put here by you', 'locked': True}

    def find_run(self, rid):
        for i in self.b['issues']:
            for w in i['workspaces']:
                if (w.get('run') or {}).get('id') == rid:
                    return w['run']
        raise ApiErr(404, 'No such run')

    @staticmethod
    def err(code, msg):
        return ApiErr(code, msg)

    def missing(self, what):
        raise ApiErr(404, f'No such {what}')


class ApiErr(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code
        self.msg = msg


def make_app(mock, port, static_dir=None, extra_origins=()):
    allowed = {f'http://127.0.0.1:{port}', f'http://localhost:{port}', *extra_origins}

    class App(BaseHTTPRequestHandler):
        def log_message(self, fmt, *a):
            pass

        head_only = False

        def send(self, code, data, ctype='application/json; charset=utf-8'):
            raw = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            if not self.head_only:
                self.wfile.write(raw)

        def do_HEAD(self):
            # Next.js prefetches export segments (*.txt) with HEAD first; the real server must answer it too.
            self.head_only = True
            self.do_GET()

        def api(self, method):
            u = urllib.parse.urlsplit(self.path)
            body = {}
            if method != 'GET':
                origin = self.headers.get('Origin')
                if self.headers.get('X-Agent-Hub') != '1' or (origin and origin not in allowed):
                    return self.send(403, {'ok': False, 'error': 'Writes must come from the board (missing X-Agent-Hub, or wrong origin)'})
                n = int(self.headers.get('Content-Length') or 0)
                try:
                    body = json.loads(self.rfile.read(n) or b'{}')
                except ValueError:
                    return self.send(400, {'ok': False, 'error': 'The request body is not JSON'})
                if method == 'DELETE':  # J2: like app.py, a DELETE query fills missing body keys (?confirm=1)
                    for k, v in urllib.parse.parse_qs(u.query).items():
                        body.setdefault(k, v[0])
            try:
                with LOCK:
                    mock.request_token = self.headers.get('X-Agent-Hub-Token')
                    mock.request_caller = self.headers.get('X-Agent-Hub-Caller')
                    mock.j2.headers = dict(self.headers.items())  # J2
                    out = mock.handle(method, u.path, urllib.parse.parse_qs(u.query), body)
            except ApiErr as e:
                return self.send(e.code, {'ok': False, 'error': e.msg})
            if method == 'GET' and u.path == '/api/v2/board':
                raw = json.dumps(out, ensure_ascii=False, sort_keys=True).encode('utf-8')
                # the clock alone does not make a new board
                same = json.dumps({k: v for k, v in out.items() if k != 'now'}, ensure_ascii=False, sort_keys=True)
                tag = '"' + hashlib.sha1(same.encode('utf-8')).hexdigest()[:16] + '"'
                if self.headers.get('If-None-Match') == tag:
                    self.send_response(304)
                    self.send_header('ETag', tag)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(raw)))
                self.send_header('ETag', tag)
                self.send_header('Cache-Control', 'no-cache')
                self.end_headers()
                self.wfile.write(raw)
                return
            self.send(200, out)

        def board_stream(self):
            self.close_connection = True
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
            self.send_header('Cache-Control', 'no-cache')
            self.end_headers()
            sent = None
            try:
                while True:
                    with LOCK:
                        out = mock.handle('GET', '/api/v2/board', {}, {})
                        same = json.dumps({k: v for k, v in out.items() if k != 'now'}, ensure_ascii=False, sort_keys=True)
                    tag = hashlib.sha1(same.encode('utf-8')).hexdigest()[:16]
                    self.wfile.write(f'event: board\ndata: {json.dumps({"tag": tag})}\n\n'.encode() if tag != sent else b': still here\n\n')
                    self.wfile.flush()
                    sent = tag
                    time.sleep(0.5)
            except OSError:
                pass  # the browser went away

        def do_GET(self):
            u = urllib.parse.urlsplit(self.path)
            # J2: SSE chat stream and uploaded images (outside the lock: the stream stays open)
            if mock_j2.serve_stream(self, mock.j2, u.path, u.query) or mock_j2.serve_upload(self, mock.j2, u.path):
                return
            if mock_live.serve(self, mock, u.path, u.query):
                return
            if u.path == '/api/v2/board/stream':
                return self.board_stream()
            if u.path.startswith('/api/v2/'):
                return self.api('GET')
            if not static_dir:
                return self.send(
                    404,
                    b'No such address (the mock API serves only /api/v2/*; add --static to serve the front end)',
                    'text/plain; charset=utf-8',
                )
            f = static_file(static_dir, u.path)
            if not f:
                f = os.path.join(static_dir, '404.html')
                if not os.path.isfile(f):
                    return self.send(404, b'not found', 'text/plain')
                with open(f, 'rb') as fh:
                    return self.send(404, fh.read(), TYPES['.html'])
            with open(f, 'rb') as fh:
                raw = fh.read()
            if f.endswith('.html') and b'name="agent-hub-token"' not in raw:
                # like the real server (agent_hub/server/app.py): the decision token goes into every served page
                raw = re.sub(
                    rb'(<head[^>]*>)',
                    rb'\g<1><meta name="agent-hub-token" content="' + TOKEN.encode() + rb'">',
                    raw,
                    count=1,
                )
            if f.endswith('.html'):  # like the real server: the configured language on <html data-lang>
                lang = mock.b.get('lang', 'en').encode()
                raw = raw.replace(b'<html', b'<html data-lang="' + lang + b'"', 1)
            self.send(200, raw, TYPES.get(os.path.splitext(f)[1], 'application/octet-stream'))

        def do_DELETE(self):
            self.api('DELETE')

        def do_POST(self):
            self.api('POST')

        def do_PATCH(self):
            self.api('PATCH')

    return App


def static_file(root, path):
    """How the Python server is meant to serve the Next.js export (trailingSlash: false): /x -> x.html, / -> index.html."""
    root = os.path.realpath(root)
    rel = urllib.parse.unquote(path).lstrip('/')
    for cand in ([rel] if rel else []) + [rel + '.html' if rel else 'index.html', os.path.join(rel, 'index.html')]:
        f = os.path.realpath(os.path.join(root, cand))
        if (f == root or f.startswith(root + os.sep)) and os.path.isfile(f):
            return f
    return None


def make_content(mock):
    class Content(BaseHTTPRequestHandler):
        def log_message(self, fmt, *a):
            pass

        def do_GET(self):
            parts = [p for p in self.path.split('/') if p]
            if parts[:1] == ['preview']:  # J2: what a workspace's dev server "serves" in the preview tab
                raw = mock_j2.PREVIEW_PAGE.encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return
            d = mock.docs.get(parts[1]) if len(parts) >= 2 and parts[0] == 'd' else None
            if not d:
                self.send_response(404)
                self.end_headers()
                return
            page = (
                d['html']
                if '<html' in d['html'].lower()
                else (
                    '<!DOCTYPE html><meta charset="utf-8"><body style="font:15px/1.6 system-ui;padding:24px;color:#172b4d;background:#fff">'
                    + d['html']
                )
            )
            raw = page.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    return Content


class Server(ThreadingHTTPServer):
    # The default listen backlog (5) resets connections when a browser fetches the export's chunks in parallel.
    request_queue_size = 128
    daemon_threads = True

    def server_bind(self):
        # HTTPServer.server_bind looks up the host's DNS name between bind and listen. Where reverse DNS is slow
        # (macOS CI runners) the port is taken but nothing answers. The name is never used here.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=18962)
    ap.add_argument('--content-port', type=int, default=18963)
    ap.add_argument('--static', help='serve this built export (e.g. packages/web/out) at /')
    ap.add_argument('--allow-origin', action='append', default=[], help='extra Origin allowed for writes (next dev)')
    ap.add_argument('--skin', choices=('board-v2', 'material3'), help='capabilities.ui.skin to report')
    ap.add_argument('--lang', choices=('en', 'zh'), default='en',
                    help='ui.lang to report (the fictional data is English either way)')
    ap.add_argument('--stdin-lifeline', action='store_true',
                    help='exit when stdin closes (the e2e worker that started this mock is gone)')
    a = ap.parse_args()
    # Bind first, build the mock after: with --port 0 / --content-port 0 the system picks free ports (printed
    # below), which is how each e2e worker gets a mock of its own without two runs ever sharing a port.
    content = Server(('127.0.0.1', a.content_port), BaseHTTPRequestHandler)
    content_port = content.server_address[1]
    mock = Mock(content_port, a.skin, a.lang)
    content.RequestHandlerClass = make_content(mock)
    threading.Thread(target=content.serve_forever, daemon=True).start()
    app = Server(('127.0.0.1', a.port), BaseHTTPRequestHandler)
    port = app.server_address[1]
    app.RequestHandlerClass = make_app(mock, port, a.static, a.allow_origin)
    if a.stdin_lifeline:
        threading.Thread(target=lambda: (sys.stdin.read(), os._exit(0)), daemon=True).start()
    print(f'Mock API: http://127.0.0.1:{port}/  content port: {content_port}', flush=True)
    app.serve_forever()


if __name__ == '__main__':
    main()
