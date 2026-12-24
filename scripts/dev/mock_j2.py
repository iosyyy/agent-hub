"""Development-only mock routes for the workspace UI (track J2): git and review (§ G), workspace operations, settings,
tags, worktrees (§ I), chats with SSE (§ K) and approvals (§ H decisions), uploads. NOT part of the product.

Hooked into scripts/dev/mock_api.py through a few clearly marked lines (Mock.__init__, Mock.handle, the HTTP handler);
everything else lives here so the board track's edits to mock_api.py merge cleanly. Replies follow the real routes'
shapes (agent_hub/server/routes_git.py, routes_workspace.py, routes_chat.py, routes_issues.py), seeded with the data
the drafts design/v2-workspace.html and design/m3-workspace.html show.

Settings carry `ui: {skin, skins}` and `config_path`, and PATCH /api/v2/settings accepts {"ui": {"skin": …}}, like
agent_hub/settings.py.
"""

import base64
import copy
import json
import re
import secrets
import threading
import time
import urllib.parse

UNHANDLED = object()
TOKEN = None  # set by mock_api.py to its own TOKEN so both mocks accept the one token stamped into pages
NEVER_MERGE = 'By your rules, PRs are not merged'
CONFIG_PATH = '~/.claude/live-hub/config.json'
CHAT_STEP_S = 0.05


class Err(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code
        self.msg = msg


# ---------------------------------------------------------------- seed data (the drafts show the same)

DIFF_FILES = [
    {'path': 'agent_hub/server/writes.py', 'old_path': None, 'status': 'M', 'adds': 18, 'dels': 4, 'binary': False},
    {'path': 'tests/test_writes.py', 'old_path': None, 'status': 'A', 'adds': 9, 'dels': 0, 'binary': False},
    {'path': 'web/css/app.css', 'old_path': None, 'status': 'M', 'adds': 3, 'dels': 1, 'binary': False},
    {'path': 'web/js/views/panel.js', 'old_path': None, 'status': 'M', 'adds': 6, 'dels': 2, 'binary': False},
]


def _hunk(header, a, b, rows):
    out = []
    for t, text in rows:
        if t == ' ':
            out.append({'t': ' ', 'a': a, 'b': b, 'text': text})
            a += 1
            b += 1
        elif t == '-':
            out.append({'t': '-', 'a': a, 'b': None, 'text': text})
            a += 1
        else:
            out.append({'t': '+', 'a': None, 'b': b, 'text': text})
            b += 1
    return {'header': header, 'lines': out}


HUNKS = {
    'web/js/views/panel.js': [
        _hunk(
            '@@ -40,9 +40,13 @@ export function panel(issue) {',
            40,
            40,
            [
                (' ', '  const ws = issue.workspaces;'),
                (' ', "  const row = el('div', 'btnrow');"),
                ('-', "  row.append(button('Message the agent', { disabled: true }));"),
                ('-', "  row.append(button('Stop', { disabled: true }));"),
                ('+', "  const run = ws.find((w) => w.run)?.run;"),
                (
                    '+',
                    "  row.append(button('Message the agent', { disabled: !run, onClick: () => openMessage(run) }));",
                ),
                ('+', "  row.append(button('Stop', {"),
                ('+', "    disabled: !run || run.state !== 'running',"),
                ('+', "    onClick: () => post(`/api/v2/runs/${run.id}/stop`, {}),"),
                ('+', '  }));'),
                (' ', "  row.append(button('Archive', { onClick: () => archive(issue) }));"),
                (' ', '  return row;'),
                (' ', '}'),
            ],
        ),
    ],
    'agent_hub/server/writes.py': [
        _hunk(
            '@@ -88,12 +88,26 @@ def patch_issue(m, body):',
            88,
            88,
            [
                (' ', 'def stop_run(m, body):'),
                (' ', '    rid = m.group(1)'),
                ('-', '    raise WriteError(501, "next step")'),
                ('+', '    run = R.get(get_store(), rid)'),
                ('+', '    if not run:'),
                ('+', "        raise WriteError(404, 'Run not found')"),
                ('+', "    if run['state'] not in ('queued', 'running'):"),
                ('+', "        raise WriteError(409, 'This run already ended')"),
                ('+', '    return {"run": D.stop(rid)}'),
                (' ', ''),
                (' ', ''),
                (' ', 'def message_run(m, body):'),
            ],
        ),
    ],
    'tests/test_writes.py': [
        _hunk(
            '@@ -0,0 +1,9 @@',
            1,
            1,
            [
                ('+', 'import unittest'),
                ('+', ''),
                ('+', 'from agent_hub.server import writes'),
                ('+', ''),
                ('+', ''),
                ('+', 'class StopRunTest(unittest.TestCase):'),
                ('+', '    def test_unknown_run_is_404(self):'),
                ('+', "        with self.assertRaises(writes.WriteError):"),
                ('+', "            writes.stop_run(_m('r_nope'), {})"),
            ],
        ),
    ],
    'web/css/app.css': [
        _hunk(
            '@@ -212,4 +212,6 @@',
            212,
            212,
            [
                (' ', '.btnrow{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}'),
                ('-', '.btn{height:32px;padding:0 12px}'),
                ('+', '.btn{height:32px;padding:0 12px;border-radius:6px}'),
                ('+', '.btn:disabled{opacity:.5;cursor:not-allowed}'),
                ('+', '.btn.pri:disabled{background:var(--line2)}'),
                (' ', '.btn.pri{background:var(--blue);border-color:var(--blue);color:#fff}'),
            ],
        ),
    ],
}

PR_COMMENTS = [
    {
        'author': 'dev',
        'body': 'The Stop button should also work while queued (cancel the queue).',
        'url': 'https://github.com/example/agent-hub/pull/41#discussion_r1',
        'created_at': '2026-12-19T15:02:00Z',
        'path': 'web/js/views/panel.js',
        'line': 44,
    },
    {
        'author': 'codex-review',
        'body': 'stop_run should reread the run before returning, so the state is not stale under concurrency.',
        'url': 'https://github.com/example/agent-hub/pull/41#issuecomment-2',
        'created_at': '2026-12-19T15:20:00Z',
    },
]

SETTINGS = {
    'profiles': {
        'opus': {
            'name': 'opus',
            'label': 'Claude Opus 5.5',
            'executor': 'claude',
            'model': 'claude-opus-5-5',
            'cap': 1,
            'extra_args': ['--add-dir', '../shared'],
            'mcp_config': None,
            'use_for': 'design, cross-repo work, hard problems',
            'locked': {'mcp_config': True, 'extra_args': True},
        },
        'sonnet': {
            'name': 'sonnet',
            'label': 'Claude Sonnet 5.5',
            'executor': 'claude',
            'model': 'claude-sonnet-5-5',
            'cap': 1,
            'extra_args': [],
            'mcp_config': None,
            'use_for': 'default profile',
            'locked': {'mcp_config': True, 'extra_args': True},
        },
        'codex': {
            'name': 'codex',
            'label': 'Codex gpt-6.3',
            'executor': 'codex',
            'model': 'gpt-6.3-astra',
            'cap': 1,
            'extra_args': [],
            'mcp_config': None,
            'use_for': 'parallel slices, second checks',
            'locked': {'mcp_config': True, 'extra_args': True},
        },
    },
    'default_profile': 'sonnet',
    'editor': None,
    'editor_resolved': {'kind': 'command', 'value': '/usr/local/bin/idea'},
    'terminal_app': 'Terminal',
    'locked': {'editor': True, 'terminal_app': True},
    'switches': {
        'browser_notifications': False,
        'sound': False,
        'auto_dispatch_new_issues': False,
        'publish_docs_to_claude_ai': False,
    },
    'executors': [
        {'name': 'claude', 'label': 'Claude Code', 'installed': True, 'path': '/usr/local/bin/claude'},
        {'name': 'codex', 'label': 'Codex', 'installed': True, 'path': '/usr/local/bin/codex'},
        {'name': 'gemini', 'label': 'Gemini CLI', 'installed': False, 'path': None},
    ],
    'config_path': CONFIG_PATH,
}
LOCKED_PROFILE = ('mcp_config', 'extra_args')
LOCKED_REPO = ('path', 'setup_script', 'cleanup_script', 'dev_script', 'copy_files')
REPO_EXTRA = {
    'acme-h5': {
        'dev_script': 'pnpm dev',
        'setup_script': 'pnpm i --frozen-lockfile',
        'copy_files': ['.env.local'],
    },
    'agent-hub': {'dev_script': 'pnpm dev --mock', 'setup_script': 'pnpm i', 'dev_port_env': 'FRONTEND_PORT'},
}
SLASH = {
    'claude': [
        {'name': '/review', 'description': 'Review the changes on this branch', 'scope': 'user'},
        {'name': '/ship', 'description': 'Commit, push and open a PR', 'scope': 'user'},
        {
            'name': '/grill-with-docs',
            'description': 'Pin down the requirement and write it into the docs',
            'scope': 'skill',
        },
    ],
    'codex': [{'name': '/prompts:review', 'description': 'Check a PR against the checklist', 'scope': 'user'}],
}


def _wt(path, short, repo, maker, state, size_kb, task='', reason='', **kw):
    """One row of GET /api/v2/worktrees (agent_hub/worktrees.py). Fictional paths and tasks."""
    row = {
        'path': path,
        'short': short,
        'repo': repo,
        'repo_path': '/Users/me/code/' + repo,
        'branch': 'work/' + path.rsplit('/', 1)[-1],
        'head': 'a1b2c3d4',
        'maker': maker,
        'maker_by': 'path',
        'issue_id': 'i_' + task.lower().replace('-', '') if task else None,
        'task': task,
        'task_title': 'A fictional task' if task else '',
        'task_done': state == 'cleanable' and bool(task),
        'wid': None,
        'run_id': None,
        'state': state,
        'reason': reason,
        'dirty': 0,
        'unpushed': 0,
        'note': '',
        'touched_at': 1766300000.0,
        'size_kb': size_kb,
        'size_pending': False,
    }
    row.update(kw)
    return row


# every maker (hub, claude, antigravity, codex, other) and every state (cleanable, dirty, unpushed, in_use, keep)
WORKTREES = [
    _wt(
        '/Users/me/code/acme-backend/.claude/worktrees/quiet-fox-91',
        'acme-backend/.claude/worktrees/quiet-fox-91',
        'acme-backend',
        'claude',
        'cleanable',
        1992295,
        'ACME-48',
    ),
    _wt(
        '/Users/me/code/acme-h5/.claude/worktrees/welcome-fix',
        'acme-h5/.claude/worktrees/welcome-fix',
        'acme-h5',
        'claude',
        'dirty',
        2516582,
        'ACME-47',
        dirty=6,
    ),
    _wt(
        '/Users/me/.gemini/antigravity/worktrees/acme-h5/task_one',
        '~/.gemini/antigravity/worktrees/acme-h5/task_one',
        'acme-h5',
        'antigravity',
        'cleanable',
        1153434,
        'ACME-84',
    ),
    _wt(
        '/Users/me/code/agent-hub-wt/r1-board',
        'agent-hub-wt/r1-board',
        'agent-hub',
        'claude',
        'in_use',
        317440,
        'HUB-1',
        reason='process',
        maker_by='session',
    ),
    _wt(
        '/Users/me/code/acme-backend/.claude/worktrees/hub-task-9d8d',
        'acme-backend/.claude/worktrees/hub-task-9d8d',
        'acme-backend',
        'hub',
        'cleanable',
        43008,
        'ACME-45',
    ),
    _wt(
        '/Users/me/code/agent-hub/.claude/worktrees/hub-hub-12-actions',
        'agent-hub/.claude/worktrees/hub-hub-12-actions',
        'agent-hub',
        'hub',
        'in_use',
        412000,
        'HUB-12',
        reason='session',
        run_id='r_hub12a',
        wid='w_r_hub12a',
    ),
    _wt(
        '/Users/me/code/acme-backend/.claude/worktrees/hub-be3150',
        'acme-backend/.claude/worktrees/hub-be3150',
        'acme-backend',
        'hub',
        'keep',
        1830000,
        'ACME-3150',
        reason='task_open',
        run_id='r_be3150',
    ),
    _wt(
        '/Users/me/.codex/worktrees/ab12/acme-h5',
        '~/.codex/worktrees/ab12/acme-h5',
        'acme-h5',
        'codex',
        'unpushed',
        655360,
        unpushed=2,
        branch='',
    ),
    _wt('/Users/me/trees/scratch-idea', '~/trees/scratch-idea', 'agent-hub', 'other', 'keep', 18432, reason='recent'),
    _wt('/Users/me/trees/old-spike', '~/trees/old-spike', 'acme-h5', 'other', 'cleanable', 96000),
]
CHAT_REPLY = [
    'First list the tables in store.py and their callers.',
    ('Bash', 'rg -n "from .store import" agent_hub', 'agent_hub/board.py:12  from .store import Store'),
    'Both files are split and every import points to the new place.',
]
SID_PREFIX = 'mock-session-'


def _now():
    return time.time()


class Chat:
    def __init__(self, cid, row):
        self.id = cid
        self.row = row
        self.messages = []
        self.ring = []
        self.seq = 0
        self.cond = threading.Condition()
        self.thread = None
        self.stop = False

    def emit(self, event, data, buffer=True):
        with self.cond:
            self.seq += 1
            ev = {'id': self.seq, 'event': event, 'data': data}
            if buffer:
                self.ring.append(ev)
            self.cond.notify_all()
            return ev

    def state(self, state=None):
        r = self.row
        return {
            'state': state or r['state'],
            'open': r['state'] == 'running',
            'running': r['state'] == 'running',
            'cost_usd': r['cost_usd'],
            'session_id': r['session_id'],
        }


class WorkspaceMock:
    def __init__(self, mock):
        self.mock = mock
        self.comments = {}  # wid -> [comment]
        self.git = {}  # wid -> status dict
        self.target = {}  # wid -> base
        self.dev = {}  # wid -> dev dict
        self.procs = {}  # run id -> [process]
        self.uploads = {}  # id -> (bytes, mime)
        self.chats = {}  # id -> Chat
        self.approvals = {}  # id -> approval
        self.settings = copy.deepcopy(SETTINGS)
        self.repos = {}
        for r in mock.b['capabilities']['repos']:
            extra = REPO_EXTRA.get(r['name'], {})
            self.repos[r['name']] = {
                'name': r['name'],
                'short': r['short'],
                'side': r['side'],
                'github': None,
                'path': r['path'],
                'path_configured': r['path'],
                'locked': {k: True for k in LOCKED_REPO},
                'setup_script': extra.get('setup_script'),
                'cleanup_script': None,
                'dev_script': extra.get('dev_script'),
                'dev_port_env': extra.get('dev_port_env', 'PORT'),
                'copy_files': extra.get('copy_files', []),
            }
        mock.b.setdefault(
            'tags',
            [
                {'id': 't_1', 'name': 'Frontend', 'color': '#579dff', 'count': 3},
                {'id': 't_2', 'name': 'security', 'color': '#f87168', 'count': 1},
                {'id': 't_3', 'name': 'performance', 'color': '#f5cd47', 'count': 0},
            ],
        )
        self.worktrees = copy.deepcopy(WORKTREES)
        self.comments['w_r_hub12a'] = [
            {
                'id': 'rc_seed1',
                'wid': 'w_r_hub12a',
                'path': 'web/js/views/panel.js',
                'line': 45,
                'side': 'new',
                'text': 'Queued runs must be stoppable too (cancel the queue), not only running ones.',
                'quote': "    disabled: !run || run.state !== 'running',",
                'sent': False,
                'sent_at': None,
                'created_at': _now(),
            },
        ]

    # ------------------------------------------------------------ board decoration
    def decorate_board(self, out):
        for i in out['issues']:
            for w in i['workspaces']:
                if w['id'] in self.dev:
                    w['dev'] = copy.deepcopy(self.dev[w['id']])
        out['approvals'] = [self._approval_json(a) for a in self.approvals.values() if a['state'] == 'pending']
        ui = self.mock.b['capabilities'].get('ui')
        if ui:
            out['capabilities']['ui'] = copy.deepcopy(ui)

    # ------------------------------------------------------------ lookup
    def _ws(self, wid):
        for i in self.mock.b['issues']:
            for w in i['workspaces']:
                if w['id'] == wid:
                    return w, i
        raise Err(404, f'No such workspace: {wid}')

    def _dir(self, wid):
        w, i = self._ws(wid)
        if not (w.get('worktree') or (w.get('run') or {}).get('worktree')):
            raise Err(400, 'This workspace has no directory on record; git actions are not possible')
        return w, i

    def _status(self, wid):
        w, i = self._dir(wid)
        if wid not in self.git:
            self.git[wid] = {
                'repo': i.get('repo') or 'agent-hub',
                'dir': '/Users/me/code/' + (w.get('worktree') or ''),
                'branch': w.get('branch') or 'hub/x',
                'base': 'main',
                'base_ref': 'origin/main',
                'ahead': 3,
                'behind': 1,
                'dirty': [{'path': 'web/css/app.css', 'status': 'M'}, {'path': 'tests/test_writes.py', 'status': '??'}],
                'rebase_in_progress': False,
                'conflicts': [],
                'remote': True,
                'remote_branch': False,
                'pr': None,
            }
        st = self.git[wid]
        st['base'] = self.target.get(wid, st['base'])
        st['base_ref'] = 'origin/' + st['base']
        pr_open = bool(st['pr']) and st['pr']['state'] == 'OPEN'
        can_push = st['remote'] and not st['rebase_in_progress']
        st['can'] = {
            'push': can_push,
            'pr_create': can_push and not pr_open and st['ahead'] > 0,
            'pr_update': can_push and pr_open,
            'rebase': not st['rebase_in_progress'] and not any(d['status'] != '??' for d in st['dirty']),
            'merge': False,
        }
        st['workspace'] = wid
        st['merge_blocked'] = NEVER_MERGE
        return st

    # ------------------------------------------------------------ routes
    headers = {}  # request headers of the current call (set by mock_api.py under its lock)

    def handle(self, method, seg, q, body):
        """Raises Err (mock_api.py turns it into its ApiErr); returns UNHANDLED for routes it does not know."""
        return self._route(method, seg, q, body, self.headers)

    def _route(self, m, seg, q, body, headers):
        n = len(seg)
        if n >= 2 and seg[0] == 'workspaces':
            return self._workspace(m, seg[1], seg[2:], q, body)
        if seg[:1] == ['runs'] and n == 3 and seg[2] == 'processes' and m == 'GET':
            return {'processes': self._processes(seg[1])}
        if seg[:1] == ['processes'] and n == 3 and seg[2] == 'log' and m == 'GET':
            for lst in self.procs.values():
                for p in lst:
                    if p['id'] == seg[1]:
                        return {'process': p, 'log': p['log_tail']}
            raise Err(404, 'No such process')
        if seg == ['uploads'] and m == 'POST':
            return self._upload(body)
        if seg[:1] == ['chats']:
            return self._chat(m, seg[1:], q, body)
        if seg[:1] == ['approvals'] and n == 2 and m == 'POST':
            return self._decide(seg[1], body, headers)
        if seg == ['approvals'] and m == 'GET':
            return {'approvals': [self._approval_json(a) for a in self.approvals.values() if a['state'] == 'pending']}
        if seg == ['settings']:
            if m == 'GET':
                return self._settings_json()
            if m == 'PATCH':
                self._patch_settings(body)
                return {'settings': self._settings_json()}
        if seg[:1] == ['repos'] and n == 2:
            r = self.repos.get(seg[1]) or next((x for x in self.repos.values() if x['short'] == seg[1]), None)
            if not r:
                raise Err(404, f'No such repo: {seg[1]}')
            if m == 'GET':
                return copy.deepcopy(r)
            if m == 'PATCH':
                return {'repo': self._patch_repo(r, body)}
        if seg[:1] == ['tags']:
            return self._tags(m, seg[1:], body)
        if seg[:1] == ['agents'] and n == 3 and seg[2] == 'slash-commands' and m == 'GET':
            if seg[1] not in ('claude', 'codex', 'gemini'):
                raise Err(404, f'No such agent: {seg[1]}')
            return {'executor': seg[1], 'commands': SLASH.get(seg[1], [])}
        if seg == ['worktrees'] and m == 'GET':
            return {
                'worktrees': copy.deepcopy(self.worktrees),
                'scanning': False,
                'updating': False,
                'scanned_at': 1766300000.0,
                'took_ms': 840,
                'sizes_pending': 0,
                'error': '',
            }
        if seg == ['worktrees', 'open'] and m == 'POST':
            if body.get('app') not in ('editor', 'terminal', 'finder'):
                raise Err(400, 'app can only be editor / terminal / finder')
            return {'opened': body['app'], 'dir': self._listed([body.get('path')])[0]['path'], 'argv': ['open']}
        if seg == ['worktrees', 'cleanup'] and m == 'POST':
            dry, confirm = body.get('dry_run', True), body.get('confirm', False)
            if not isinstance(dry, bool) or not isinstance(confirm, bool):
                raise Err(400, 'dry_run and confirm can only be true / false')
            rows = self._listed(body.get('paths'))
            if not dry and not confirm:
                raise Err(400, 'Cleaning up needs confirmation (confirm: true)')
            go = [w for w in rows if w['state'] == 'cleanable']
            skipped = [dict(w, why=w['state']) for w in rows if w['state'] != 'cleanable']
            freed = sum(w['size_kb'] or 0 for w in go)
            if dry:
                go = [dict(w, local=['.env', 'notes/'] if n == 0 else [], local_count=2 if n == 0 else 0) for n, w in enumerate(go)]
                return {'dry_run': True, 'would_remove': go, 'removed': [], 'skipped': skipped, 'freed_kb': freed}
            gone = {w['path'] for w in go}
            self.worktrees = [w for w in self.worktrees if w['path'] not in gone]
            return {'dry_run': False, 'would_remove': [], 'removed': go, 'skipped': skipped, 'freed_kb': freed}
        return UNHANDLED

    def _listed(self, paths):
        """The listed rows a request names; any other path is refused (as the real server does)."""
        by_path = {w['path']: w for w in self.worktrees}
        if not isinstance(paths, list) or not paths or any(p not in by_path for p in paths):
            raise Err(400, 'Not a worktree in the current list')
        return [copy.deepcopy(by_path[p]) for p in dict.fromkeys(paths)]

    # ------------------------------------------------------------ § G / § I per workspace
    def _workspace(self, m, wid, rest, q, body):
        if m == 'GET' and rest == ['git']:
            return copy.deepcopy(self._status(wid))
        if m == 'GET' and rest == ['diff']:
            self._dir(wid)
            f = (q.get('file') or [None])[0]
            if f is not None:
                if f not in HUNKS:
                    raise Err(404, f'No changes in this file: {f}')
                return {'path': f, 'hunks': copy.deepcopy(HUNKS[f]), 'binary': False, 'too_large': False}
            st = self._status(wid)
            return {'base': st['base'], 'base_ref': st['base_ref'], 'files': copy.deepcopy(DIFF_FILES)}
        if rest == ['comments']:
            self._dir(wid)
            if m == 'GET':
                return {'comments': sorted(self.comments.get(wid, []), key=lambda c: (c['path'], c['line']))}
            if m == 'POST':
                return {'comment': self._add_comment(wid, body)}
        if m == 'DELETE' and len(rest) == 2 and rest[0] == 'comments':
            lst = self.comments.get(wid, [])
            if not any(c['id'] == rest[1] for c in lst):
                raise Err(404, f'No such review comment: {rest[1]}')
            self.comments[wid] = [c for c in lst if c['id'] != rest[1]]
            return {'deleted': rest[1]}
        if m == 'POST' and rest == ['review', 'send']:
            return self._send_review(wid, body)
        if m == 'GET' and rest == ['git', 'pr', 'comments']:
            st = self._status(wid)
            if not st['pr']:
                raise Err(404, 'This branch has no PR yet')
            return {
                'pr': {'url': st['pr']['url'], 'number': st['pr']['number']},
                'comments': copy.deepcopy(PR_COMMENTS),
            }
        if m == 'POST' and rest and rest[0] == 'git':
            return self._git_action(wid, rest[1:], body)
        if m == 'GET' and rest == ['dev']:
            return {'dev': copy.deepcopy(self._dev(wid))}
        if m == 'POST' and rest in (['dev', 'start'], ['dev', 'stop']):
            return self._dev_action(wid, rest[1])
        if m == 'POST' and rest == ['open']:
            if body.get('app') not in ('editor', 'terminal', 'finder'):
                raise Err(400, 'app can only be editor / terminal / finder')
            w, _ = self._dir(wid)
            return {'opened': body['app'], 'dir': '/Users/me/code/' + w['worktree'], 'argv': ['open']}
        if m == 'DELETE' and not rest:
            if str(body.get('confirm')) not in ('1', 'True', 'true'):
                raise Err(400, 'Deleting needs confirmation (confirm: 1)')
            rid = wid.replace('w_hub-run_', '')
            before = len(self.worktrees)
            self.worktrees = [w for w in self.worktrees if w['run_id'] != rid]
            if len(self.worktrees) == before:
                raise Err(404, 'No such workspace')
            return {'deleted': True, 'repos': [{'ok': True, 'note': ''}]}
        return UNHANDLED

    def _add_comment(self, wid, body):
        path, line, side, text = body.get('path'), body.get('line'), body.get('side') or 'new', body.get('text')
        if not isinstance(path, str) or not path.strip():
            raise Err(400, 'Missing the file path (path)')
        if isinstance(line, bool) or not isinstance(line, int) or line < 1:
            raise Err(400, 'The line number (line) must be a positive integer')
        if side not in ('new', 'old'):
            raise Err(400, 'side can only be new or old')
        if not isinstance(text, str) or not text.strip():
            raise Err(400, 'The review comment (text) cannot be empty')
        quote = ''
        for h in HUNKS.get(path, []):
            for ln in h['lines']:
                if (ln['b'] if side == 'new' else ln['a']) == line:
                    quote = ln['text']
        c = {
            'id': 'rc_' + secrets.token_hex(4),
            'wid': wid,
            'path': path,
            'line': line,
            'side': side,
            'text': text.strip(),
            'quote': quote,
            'sent': False,
            'sent_at': None,
            'created_at': _now(),
        }
        self.comments.setdefault(wid, []).append(c)
        return c

    def _send_review(self, wid, body):
        w, _ = self._dir(wid)
        extra = (body.get('extra') or '').strip() if isinstance(body.get('extra'), str) else None
        pending = [c for c in self.comments.get(wid, []) if not c['sent']]
        if not pending and not extra:
            raise Err(400, 'No unsent review comments')
        lines = [f'Code review comments ({len(pending)} in all):', '']
        for k, c in enumerate(pending, 1):
            lines.append(f"{k}. {c['path']}:{c['line']}" + (' (old version)' if c['side'] == 'old' else ''))
            if c['quote'].strip():
                lines.append(f"   > {c['quote'].strip()}")
            lines.append('   Comment: ' + c['text'])
            lines.append('')
        if extra:
            lines += ['More: ' + extra, '']
        text = '\n'.join(lines).rstrip() + '\n'
        for c in pending:
            c['sent'] = True
            c['sent_at'] = _now()
        if w.get('run'):
            return {'via': 'run', 'run': w['run'], 'text': text, 'sent': len(pending)}
        return {'via': 'copy', 'text': text, 'sent': len(pending)}

    def _git_action(self, wid, rest, body):
        st = self._status(wid)
        if rest == ['commit']:
            msg = body.get('message')
            if not isinstance(msg, str) or not msg.strip():
                raise Err(400, 'The commit message cannot be empty')
            st['dirty'] = []
            st['ahead'] += 1
            return {'commit': secrets.token_hex(4), 'summary': msg.strip().splitlines()[0]}
        if rest == ['push']:
            st['remote_branch'] = True
            return {'branch': st['branch'], 'remote': 'origin', 'head': secrets.token_hex(4)}
        if rest == ['rebase']:
            if any(d['status'] != '??' for d in st['dirty']):
                raise Err(409, 'There are uncommitted changes; commit them before rebasing')
            st['behind'] = 0
            return {'ok': True, 'head': secrets.token_hex(4), 'onto': st['base_ref'], 'note': ''}
        if rest == ['rebase', 'abort']:
            st['rebase_in_progress'] = False
            st['conflicts'] = []
            return {'head': secrets.token_hex(4)}
        if rest == ['resolve-with-agent']:
            if not st['rebase_in_progress']:
                raise Err(409, 'No rebase is in progress')
            return {'via': 'run', 'text': 'Resolve the rebase conflicts', 'conflicts': st['conflicts']}
        if rest == ['target']:
            base = body.get('base')
            if not isinstance(base, str) or not base.strip():
                raise Err(400, 'Missing the target branch (base)')
            if base.strip() not in ('main', 'dev', 'release'):
                raise Err(400, f'The remote has no such branch: {base}')
            self.target[wid] = base.strip()
            return {'base': base.strip(), 'base_ref': 'origin/' + base.strip()}
        if rest == ['pr']:
            if body.get('draft', True) is not True:
                raise Err(400, 'The board only opens draft PRs (draft: true)')
            if st['pr'] and st['pr']['state'] == 'OPEN':
                raise Err(409, f"This branch already has a PR: {st['pr']['url']}")
            st['remote_branch'] = True
            st['pr'] = {
                'url': 'https://github.com/example/agent-hub/pull/41',
                'number': 41,
                'state': 'OPEN',
                'draft': True,
                'title': body.get('title') or 'Agent Hub: split the P0 core into modules + security baseline',
                'ci': {'pending': 3},
                'review': '',
            }
            return {'pr': copy.deepcopy(st['pr'])}
        if rest == ['pr', 'update']:
            if not st['pr'] or st['pr']['state'] != 'OPEN':
                raise Err(404, 'This branch has no open PR')
            if body.get('title'):
                st['pr']['title'] = body['title']
            return {'pr': copy.deepcopy(st['pr']), 'head': secrets.token_hex(4)}
        if rest == ['merge']:
            raise Err(403, NEVER_MERGE)
        return UNHANDLED

    # ------------------------------------------------------------ processes and dev
    def _processes(self, rid):
        run = None
        for i in self.mock.b['issues']:
            for w in i['workspaces']:
                if (w.get('run') or {}).get('id') == rid:
                    run = w['run']
        if not run:
            raise Err(404, 'No such run')
        if rid not in self.procs:
            t = _now() - 1200  # the drafts show a run that started 20 minutes ago
            self.procs[rid] = [
                {
                    'id': f'p_{rid}_setup',
                    'run_id': rid,
                    'wid': 'w_' + rid,
                    'kind': 'setup',
                    'state': 'done',
                    'pid': 4101,
                    'port': None,
                    'cwd': run.get('worktree'),
                    'started_at': t - 40,
                    'ended_at': t - 2,
                    'exit': 0,
                    'meta': {},
                    'log_tail': [
                        '$ pnpm i',
                        'Lockfile is up to date, resolution step is skipped',
                        'Packages: +451',
                        'Done in 2.5s using pnpm v10.28.2',
                    ],
                },
                {
                    'id': f'p_{rid}_agent',
                    'run_id': rid,
                    'wid': 'w_' + rid,
                    'kind': 'agent',
                    'state': 'running' if run['state'] == 'running' else 'done',
                    'pid': 4122,
                    'port': None,
                    'cwd': run.get('worktree'),
                    'started_at': t,
                    'ended_at': None,
                    'exit': None,
                    'meta': {},
                    'log_tail': [
                        'Reading the task description and the related files first.',
                        'Read web/js/views/panel.js',
                        'Bash git status --short',
                        'Edit web/js/views/panel.js (+6 −2)',
                        'Step 3: wire the panel buttons to the write API',
                    ],
                },
            ]
        out = self.procs[rid]
        d = self.dev.get('w_' + rid)
        out = [p for p in out if p['kind'] != 'dev']
        if d and d['state'] != 'none':
            out.append(
                {
                    'id': f'p_{rid}_dev',
                    'run_id': rid,
                    'wid': 'w_' + rid,
                    'kind': 'dev',
                    'state': d['state'],
                    'pid': 4188,
                    'port': d['port'],
                    'cwd': run.get('worktree'),
                    'started_at': d['_at'],
                    'ended_at': None if d['state'] in ('running', 'starting') else d['_at'] + 30,
                    'exit': None,
                    'meta': {},
                    'log_tail': [
                        '$ pnpm dev --mock',
                        f"  ▲ Next.js 16.5.3 · http://127.0.0.1:{d['port']}",
                        ' ✓ Ready in 1.1s',
                    ],
                }
            )
        self.procs[rid] = out
        return copy.deepcopy(out)

    def _dev(self, wid):
        self._ws(wid)
        d = self.dev.get(wid)
        if d and d['state'] == 'starting' and _now() - d['_at'] > 1.0:
            d['state'] = 'running'
        if not d:
            return {'state': 'none', 'port': None, 'url': None, 'preview_url': None, 'error': None}
        return {k: v for k, v in d.items() if not k.startswith('_')}

    def _dev_action(self, wid, what):
        w, i = self._dir(wid)
        cur = self._dev(wid)
        if what == 'start':
            if cur['state'] in ('running', 'starting'):
                raise Err(409, 'The dev server is already running')
            port = 18930
            url = f'http://127.0.0.1:{port}'
            self.dev[wid] = {
                'state': 'starting',
                'port': port,
                'url': url,
                'preview_url': f'http://127.0.0.1:{self.mock.content_port}/preview/',
                'error': None,
                '_at': _now(),
            }
            return {'dev': self._dev(wid), 'process': None}
        if wid in self.dev:
            self.dev[wid]['state'] = 'stopped'
        return {'dev': self._dev(wid), 'stopped': 1}

    # ------------------------------------------------------------ settings, repos, tags
    def _settings_json(self):
        out = copy.deepcopy(self.settings)
        out['ui'] = {**copy.deepcopy(self.mock.b['capabilities']['ui']), 'wip': dict(self.mock.b.get('wip') or {})}
        return out

    def _patch_settings(self, body):
        if not isinstance(body, dict):
            raise Err(400, 'The request body must be a JSON object')
        for k in body:
            if k not in ('profiles', 'default_profile', 'editor', 'terminal_app', 'switches', 'ui'):
                raise Err(400, f'Unknown setting: {k}')
        s = self.settings
        if 'profiles' in body:
            ps = body['profiles']
            if not isinstance(ps, dict) or not ps:
                raise Err(400, 'Keep at least one agent profile')
            new = {}
            for name, p in ps.items():
                old = s['profiles'].get(name, {})
                for k in LOCKED_PROFILE:
                    if (
                        k in p
                        and (p[k] or None) != (old.get(k) or None)
                        and not (k == 'extra_args' and list(p[k] or []) == list(old.get(k) or []))
                    ):
                        raise Err(
                            403,
                            f'{k} of profile {name}: this can only be changed in {CONFIG_PATH} (so an agent cannot change scripts over the API)',
                        )
                cap = p.get('cap')
                if cap is not None and (isinstance(cap, bool) or not isinstance(cap, int) or not 1 <= cap <= 8):
                    raise Err(400, f'cap of profile {name} (how many run at once) must be an integer from 1 to 8')
                if not (p.get('model') or '').strip():
                    raise Err(400, f'model of profile {name} cannot be empty')
                q = dict(old, **{k: v for k, v in p.items() if k not in ('locked', 'name')})
                q['name'] = name
                q['locked'] = {'mcp_config': True, 'extra_args': True}
                q.setdefault('extra_args', [])
                q.setdefault('mcp_config', None)
                new[name] = q
            s['profiles'] = new
        if 'default_profile' in body:
            if body['default_profile'] not in s['profiles']:
                raise Err(400, f"default profile {body['default_profile']} is not in the profile list")
            s['default_profile'] = body['default_profile']
        for k in ('editor', 'terminal_app'):
            if k in body and body[k] != s[k]:
                raise Err(
                    403,
                    f'{k}: this can only be changed in {CONFIG_PATH} (so an agent cannot change scripts over the API)',
                )
        if 'switches' in body:
            for k, v in (body['switches'] or {}).items():
                if k not in s['switches']:
                    raise Err(400, f'No such switch: {k} (a new switch needs your yes first)')
                if not isinstance(v, bool):
                    raise Err(400, f'Switch {k} can only be true / false')
                s['switches'][k] = v
            self.mock.b['capabilities']['switches'] = dict(s['switches'])
        if 'ui' in body:
            ui = body['ui'] or {}
            if 'lang' in ui:
                if ui['lang'] not in ('en', 'zh'):
                    raise Err(400, 'lang can only be en or zh')
                self.mock.b['capabilities']['ui']['lang'] = ui['lang']
                self.mock.b['lang'] = ui['lang']
            if 'skin' in ui:
                if ui['skin'] not in ('board-v2', 'material3'):
                    raise Err(400, 'The skin can only be board-v2 or material3')
                self.mock.b['capabilities']['ui']['skin'] = ui['skin']
            if 'wip' in ui:  # design H1: column WIP limits (null / 0 = none)
                wip = {}
                for c, n in (ui['wip'] or {}).items():
                    if n in (None, 0):
                        continue
                    if isinstance(n, bool) or not isinstance(n, int) or not 0 < n <= 999:
                        raise Err(400, 'A column limit must be an integer from 1 to 999, or empty')
                    wip[c] = n
                self.mock.b['wip'] = wip
        caps = self.mock.b['capabilities']
        caps['default_profile'] = s['default_profile']
        return copy.deepcopy(s)

    def _patch_repo(self, r, body):
        for k, v in body.items():
            if k in LOCKED_REPO:
                if (v or None) != (r.get(k) or None) and not (
                    k == 'copy_files' and list(v or []) == list(r.get(k) or [])
                ):
                    raise Err(
                        403,
                        f"{k} of repo {r['name']}: this can only be changed in {CONFIG_PATH} (so an agent cannot change scripts over the API)",
                    )
            elif k == 'dev_port_env':
                v = v or 'PORT'
                if not isinstance(v, str) or not re.match(r'^[A-Z_][A-Z0-9_]{0,63}$', v):
                    raise Err(
                        400,
                        'dev_port_env must be an environment variable name (capital letters, digits, underscores), like PORT',
                    )
                if v in ('PATH', 'HOME', 'HOST') or v.startswith(('AGENT_HUB_', 'LD_', 'DYLD_', 'GIT_')):
                    raise Err(400, f'dev_port_env cannot be the reserved variable {v}')
                r['dev_port_env'] = v
            else:
                raise Err(400, f'Repo settings cannot change {k}')
        return copy.deepcopy(r)

    def _tags(self, m, rest, body):
        tags = self.mock.b['tags']
        if not rest:
            if m == 'GET':
                return {'tags': copy.deepcopy(tags)}
            if m == 'POST':
                name = (body.get('name') or '').strip()
                if not name:
                    raise Err(400, 'A tag name cannot be empty')
                if any(t['name'].lower() == name.lower() for t in tags):
                    raise Err(409, f'This tag already exists: {name}')
                t = {
                    'id': 't_' + secrets.token_hex(3),
                    'name': name,
                    'color': body.get('color') or '#738496',
                    'count': 0,
                }
                tags.append(t)
                return {'tag': copy.deepcopy(t)}
        if len(rest) == 1:
            t = next((x for x in tags if x['id'] == rest[0]), None)
            if not t:
                raise Err(404, 'No such tag')
            if m == 'PATCH':
                if 'name' in body:
                    name = (body.get('name') or '').strip()
                    if not name:
                        raise Err(400, 'A tag name cannot be empty')
                    if any(x['name'].lower() == name.lower() and x is not t for x in tags):
                        raise Err(409, f'This tag already exists: {name}')
                    t['name'] = name
                if 'color' in body:
                    t['color'] = body['color']
                return {'tag': copy.deepcopy(t)}
            if m == 'DELETE':
                self.mock.b['tags'] = [x for x in tags if x is not t]
                return {'deleted': t['id']}
        return UNHANDLED

    # ------------------------------------------------------------ uploads
    def _upload(self, body):
        mime = body.get('mime')
        if mime not in ('image/png', 'image/jpeg', 'image/gif', 'image/webp'):
            raise Err(400, 'Only png / jpg / gif / webp images can be uploaded')
        try:
            data = base64.b64decode(body.get('data_base64') or '', validate=True)
        except ValueError:
            raise Err(400, 'The image data is not base64') from None
        if not data or len(data) > 10 * 1024 * 1024:
            raise Err(400, 'The image is empty or over 10 MB')
        uid = 'up_' + secrets.token_hex(6)
        self.uploads[uid] = (data, mime)
        return {'id': uid, 'path': f'/Users/me/.claude/live-hub/uploads/{uid}.png', 'url': f'/api/v2/uploads/{uid}'}

    # ------------------------------------------------------------ chats (§ K)
    def _chat_json(self, c):
        return copy.deepcopy(c.row)

    def _chat(self, m, rest, q, body):
        if not rest:
            if m == 'GET':
                iid = (q.get('issue_id') or [None])[0]
                return {
                    'chats': [self._chat_json(c) for c in self.chats.values() if not iid or c.row['issue_id'] == iid]
                }
            if m == 'POST':
                return {'chat': self._create_chat(body)}
        c = self.chats.get(rest[0])
        if not c:
            raise Err(404, f'No such conversation: {rest[0]}')
        if len(rest) == 1 and m == 'GET':
            return {'chat': self._chat_json(c), 'messages': copy.deepcopy(c.messages)}
        if len(rest) == 2 and m == 'POST':
            if rest[1] == 'messages':
                return {'chat': self._turn(c, body)}
            if rest[1] == 'interrupt':
                c.stop = True
                return {'chat': self._chat_json(c)}
            if rest[1] == 'close':
                c.stop = True
                c.row['state'] = 'closed'
                c.emit('state', c.state('closed'), buffer=False)
                return {'chat': self._chat_json(c)}
        return UNHANDLED

    def _create_chat(self, body):
        ex = body.get('executor')
        if ex not in ('claude', 'codex'):
            raise Err(400, 'executor can only be claude or codex')
        mode = body.get('permission_mode') or 'acceptEdits'
        if mode == 'bypassPermissions':
            raise Err(400, 'bypassPermissions (skipping every permission check) is not allowed')
        if mode not in ('default', 'acceptEdits', 'plan', 'approve'):
            raise Err(400, f'Unsupported permission mode: {mode}')
        if mode == 'approve' and ex == 'codex':
            raise Err(400, 'Codex does not support approving one by one')
        where = [k for k in ('dir', 'wid', 'repo') if body.get(k)]
        if len(where) > 1:
            raise Err(400, 'Give only one of dir / wid / repo')
        in_place = bool(body.get('resume_session')) and body.get('fork') is False
        if in_place and str(body['resume_session']).startswith('local_'):
            raise Err(400, 'A Desktop conversation can only be continued as a copy (fork)')
        if not where and not body.get('resume_session'):
            raise Err(400, 'Choose a directory, workspace or repo')
        budget = body.get('budget_usd')
        if budget is not None and (isinstance(budget, bool) or not isinstance(budget, (int, float)) or budget <= 0):
            raise Err(400, 'The budget must be a number (dollars)')
        prof = self.settings['profiles'].get(body.get('profile') or '') or next(
            (p for p in self.settings['profiles'].values() if p['executor'] == ex), {}
        )
        d = '/Users/me/code/agent-hub/.claude/worktrees/hub-hub-12-actions'
        if body.get('wid'):
            w, _ = self._ws(body['wid'])
            d = '/Users/me/code/' + (w.get('worktree') or 'agent-hub')
        cid = 'c_' + secrets.token_hex(5)
        row = {
            'id': cid,
            'executor': ex,
            'profile': prof.get('name') or ex,
            'model': body.get('model') or prof.get('model', ''),
            'dir': d,
            'session_id': body['resume_session'] if in_place else SID_PREFIX + cid,
            'forked_from': None if in_place else body.get('resume_session'),
            'issue_id': body.get('issue_id'),
            'permission_mode': mode,
            'budget_usd': budget if budget is not None else self.mock.b['capabilities'].get('default_budget_usd'),
            'state': 'idle',
            'title': None,
            'error': None,
            'turns': 0,
            'created_at': _now(),
            'last_at': _now(),
            'cost_usd': 0.0,
            'running': False,
            'open': False,
        }
        c = Chat(cid, row)
        if body.get('resume_session'):
            c.messages = [
                {'role': 'user', 'text': '(copied conversation) Last turn: split store into two files', 'ts': None},
                {'role': 'assistant', 'text': 'Sure, I will list the callers first.', 'ts': None},
            ]
        self.chats[cid] = c
        return self._chat_json(c)

    def _turn(self, c, body):
        text = body.get('text')
        if not isinstance(text, str) or not text.strip():
            raise Err(400, 'The message cannot be empty')
        if c.row['state'] == 'running':
            raise Err(409, 'The last turn has not finished')
        if c.row['state'] == 'closed':
            c.row['state'] = 'idle'
        images = body.get('images') or []
        c.messages.append({'role': 'user', 'text': text + (' [image]' * len(images)), 'ts': _now()})
        c.ring = []
        c.stop = False
        c.row['state'] = 'running'
        c.row['turns'] += 1
        c.emit('state', c.state('running'))
        c.thread = threading.Thread(target=self._run_turn, args=(c,), daemon=True)
        c.thread.start()
        return self._chat_json(c)

    def _run_turn(self, c):
        t0 = _now()
        out = []

        def say(s):
            for k in range(0, len(s), 4):
                if c.stop:
                    return False
                c.emit('delta', {'text': s[k : k + 4]})
                time.sleep(CHAT_STEP_S)
            return True

        ok = say(CHAT_REPLY[0])
        out.append({'role': 'assistant', 'text': CHAT_REPLY[0], 'ts': _now()})
        name, inp, res = CHAT_REPLY[1]
        if ok:
            tid = 'toolu_' + secrets.token_hex(4)
            c.emit('tool', {'id': tid, 'name': name, 'input_summary': inp})
            out.append({'role': 'tool', 'name': name, 'id': tid, 'text': f'{name} · {inp}', 'ts': _now()})
            allowed = True
            if c.row['permission_mode'] == 'approve':
                aid = 'ap_' + secrets.token_hex(4)
                self.approvals[aid] = {
                    'id': aid,
                    'run_id': 'chat:' + c.id,
                    'tool': name,
                    'summary': inp,
                    'state': 'pending',
                    'remember': False,
                    'issue_id': c.row['issue_id'] or '',
                    'created_at': _now(),
                }
                while self.approvals[aid]['state'] == 'pending' and not c.stop:
                    time.sleep(0.05)
                allowed = self.approvals[aid]['state'] == 'allowed'
            summary = res if allowed else 'The user denied this tool call'
            c.emit('tool_result', {'tool_use_id': tid, 'is_error': not allowed, 'summary': summary})
            out.append(
                {
                    'role': 'tool_result',
                    'text': summary,
                    'tool_use_id': tid,
                    'ts': _now(),
                    **({} if allowed else {'is_error': True}),
                }
            )
            ok = say(CHAT_REPLY[2])
            out.append({'role': 'assistant', 'text': CHAT_REPLY[2], 'ts': _now()})
        cost = 0.0 if c.stop else 0.0123
        c.row['cost_usd'] = round(c.row['cost_usd'] + cost, 4)
        c.emit(
            'result',
            {
                'cost_usd': cost,
                'total_cost_usd': c.row['cost_usd'],
                'duration': round(_now() - t0, 3),
                'is_error': False,
                'subtype': 'success',
                'interrupted': c.stop,
            },
        )
        c.messages += out
        c.row['state'] = 'idle' if c.row['state'] != 'closed' else 'closed'
        c.row['last_at'] = _now()
        c.emit('state', c.state())

    # ------------------------------------------------------------ approvals (§ H decisions)
    def _approval_json(self, a):
        return {
            'id': a['id'],
            'run_id': a['run_id'],
            'tool': a['tool'],
            'summary': a['summary'],
            'input_summary': a['summary'],
            'state': a['state'],
            'remember': a['remember'],
            'requested_by': '',
            'message': '',
            'created_at': a['created_at'],
            'decided_at': a.get('decided_at'),
            'issue_id': a['issue_id'],
        }

    def _decide(self, aid, body, headers):
        if headers.get('X-Agent-Hub-Token') != TOKEN:
            raise Err(
                403, 'Needs the confirmation token from the board page (X-Agent-Hub-Token); act from the board page'
            )
        a = self.approvals.get(aid)
        if not a:
            raise Err(404, 'No such approval request')
        if a['state'] != 'pending':
            raise Err(409, 'This request was already handled')
        if body.get('decision') not in ('allow', 'deny'):
            raise Err(400, 'decision can only be allow or deny')
        a['state'] = 'allowed' if body['decision'] == 'allow' else 'denied'
        a['remember'] = bool(body.get('remember'))
        a['decided_at'] = _now()
        return {'approval': self._approval_json(a)}


# ---------------------------------------------------------------- HTTP helpers used by mock_api.py's handler


def serve_stream(handler, wmock, path, query):
    """GET /api/v2/chats/<id>/stream (SSE). Returns False when the path is not a chat stream."""
    parts = [p for p in path.split('/') if p]
    if len(parts) != 5 or parts[:3] != ['api', 'v2', 'chats'] or parts[4] != 'stream':
        return False
    c = wmock.chats.get(urllib.parse.unquote(parts[3]))
    if not c:
        handler.send(404, {'ok': False, 'error': 'No such conversation'})
        return True
    raw = handler.headers.get('Last-Event-ID') or (urllib.parse.parse_qs(query).get('last_id') or [None])[0]
    try:
        last = int(raw) if raw not in (None, '') else None
    except ValueError:
        last = None
    handler.send_response(200)
    handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
    handler.send_header('Cache-Control', 'no-store')
    handler.end_headers()
    handler.close_connection = True

    def frame(ev):
        data = json.dumps(ev['data'], ensure_ascii=False)
        head = f"id: {ev['id']}\n" if ev.get('id') is not None else ''
        return f"{head}event: {ev['event']}\ndata: {data}\n\n".encode()

    try:
        handler.wfile.write(b'retry: 1000\n\n')
        handler.wfile.write(frame({'event': 'state', 'data': c.state()}))
        with c.cond:
            backlog = [e for e in c.ring if last is None or e['id'] > last]
            sent = c.seq
        for e in backlog:
            handler.wfile.write(frame(e))
        handler.wfile.flush()
        while True:
            with c.cond:
                if c.seq == sent:
                    c.cond.wait(timeout=15)
                new = [e for e in c.ring if e['id'] > sent]
                hidden = c.seq > sent and not new  # an unbuffered event (state on close)
                sent = c.seq
                snap = c.state()
            if not new and not hidden:
                handler.wfile.write(b': keep-alive\n\n')
            for e in new:
                handler.wfile.write(frame(e))
            if hidden:
                handler.wfile.write(frame({'id': sent, 'event': 'state', 'data': snap}))
            handler.wfile.flush()
    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
        pass
    return True


def serve_upload(handler, wmock, path):
    parts = [p for p in path.split('/') if p]
    if len(parts) != 4 or parts[:3] != ['api', 'v2', 'uploads']:
        return False
    hit = wmock.uploads.get(parts[3])
    if not hit:
        handler.send(404, {'ok': False, 'error': 'No such image'})
        return True
    handler.send(200, hit[0], hit[1])
    return True


def stamp_token(raw):
    """The real server stamps <meta name="agent-hub-token"> into the HTML it serves (agent_hub/server/app.py)."""
    if b'name="agent-hub-token"' in raw:
        return raw
    return raw.replace(b'<head>', b'<head><meta name="agent-hub-token" content="' + TOKEN.encode() + b'">', 1)


PREVIEW_PAGE = (
    '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    '<title>dev preview</title><body style="margin:0;font:15px/1.6 system-ui;background:#fff;color:#172b4d">'
    '<header style="padding:14px 20px;border-bottom:1px solid #dcdfe4;font-weight:600">Agent Hub · dev preview (mock)</header>'
    '<main style="padding:20px"><h1 style="margin:0 0 8px;font-size:22px">The panel buttons are wired to the write API</h1>'
    '<p>This page comes from the dev server (mocked by scripts/dev/mock_j2.py).</p></main></body>'
)
