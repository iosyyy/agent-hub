"""`bin/hub mcp`: the Agent Hub MCP server (stdio, JSON-RPC 2.0, one message per line), docs/api-v3.md § H.

It holds no state of its own: every tool is an HTTP call to the app port (127.0.0.1:<AGENT_HUB_PORT or
ports.app>, header X-Agent-Hub: 1). The calling session is identified from its environment — AGENT_HUB_RUN_ID (a
hub run), CLAUDE_CODE_HOST_SESSION_ID (Claude Desktop, local_…), CLAUDE_CODE_SESSION_ID (Claude Code) — and its
working directory.

Protocol: both eras are served. Legacy clients send `initialize` (versions 2024-11-05 … 2025-11-25; the requested one
is echoed when known, else the newest legacy one) and `notifications/initialized`; modern clients (2026-07-28) probe
with `server/discover` and carry the version in each request's `_meta`; an unknown version there gets error -32022.
`tools/list` returns JSON Schemas; `tools/call` returns text content blocks (isError for tool errors); `ping` → {}.
Checked against the MCP specification 2026-07-28 / 2025-11-25 through Context7 on 2026-12-19.

The `approve` tool is Claude Code's --permission-prompt-tool: it answers with ONE text block holding
{"behavior":"allow","updatedInput":…} or {"behavior":"deny","message":"…"} and no structuredContent.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from . import __version__
from . import approvals as A
from . import categories as K
from . import config as C
from .i18n import N_, pick, punct, tr

MODERN = ['2026-07-28']
LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
SUPPORTED = MODERN + LEGACY
META_VERSION = 'io.modelcontextprotocol/protocolVersion'
SERVER_INFO = {'name': 'agent-hub', 'title': 'Agent Hub', 'version': __version__}
INSTRUCTIONS_ZH = ('Agent Hub 是这台机器上的 agent 看板。先用 whoami（或 get_context）看你属于哪个任务；还没归到需求就用 '
                'link_requirement 自己归类（选本空间已有的需求，都不合适就 new_requirement 起一个简短中文标题）；用 set_meta 给任务定'
                '类别（category）、优先级（priority）和标签（tags，优先用已有标签）；你接手（认领或被派发）的任务还没有标题时，'
                '先用 set_meta 的 title 给它起一个简短中文标题（用户写的标题不会被改），所在需求还没有名字时用 requirement_title '
                '给需求起名；每轮结束前用 '
                'set_status 写一句中文进度；report_progress 写进度页（每个真实步骤一行）；add_doc 把设计稿或报告挂到任务上；'
                'board_overview / list_tasks / get_task 看各个面板；空下来可以用 list_unclaimed 找没人认领的待办，用 claim_task '
                '认领（只是建议，不会自动派发）；start_run 只会提交派发申请，用户在看板上点批准后才开始，不会自动花钱。')
INSTRUCTIONS_EN = ('Agent Hub is the agent board of this machine. First call whoami (or get_context) to see which task '
                   'you belong to; if it is not under a requirement yet, file it yourself with link_requirement (pick an '
                   'existing requirement of this space, or new_requirement with a short title when none fits); use set_meta '
                   'to set the task\'s category, priority and tags (prefer existing tags); when a task you took (claimed or '
                   'dispatched) has no title yet, first give it a short title with set_meta\'s title (a title the user wrote '
                   'is never changed), and name its requirement with requirement_title while it has no name; before each turn '
                   'ends, write a one-sentence progress update with set_status; report_progress writes the progress page (one '
                   'line per real step); add_doc attaches a design or report to the task; board_overview / list_tasks / '
                   'get_task read the board; when idle, list_unclaimed finds unclaimed to-dos and claim_task claims one (only '
                   'a suggestion, nothing is dispatched automatically); start_run only files a dispatch request, which starts '
                   'after the user approves it on the board, so no money is spent automatically.')


def instructions():
    """The server instructions in the interface language (config ui.lang)."""
    return pick(INSTRUCTIONS_EN, INSTRUCTIONS_ZH)


WAIT_S = 25
CTX_TTL_S = 30
CALLER_HEADER = {'X-Agent-Hub-Caller': 'mcp'}     # marks run / session scoped writes as ours (not a security boundary)

ERR_PARSE, ERR_REQUEST, ERR_METHOD, ERR_PARAMS, ERR_INTERNAL, ERR_VERSION = -32700, -32600, -32601, -32602, -32603, -32022


# ---------------------------------------------------------------- HTTP to the app port


def _budget_text(b):
    return tr('cap ${v0:g}', v0=float(b)) if isinstance(b, (int, float)) and b else tr('no cap')

class HubError(Exception):
    def __init__(self, msg, status=0):
        super().__init__(msg)
        self.msg, self.status = msg, status


class Client:
    def __init__(self, port=None, ensure=True):
        self.port = int(port or C.get().app_port)
        self.base = f'http://127.0.0.1:{self.port}'
        self._ensure = ensure and not os.environ.get('AGENT_HUB_MCP_NO_ENSURE')
        self._ensured = False

    def call(self, method, path, body=None, timeout=15):
        try:
            return self._call(method, path, body, timeout)
        except HubError as e:
            if e.status or not self._ensure or self._ensured:
                raise
            self._ensured = True              # the hub stopped (idle exit): start it once and retry
            try:
                subprocess.run([sys.executable, os.path.join(C.REPO_DIR, 'bin', 'hub'), 'ensure'],
                               capture_output=True, timeout=30)
            except Exception:
                raise e
            return self._call(method, path, body, timeout)

    def _call(self, method, path, body, timeout):
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
        h = {'Host': f'127.0.0.1:{self.port}', 'Accept': 'application/json', **CALLER_HEADER}
        if method != 'GET':
            h.update({'X-Agent-Hub': '1', 'Content-Type': 'application/json'})
            data = data if data is not None else b'{}'
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read()
        except urllib.error.HTTPError as e:
            try:
                j = json.loads(e.read().decode('utf-8'))
                msg = j.get('error') if isinstance(j, dict) else None
            except Exception:
                msg = None
            raise HubError(msg or tr('Agent Hub answered {code}', code=e.code), e.code)
        except (urllib.error.URLError, OSError) as e:
            raise HubError(tr('Cannot reach Agent Hub (127.0.0.1:{port}): {v1}', port=self.port, v1=getattr(e, "reason", e)))
        try:
            return json.loads(raw.decode('utf-8'))
        except ValueError:
            raise HubError(tr("Agent Hub's answer is not JSON"), 502)

    def get(self, path, params=None, timeout=15):
        q = {k: v for k, v in (params or {}).items() if v not in (None, '')}
        return self.call('GET', path + ('?' + urllib.parse.urlencode(q) if q else ''), timeout=timeout)


# ---------------------------------------------------------------- who is calling

def caller(env=None, cwd=None):
    env = os.environ if env is None else env
    return {'run': (env.get('AGENT_HUB_RUN_ID') or '').strip(),
            'session': (env.get('CLAUDE_CODE_SESSION_ID') or env.get('CODEX_THREAD_ID') or '').strip(),
            'host_session': (env.get('CLAUDE_CODE_HOST_SESSION_ID') or '').strip(),
            'cwd': cwd if cwd is not None else os.getcwd()}


def caller_label(c):
    if c['run']:
        return 'run:' + c['run']
    if c['session']:            # own session first: a Desktop host id is inherited by child sessions
        return 'claude:' + c['session']
    if c['host_session'].startswith('local_'):
        return 'desktop:' + c['host_session']
    return 'cwd:' + c['cwd']


# ---------------------------------------------------------------- tools

S = {'type': 'string'}
PRIO = {'type': 'string', 'enum': ['urgent', 'high', 'medium', 'low']}


def _obj(props, required=()):
    return {'type': 'object', 'properties': props, 'required': list(required), 'additionalProperties': False}


TOOLS = [
    {'name': 'get_context', 'title': N_('Which task am I on'),
     'description': N_('Returns which task and run the caller (this conversation / this run) belongs to on the board, and its progress directory.'),
     'inputSchema': _obj({}), 'annotations': {'readOnlyHint': True}},
    {'name': 'list_issues', 'title': N_('List tasks'),
     'description': N_('Lists board tasks by status (column), priority, tag, keyword and parent task (archived ones left out by default).'),
     'inputSchema': _obj({'status': {'type': 'string', 'enum': ['todo', 'attention', 'running', 'review', 'done']},
                          'priority': {'type': 'string', 'enum': ['urgent', 'high', 'medium', 'low', 'none']},
                          'tag': {**S, 'description': N_('tag name or tag id')}, 'search': S,
                          'parent_id': {**S, 'description': N_('parent task id; none = top-level tasks only')},
                          'project_id': S, 'limit': {'type': 'integer', 'minimum': 1, 'maximum': 200}}),
     'annotations': {'readOnlyHint': True}},
    {'name': 'get_issue', 'title': N_('Show a task'),
     'description': N_("One task's details: description, column, priority, tags, subtasks, relations, conversations and runs, docs, pending approvals."),
     'inputSchema': _obj({'issue_id': S}, ['issue_id']), 'annotations': {'readOnlyHint': True}},
    {'name': 'create_issue', 'title': N_('Create a task'),
     'description': N_('Creates a task on the board (to do). May carry a priority, a parent task (subtask), a requirement and tag names.'),
     'inputSchema': _obj({'title': S, 'description': S, 'priority': PRIO, 'parent_id': S, 'project_id': S, 'repo': S,
                          'tags': {'type': 'array', 'items': S, 'description': N_('tag names; missing ones are created')}}, ['title'])},
    {'name': 'update_issue', 'title': N_('Update a task'),
     'description': N_("Changes a task's title, description, column (null = back to automatic), archive, priority (null = clear), parent task (null = top level) and tags (replaces the whole set, by tag name)."),
     'inputSchema': _obj({'issue_id': S, 'title': S, 'description': S,
                          'column': {'type': ['string', 'null'], 'enum': ['todo', 'attention', 'running', 'review', 'done', None]},
                          'archived': {'type': ['boolean', 'null']},
                          'priority': {'type': ['string', 'null'], 'enum': ['urgent', 'high', 'medium', 'low', None]},
                          'parent_id': {'type': ['string', 'null']},
                          'tags': {'type': 'array', 'items': S}}, ['issue_id'])},
    {'name': 'add_tag', 'title': N_('Add a tag'),
     'description': N_("Adds a tag to a task (by name; created when missing). Without issue_id it goes to the caller's task."),
     'inputSchema': _obj({'tag': S, 'issue_id': S, 'color': {**S, 'description': '#rrggbb'}}, ['tag'])},
    {'name': 'create_relation', 'title': N_('Relate two tasks'),
     'description': N_("Relates two tasks: blocks (blocks the other) / blocked_by / related / duplicate; the reverse relation is kept in step. Without issue_id the caller's task is used."),
     'inputSchema': _obj({'type': {'type': 'string', 'enum': ['blocks', 'blocked_by', 'related', 'duplicate']},
                          'related_id': S, 'issue_id': S}, ['type', 'related_id'])},
    {'name': 'add_doc', 'title': N_('Attach a doc'),
     'description': (N_("Stores a design / description / report / note (a file path or content, html or md) as a board doc, attached to the caller's task by default. A file path is not copied: designs, descriptions and PRDs are kept as hard links (still readable when the original moves), others as symbolic links.")),
     'inputSchema': _obj({'title': S, 'kind': {'type': 'string', 'enum': ['design', 'spec', 'report', 'note']},
                          'path': S, 'content': S, 'format': {'type': 'string', 'enum': ['html', 'md']},
                          'issue_id': S}, ['title', 'kind'])},
    {'name': 'report_progress', 'title': N_('Write progress'),
     'description': N_("Appends one real step to the caller's progress page (progress.jsonl); major = a big breakthrough (shown as a board banner)."),
     'inputSchema': _obj({'step': S, 'status': {'type': 'string', 'enum': ['RUNNING', 'PASS', 'FAIL', 'DONE', 'PENDING']},
                          'text': S, 'major': {'type': 'boolean'}}, ['step', 'status', 'text'])},
    {'name': 'start_run', 'title': N_('Request a dispatch'),
     'description': N_('Requests that an agent profile works on a task, with an optional budget cap (dollars; empty = no cap). It only files the request: the work starts after the user approves it on the board, so no money is spent automatically.'),
     'inputSchema': _obj({'issue_id': S, 'profile': S, 'budget_usd': {'type': 'number', 'exclusiveMinimum': 0},
                          'note': S}, ['profile'])},
    {'name': 'message_run', 'title': N_('Message a run'),
     'description': N_('Sends a message to a hub run so it continues in the same worktree and session; while it is still running the message is queued and sent when the turn ends.'),
     'inputSchema': _obj({'run_id': S, 'text': S}, ['run_id', 'text'])},
    {'name': 'get_run', 'title': N_('Show a run'),
     'description': N_("A hub run's state, cost and a summary of its latest log."),
     'inputSchema': _obj({'run_id': S, 'tail': {'type': 'integer', 'minimum': 1, 'maximum': 500}}, ['run_id']),
     'annotations': {'readOnlyHint': True}},
    {'name': 'board_overview', 'title': N_('Board overview'),
     'description': N_('Task counts per space (project) and column, the tasks waiting for you (the user), and the running conversations (model / agent / where the state comes from).'),
     'inputSchema': _obj({}), 'annotations': {'readOnlyHint': True}},
    {'name': 'list_tasks', 'title': N_('List tasks by filter'),
     'description': N_('Lists board tasks, filtered by space (HUB / SHOP …), column, requirement (title / key / id) and keyword; returns the ID (like HUB-1), title, column, agent, requirement and update time.'),
     'inputSchema': _obj({'space': S, 'column': {'type': 'string', 'enum': ['todo', 'attention', 'running', 'review', 'done']},
                          'requirement': S, 'text': S, 'limit': {'type': 'integer', 'minimum': 1, 'maximum': 200}}),
     'annotations': {'readOnlyHint': True}},
    {'name': 'get_task', 'title': N_('Show one task'),
     'description': N_("One task's details (HUB-1 or id): conversations (model, state, source), PRs and CI, the latest progress steps, docs, and the agents' claims."),
     'inputSchema': _obj({'task': S}, ['task']), 'annotations': {'readOnlyHint': True}},
    {'name': 'whoami', 'title': N_('Which task am I'),
     'description': N_("The caller's (this conversation's) task, requirement and own claims on the board; found by the session id in the environment, else by the working directory."),
     'inputSchema': _obj({'session': S}), 'annotations': {'readOnlyHint': True}},
    {'name': 'claim_task', 'title': N_('Claim a task'),
     'description': N_('Declares that this conversation is working on a task (HUB-1). Refused, naming who, when another running conversation has claimed it; force=true takes it over.'),
     'inputSchema': _obj({'task': S, 'session': S, 'force': {'type': 'boolean'}}, ['task'])},
    {'name': 'release_task', 'title': N_('Release a claim'),
     'description': N_("Withdraws this conversation's claim and requirement declaration (the board goes back to automatic grouping)."),
     'inputSchema': _obj({'session': S})},
    {'name': 'set_status', 'title': N_('Report a status line'),
     'description': N_('This conversation reports a one-sentence status (shown on the board), optionally with state: running / waiting (for the user) / done, and progress: how far along it is, a percentage (like "60") or steps (like "3/5"), shown on the card.'),
     'inputSchema': _obj({'text': S, 'state': {'type': 'string', 'enum': ['running', 'waiting', 'done']},
                          'progress': {**S, 'description': N_('progress: a percentage "60" or steps "3/5"')}, 'session': S})},
    {'name': 'link_requirement', 'title': N_('File under a requirement'),
     'description': N_('Files this conversation\'s task under a requirement: requirement = an existing requirement\'s title / key / id; or new_requirement = a short title for a new requirement (one with the same name in the space is reused). theme = a broad theme (like "frontend"), stored on the requirement.'),
     'inputSchema': _obj({'requirement': S, 'new_requirement': S, 'theme': S, 'session': S})},
    {'name': 'set_meta', 'title': N_('Set title, category, priority, tags'),
     'description': N_("Sets this conversation's task (or task=HUB-1) title (a short title when the task has none yet), category, priority and tags (tag names: reuse existing ones, else make up 1–3 short tags). Fields the user set by hand (including a title the user wrote) are kept (kept in the reply). Categories: "),
     'inputSchema': _obj({'title': {**S, 'description': N_('A short title (at most 8 words); only applies while the task has no title or the title was made by an agent')},
                          'requirement_title': {**S, 'description': N_('Names the requirement this task belongs to (while it has no name); a name the user gave is never changed')},
                          'category': {'type': 'string', 'enum': list(K.CATEGORIES)},
                          'priority': PRIO, 'tags': {'type': 'array', 'items': S, 'maxItems': 6},
                          'task': {**S, 'description': N_("Task ID (like HUB-1); empty = this conversation's task")}, 'session': S})},
    {'name': 'list_unclaimed', 'title': N_('Unclaimed to-dos'),
     'description': N_('Tasks in the To do column with no running conversation and no claim, for an idle agent to pick from. Only a suggestion: whether to take one is up to you; nothing is dispatched automatically.'),
     'inputSchema': _obj({'space': S, 'limit': {'type': 'integer', 'minimum': 1, 'maximum': 100}}),
     'annotations': {'readOnlyHint': True}},
    {'name': 'approve', 'title': N_('Permission approval (Claude Code only)'),
     'description': N_("Claude Code's --permission-prompt-tool: hands a tool call to the user for approval on the board and waits for allow or deny. Agents should not call it themselves."),
     'inputSchema': {'type': 'object', 'properties': {'tool_name': S, 'input': {'type': 'object'}, 'tool_use_id': S},
                     'required': ['tool_name', 'input']}},
]
TOOL_NAMES = {t['name'] for t in TOOLS}


def _tr_schema(node):
    """A copy of a tool / schema node with every title and description in the interface language."""
    if isinstance(node, dict):
        return {k: (tr(v) if k in ('title', 'description') and isinstance(v, str) else _tr_schema(v))
                for k, v in node.items()}
    if isinstance(node, list):
        return [_tr_schema(x) for x in node]
    return node


def tools():
    """tools/list: TOOLS translated; set_meta's description ends with the category menu."""
    out = _tr_schema(TOOLS)
    for t in out:
        if t['name'] == 'set_meta':
            t['description'] += K.menu() + tr('.')
    return out


class ToolError(Exception):
    pass


def _dump(x):
    return json.dumps(x, ensure_ascii=False, indent=1)


class Tools:
    def __init__(self, client, who, cfg_raw=None):
        self.c, self.who = client, who
        self.cfg_raw = cfg_raw if cfg_raw is not None else C.get().raw
        self._ctx, self._ctx_at = None, 0.0

    # -- helpers
    def ctx(self):
        """The caller's context, cached for CTX_TTL_S once it names an issue; an empty answer is asked again next time
        (the session may be filed, or discovered, a moment later)."""
        if self._ctx is not None and time.time() - self._ctx_at < CTX_TTL_S:
            return self._ctx
        ctx = self.c.get('/api/v2/context', self.who)
        if ctx.get('issue_id'):
            self._ctx, self._ctx_at = ctx, time.time()
        else:
            self._ctx = None
        return ctx

    def my_issue(self, args, key='issue_id'):
        iid = args.get(key)
        if iid:
            return iid
        iid = self.ctx().get('issue_id')
        if not iid:
            raise ToolError(tr('Which task are you on? Give issue_id (get_context cannot find this conversation)'))
        return iid

    def tag_ids(self, names):
        have = {t['name'].lower(): t['id'] for t in self.c.get('/api/v2/tags')['tags']}
        out = []
        for n in names:
            n = ' '.join(str(n).split())
            tid = have.get(n.lower())
            if not tid:
                tid = self.c.call('POST', '/api/v2/tags', {'name': n})['tag']['id']
                have[n.lower()] = tid
            out.append(tid)
        return out

    # -- tools
    def get_context(self, a):
        return self.ctx()

    def list_issues(self, a):
        return self.c.get('/api/v2/issues', {k: a.get(k) for k in ('status', 'priority', 'tag', 'search', 'parent_id',
                                                                   'project_id', 'limit')})

    def get_issue(self, a):
        j = self.c.get('/api/v2/issues/' + urllib.parse.quote(a['issue_id'], safe=''))
        i, names = j['issue'], {t['id']: t['name'] for t in j.get('tags') or []}
        keep = ('id', 'key', 'title', 'body', 'type', 'project_id', 'repo', 'column', 'column_source', 'needs', 'ci_red',
                'last_step', 'priority', 'parent_id', 'children', 'relations', 'archived', 'created_by', 'approvals',
                'run_requests')
        out = {k: i.get(k) for k in keep}
        out['tags'] = [names.get(t, t) for t in i.get('tags') or []]
        out['docs'] = [{k: d.get(k) for k in ('id', 'title', 'kind', 'url')} for d in i.get('docs') or []]
        out['workspaces'] = [{'id': w.get('id'), 'source': w.get('source'), 'title': w.get('title'),
                              'state': w.get('state'), 'branch': w.get('branch'), 'needs': w.get('needs'),
                              'report': w.get('report'), 'run_id': (w.get('run') or {}).get('id'),
                              'prs': [{'url': p.get('url'), 'state': p.get('state')} for p in w.get('prs') or []]}
                             for w in i.get('workspaces') or []]
        out['runs'] = [{k: r.get(k) for k in ('id', 'state', 'profile', 'cost_usd', 'budget_usd', 'branch')}
                       for r in i.get('runs') or [] if isinstance(r, dict)]
        return out

    def create_issue(self, a):
        body = {'title': a.get('title'), 'body': a.get('description'), 'project_id': a.get('project_id'),
                'repo': a.get('repo')}
        iid = self.c.call('POST', '/api/v2/issues', {k: v for k, v in body.items() if v is not None})['issue_id']
        meta = {k: a[k] for k in ('priority', 'parent_id') if a.get(k)}
        if a.get('tags'):
            meta['tags'] = self.tag_ids(a['tags'])
        done = {'issue_id': iid, 'url': C.get().app_url + '#/i/' + iid}
        if meta:
            try:
                self.c.call('PATCH', f'/api/v2/issues/{iid}/meta', meta)
            except HubError as e:
                raise ToolError(tr('The task was created ({iid}), but the priority / parent / tags were not set: {v1}', iid=iid, v1=e.msg))
        return done

    def update_issue(self, a):
        iid = a['issue_id']
        core = {k: a[k] for k in ('title', 'column', 'archived') if k in a}
        if 'description' in a:
            core['body'] = a['description']
        meta = {k: a[k] for k in ('priority', 'parent_id') if k in a}
        if 'tags' in a:
            meta['tags'] = self.tag_ids(a['tags'] or [])
        if not core and not meta:
            raise ToolError(tr('Nothing to change'))
        q = urllib.parse.quote(iid, safe='')
        if core:
            self.c.call('PATCH', f'/api/v2/issues/{q}', core)
        if meta:
            self.c.call('PATCH', f'/api/v2/issues/{q}/meta', meta)
        return {'issue_id': iid, 'changed': sorted(list(core) + list(meta))}

    def add_tag(self, a):
        iid = self.my_issue(a)
        j = self.c.call('POST', f'/api/v2/issues/{urllib.parse.quote(iid, safe="")}/tags',
                        {'name': a['tag'], **({'color': a['color']} if a.get('color') else {})})
        return {'issue_id': iid, 'tag': j['tag']}

    def create_relation(self, a):
        iid = self.my_issue(a)
        j = self.c.call('POST', f'/api/v2/issues/{urllib.parse.quote(iid, safe="")}/relations',
                        {'type': a['type'], 'issue_id': a['related_id']})
        return j['relation']

    def add_doc(self, a):
        body = {k: a[k] for k in ('title', 'kind', 'path', 'content', 'format') if a.get(k) is not None}
        if body.get('path'):
            body['path'] = os.path.abspath(os.path.join(self.who['cwd'], os.path.expanduser(body['path'])))
        iid = a.get('issue_id') or self.ctx().get('issue_id')
        if iid:
            body['issue_id'] = iid
        elif self.who['host_session'].startswith('local_'):
            body['session'] = 'desktop:' + self.who['host_session']
        elif self.who['session']:
            body['session'] = self.who['session']
        j = self.c.call('POST', '/api/v2/docs', body)
        return {'doc_id': j['doc_id'], 'url': j['url'], 'linked': j.get('linked'),
                **{k: j[k] for k in ('storage', 'note') if k in j}}

    def report_progress(self, a):
        j = self.c.call('POST', '/api/v2/progress', {**{k: a[k] for k in ('step', 'status', 'text', 'major') if k in a},
                                                      **self.who})
        return {'path': j['path'], 'issue_id': j.get('issue_id') or ''}

    def start_run(self, a):
        iid = self.my_issue(a)
        j = self.c.call('POST', '/api/v2/run-requests', {'issue_id': iid, 'profile': a['profile'],
                                                         'budget_usd': a.get('budget_usd'), 'note': a.get('note'),
                                                         'requested_by': caller_label(self.who)})
        rq = j['run_request']
        return {'run_request': rq, 'state': 'awaiting_approval',
                'note': tr('Dispatch request {v0} filed: it starts after the user approves it on the board (budget {v1})', v0=rq['id'], v1=_budget_text(rq.get('budget_usd')))}

    def message_run(self, a):
        return self.c.call('POST', f"/api/v2/runs/{urllib.parse.quote(a['run_id'], safe='')}/message", {'text': a['text']})

    def get_run(self, a):
        return self.c.get(f"/api/v2/runs/{urllib.parse.quote(a['run_id'], safe='')}", {'tail': a.get('tail') or 50})

    # -- collaboration (docs/api-v3.md § M)
    def board(self):
        """The hub's board; when no hub answers, one built in this process (read-only tools keep working)."""
        try:
            return self.c.get('/api/v2/board', timeout=30)
        except HubError as e:
            if e.status:
                raise
            from . import board as B
            return B.build(B.load_config(), block_prs=None)

    def session(self, a):
        s = (a.get('session') or self.who.get('host_session') or self.who.get('session') or '').strip()
        if s:
            return s
        s = (self.ctx() or {}).get('session') or ''
        if not s:
            raise ToolError(tr('Which conversation are you? Give session (the session id)'))
        return s

    def agent(self):
        return 'codex' if os.environ.get('CODEX_THREAD_ID') and not self.who.get('host_session') \
            and not os.environ.get('CLAUDE_CODE_SESSION_ID') else 'claude'

    def write_claim(self, path, body):
        """POST to the hub; with no hub, the same rule on the store directly."""
        try:
            return self.c.call('POST', path, body)
        except HubError as e:
            if e.status:
                raise ToolError(e.msg)
        from . import collab as CL
        from .server import writes as W
        from .store import Missing
        st = W.get_store()
        try:
            if path.endswith('/status'):
                return {'claim': CL.set_status(st, body['session'], body.get('text') or '', body.get('state'),
                                               agent=body.get('agent') or '')}
            if path.endswith('/release'):
                return CL.release(st, body['session'])
            if path.endswith('/meta'):
                return {'meta': CL.set_meta(st, body.get('session'), task=body.get('task'), category=body.get('category'),
                                            priority=body.get('priority'), tags=body.get('tags'),
                                            title=body.get('title'),
                                            requirement_title=body.get('requirement_title'))}
            return {'claim': CL.claim(st, body['session'], issue=body.get('issue'), requirement=body.get('requirement'),
                                      new_requirement=body.get('new_requirement'), theme=body.get('theme'),
                                      agent=body.get('agent') or '', force=bool(body.get('force')))}
        except CL.ClaimConflict as e:
            raise ToolError(e.msg)
        except (Missing, ValueError) as e:
            raise ToolError(str(e))

    def board_overview(self, a):
        from . import collab_views as V
        return V.overview(self.board())

    def list_tasks(self, a):
        from . import collab_views as V
        return {'tasks': V.list_tasks(self.board(), a.get('space'), a.get('column'), a.get('requirement'),
                                      a.get('text'), a.get('limit') or 50)}

    def get_task(self, a):
        from . import collab_views as V
        b = self.board()
        i = V.find(b, a['task'])
        if not i:
            raise ToolError(tr('No such task on the board: {v0}', v0=a['task']))
        return V.task_detail(b, i)

    def whoami(self, a):
        from . import collab_views as V
        b = self.board()
        sess = (a.get('session') or self.who.get('host_session') or self.who.get('session') or '').strip()
        q = {**self.who, **({'session': sess} if a.get('session') else {})}
        try:
            ctx = self.c.get('/api/v2/context', q)
        except HubError:
            ctx = {}
        i = V.find(b, ctx.get('issue_id') or '') if ctx.get('issue_id') else None
        out = {'session': sess or ctx.get('session') or '', 'via': ctx.get('via'), 'task': None}
        if i:
            d = V.task_detail(b, i)
            out['task'] = {k: d[k] for k in ('id', 'issue_id', 'title', 'space', 'column', 'requirement',
                                             'requirement_id', 'claims', 'state_source')}
            if not d['requirement']:
                out['todo'] = tr('Not under a requirement yet: file it with link_requirement')
        return out

    def claim_task(self, a):
        return self.write_claim('/api/v2/claims', {'session': self.session(a), 'issue': a['task'],
                                                   'force': bool(a.get('force')), 'agent': self.agent()})

    def release_task(self, a):
        return self.write_claim('/api/v2/claims/release', {'session': self.session(a)})

    def set_status(self, a):
        return self.write_claim('/api/v2/claims/status', {'session': self.session(a), 'text': a.get('text'),
                                                          'state': a.get('state'), 'progress': a.get('progress'),
                                                          'agent': self.agent()})

    def link_requirement(self, a):
        if not (a.get('requirement') or a.get('new_requirement')):
            raise ToolError(tr("Give requirement (an existing requirement) or new_requirement (a new requirement's title)"))
        return self.write_claim('/api/v2/claims', {'session': self.session(a), 'requirement': a.get('requirement'),
                                                   'new_requirement': a.get('new_requirement'),
                                                   'theme': a.get('theme'), 'agent': self.agent()})

    def set_meta(self, a):
        keys = ('title', 'requirement_title', 'category', 'priority', 'tags')
        if not any(a.get(k) not in (None, '', []) for k in keys):
            raise ToolError(tr('Give at least one of title, requirement_title, category, priority, tags'))
        body = {'session': self.session(a) if not a.get('task') else (a.get('session') or ''),
                **{k: a[k] for k in ('task',) + keys if a.get(k) not in (None, '', [])}}
        return self.write_claim('/api/v2/claims/meta', body)

    def list_unclaimed(self, a):
        from . import collab_views as V
        return {'tasks': V.unclaimed(self.board(), a.get('space'), a.get('limit') or 20),
                'note': tr('Only a suggestion: whether to take one is up to you; claim with claim_task; nothing is dispatched automatically')}

    # -- approvals: reply text only
    def approve_text(self, a, flight=None):
        """flight: {'cancel': threading.Event, 'aid': None} shared with the reader thread, which sets cancel on
        notifications/cancelled; the approval is then expired on the hub (a deny) and the loop stops."""
        inp = a.get('input') if isinstance(a.get('input'), dict) else {}
        tool = a.get('tool_name') or ''
        limit = A.timeout_s(self.cfg_raw)
        deadline = time.time() + limit + 60
        flight = flight if flight is not None else {'cancel': threading.Event(), 'aid': None}
        try:
            ap = self.c.call('POST', '/api/v2/approvals', {'tool_name': tool, 'input': inp, 'run_id': self.who['run'],
                                                           'tool_use_id': a.get('tool_use_id'),
                                                           'requested_by': caller_label(self.who)})['approval']
            flight['aid'] = ap['id']
            if flight['cancel'].is_set() and ap['state'] == 'pending':
                ap = self.cancel_approval(ap['id']) or ap
            while ap['state'] == 'pending' and time.time() < deadline and not flight['cancel'].is_set():
                w = self.c.get(f"/api/v2/approvals/{ap['id']}/wait", {'timeout': WAIT_S}, timeout=WAIT_S + 20)
                ap = w['approval']
        except HubError as e:
            return json.dumps({'behavior': 'deny', 'message': tr('Cannot ask for approval ({v0}); denied {v1}', v0=e.msg, v1=tool or tr('this tool'))},
                              ensure_ascii=False)
        return A.reply_text(ap, inp)

    def cancel_approval(self, aid):
        try:
            return self.c.call('POST', f'/api/v2/approvals/{aid}/cancel', {})['approval']
        except HubError:
            return None


SCHEMAS = {t['name']: t['inputSchema'] for t in TOOLS}


def missing_args(name, args):
    return [k for k in SCHEMAS[name].get('required') or [] if args.get(k) in (None, '')]


def call_tool(tools, name, args, flight=None):
    """-> CallToolResult dict (without resultType). Internal errors propagate (Server._call answers them)."""
    if name == 'approve':
        return {'content': [{'type': 'text', 'text': tools.approve_text(args, flight)}]}
    miss = missing_args(name, args)
    if miss:
        return {'content': [{'type': 'text', 'text': tr('Missing arguments: ') + punct('list').join(miss)}], 'isError': True}
    try:
        res = getattr(tools, name)(args)
        return {'content': [{'type': 'text', 'text': _dump(res)}]}
    except (HubError, ToolError) as e:
        return {'content': [{'type': 'text', 'text': getattr(e, 'msg', None) or str(e)}], 'isError': True}


# ---------------------------------------------------------------- JSON-RPC over stdio

class Server:
    def __init__(self, out, tools=None):
        self.out = out
        self.tools = tools
        self.lock = threading.Lock()
        self.modern = False
        self.threads = []
        self.inflight = {}                            # request id -> {'cancel': Event, 'aid'} for approve calls

    def _tools(self):
        if self.tools is None:
            self.tools = Tools(Client(), caller())
        return self.tools

    def send(self, msg):
        line = json.dumps(msg, ensure_ascii=False, separators=(',', ':'))
        with self.lock:
            self.out.write(line + '\n')
            self.out.flush()

    @staticmethod
    def error(mid, code, message, data=None):
        e = {'code': code, 'message': message}
        if data is not None:
            e['data'] = data
        return {'jsonrpc': '2.0', 'id': mid, 'error': e}

    def result(self, mid, res):
        if self.modern and isinstance(res, dict):
            res = {'resultType': 'complete', **res}
        return {'jsonrpc': '2.0', 'id': mid, 'result': res}

    def handle_line(self, line):
        line = line.strip()
        if not line:
            return
        try:
            msg = json.loads(line)
        except ValueError:
            return self.send(self.error(None, ERR_PARSE, 'Parse error'))
        if isinstance(msg, list):                     # JSON-RPC batch (2025-03-26)
            if not msg:
                return self.send(self.error(None, ERR_REQUEST, 'Invalid Request'))
            replies = [r for r in (self.handle(m, inline=True) for m in msg) if r is not None]
            if replies:
                with self.lock:
                    self.out.write(json.dumps(replies, ensure_ascii=False) + '\n')
                    self.out.flush()
            return
        r = self.handle(msg)
        if r is not None:
            self.send(r)

    def handle(self, msg, inline=False):
        """Returns the reply, or None (a notification, or a tools/call answered later from a thread)."""
        if not isinstance(msg, dict) or msg.get('jsonrpc') != '2.0':
            return self.error(msg.get('id') if isinstance(msg, dict) else None, ERR_REQUEST, 'Invalid Request')
        mid, method = msg.get('id'), msg.get('method')
        if not isinstance(method, str):
            if 'result' in msg or 'error' in msg:
                return None                                   # a response from the client: nothing to do
            return self.error(mid, ERR_REQUEST, 'Invalid Request')
        params = msg.get('params') if isinstance(msg.get('params'), dict) else {}
        if 'id' not in msg:
            if method == 'notifications/cancelled':
                self.cancelled(params.get('requestId'))
            return None                                       # notifications/initialized, …
        ver = (params.get('_meta') or {}).get(META_VERSION) if isinstance(params.get('_meta'), dict) else None
        if ver is not None:
            if ver not in SUPPORTED:
                return self.error(mid, ERR_VERSION, 'Unsupported protocol version',
                                  {'supported': SUPPORTED, 'requested': ver})
            self.modern = ver in MODERN
        if method == 'initialize':
            req = params.get('protocolVersion')
            self.modern = False
            return self.result(mid, {'protocolVersion': req if req in LEGACY else LEGACY[0],
                                     'capabilities': {'tools': {'listChanged': False}},
                                     'serverInfo': SERVER_INFO, 'instructions': instructions()})
        if method == 'server/discover':
            self.modern = True
            return self.result(mid, {'supportedVersions': SUPPORTED, 'capabilities': {'tools': {'listChanged': False}},
                                     '_meta': {'io.modelcontextprotocol/serverInfo': SERVER_INFO},
                                     'instructions': instructions(), 'ttlMs': 0, 'cacheScope': 'private'})
        if method == 'ping':
            return self.result(mid, {})
        if method == 'tools/list':
            return self.result(mid, {'tools': tools()})
        if method == 'tools/call':
            name, args = params.get('name'), params.get('arguments') or {}
            if name not in TOOL_NAMES:
                return self.error(mid, ERR_PARAMS, f'Unknown tool: {name}')
            if not isinstance(args, dict):
                return self.error(mid, ERR_PARAMS, 'arguments must be an object')
            if inline:
                return self.result(mid, self._call(name, args))
            flight = {'cancel': threading.Event(), 'aid': None}
            if name == 'approve':
                self.inflight[mid] = flight

            def run():
                try:
                    res = self._call(name, args, flight)
                finally:
                    self.inflight.pop(mid, None)
                if not flight['cancel'].is_set():     # a cancelled request gets no response (MCP cancellation)
                    self.send(self.result(mid, res))
            t = threading.Thread(target=run, daemon=True)
            self.threads.append(t)
            t.start()
            return None
        return self.error(mid, ERR_METHOD, f'Method not found: {method}')

    def cancelled(self, request_id):
        """notifications/cancelled for an in-flight approve: stop waiting and expire the approval on the hub."""
        flight = self.inflight.get(request_id)
        if not flight:
            return
        flight['cancel'].set()
        if flight.get('aid'):
            threading.Thread(target=self._tools().cancel_approval, args=(flight['aid'],), daemon=True).start()

    def _call(self, name, args, flight=None):
        try:
            return call_tool(self._tools(), name, args, flight)
        except Exception as e:                                 # a bug must not kill the session
            print(f'agent-hub mcp: {name} failed: {type(e).__name__}: {e}', file=sys.stderr)
            if name == 'approve':
                return {'content': [{'type': 'text', 'text': json.dumps(
                    {'behavior': 'deny', 'message': tr('The approval service failed ({v0}); denied', v0=type(e).__name__)}, ensure_ascii=False)}]}
            return {'content': [{'type': 'text', 'text': tr('Agent Hub error: {v0}', v0=type(e).__name__)}], 'isError': True}

    def serve(self, inp):
        for line in inp:
            self.handle_line(line)
        for t in self.threads:
            t.join(timeout=1)


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if '--print-config' in argv:
        print(json.dumps(A.mcp_config(), ensure_ascii=False, indent=2))
        e = A.server_entry()
        print(tr('# or: claude mcp add agent_hub -- ') + ' '.join([e['command']] + e['args']), file=sys.stderr)
        return 0
    if '-h' in argv or '--help' in argv:
        print(tr("hub mcp               run Agent Hub's MCP server (stdio)\nhub mcp --print-config  print the mcpServers JSON to paste into the Claude / Codex config"))
        return 0
    try:
        sys.stdin.reconfigure(encoding='utf-8')
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    Server(sys.stdout).serve(sys.stdin)
    return 0
