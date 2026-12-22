"""The user's click before an agent spends money or uses a tool (docs/api-v3.md § H).

Two kinds of request wait here for the user:

- approval: a permission prompt of a hub run. Claude Code runs with
  `--permission-prompt-tool mcp__agent_hub__approve --mcp-config <data>/runs/<id>/mcp.json` (run_mcp_config below);
  the MCP tool `approve` creates the approval, long-polls `wait`, and answers Claude Code with reply_text(). A decision
  with remember=True allows that tool name for the rest of the run (later prompts are allowed at once, and recorded).
- run_request: MCP `start_run` asks for a new run; nothing starts until the user approves it, which calls
  agent_hub.dispatch.start(...).

Every function takes a Store. Errors: Missing (404), ValueError (400), Conflict (409); str(e) is Chinese.
"""
from __future__ import annotations

import hmac
import json
import math
import os
import secrets
import sys
import threading
import time

from . import config as C
from .i18n import N_, punct, tr
from .issue_meta import Conflict
from .model import APPROVAL_STATES
from .store import Missing, new_id

DEFAULT_TIMEOUT_S = 900
MAX_WAIT_S = 60
POLL_S = 0.2
SERVER_NAME = 'agent_hub'
PROMPT_TOOL = f'mcp__{SERVER_NAME}__approve'
MAX_INPUT_BYTES = 64 * 1024        # a tool input stored with its approval; bigger ones keep only their size
TOKEN_HEADER = 'X-Agent-Hub-Token'


# ---------------------------------------------------------------- decision token

_token = None
_token_lock = threading.Lock()


def decision_token() -> str:
    """A random token made once per server process. The server stamps it into the HTML it serves (meta
    `agent-hub-token`) and the decision routes require it in the X-Agent-Hub-Token header, so a decision comes from
    the board page, not from an agent's curl. The MCP server never gets it. Not a hard security boundary: anything
    that can fetch the page on 127.0.0.1 can read it; it stops agents that call the API directly."""
    global _token
    with _token_lock:
        if _token is None:
            _token = secrets.token_urlsafe(32)
        return _token


def token_ok(value) -> bool:
    return isinstance(value, str) and bool(value) and hmac.compare_digest(value.encode(), decision_token().encode())


def timeout_s(cfg) -> int:
    try:
        v = int(((cfg or {}).get('dispatch') or {}).get('approval_timeout_s') or DEFAULT_TIMEOUT_S)
    except (TypeError, ValueError):
        v = DEFAULT_TIMEOUT_S
    return max(1, v)


# ---------------------------------------------------------------- shaping

def summarize(tool, inp, n=120):
    """A one-line Chinese-friendly summary of what the tool wants to do (shown on the card)."""
    inp = inp if isinstance(inp, dict) else {}
    s = ''
    for k in ('command', 'file_path', 'path', 'notebook_path', 'url', 'pattern', 'query', 'prompt', 'description'):
        v = inp.get(k)
        if isinstance(v, str) and v.strip():
            s = v.strip()[:n * 4]
            break
    if not s and inp:
        parts = []
        for k in sorted(inp)[:20]:                   # bounded: never dump a huge input to make one line
            v = inp[k]
            v = v[:n] if isinstance(v, str) else json.dumps(v, ensure_ascii=False)[:n] if isinstance(v, (list, dict)) else v
            parts.append(f'{str(k)[:40]}={v}')
            if sum(len(str(x)) for x in parts) > n * 2:
                break
        s = ' '.join(str(x) for x in parts)
    s = ' '.join(s.split())
    return s if len(s) <= n else s[:n - 1] + '…'


def _row(r):
    if not r:
        return None
    d = dict(r)
    try:
        d['input'] = json.loads(d.pop('input_json') or 'null')
    except ValueError:
        d['input'] = None
    d['remember'] = bool(d.get('remember'))
    return d


def to_json(a):
    """The board / API shape (input left out; its summary is enough to decide)."""
    return {'id': a['id'], 'run_id': a.get('run_id') or '', 'tool': a['tool'], 'summary': a.get('summary') or '',
            'input_summary': a.get('summary') or '', 'state': a['state'], 'remember': bool(a.get('remember')),
            'requested_by': a.get('requested_by') or '', 'message': a.get('message') or '',
            'created_at': a.get('created_at'), 'decided_at': a.get('decided_at'),
            'issue_id': a.get('issue_id') or ''}


def run_issue(st, run_id):
    """The issue a hub run belongs to, or ''."""
    if not run_id:
        return ''
    try:
        r = st.db.execute('SELECT issue_id FROM run WHERE id=?', (run_id,)).fetchone()
    except Exception:            # no run table yet
        return ''
    return (r['issue_id'] or '') if r else ''


# ---------------------------------------------------------------- approvals

def get(st, aid):
    a = _row(st.db.execute('SELECT * FROM approval WHERE id=?', (aid,)).fetchone())
    if a:
        a['issue_id'] = run_issue(st, a.get('run_id'))
    return a


def expire_due(st, limit_s, now=None):
    """Marks every pending approval older than limit_s expired (a run that died never comes back to wait())."""
    now = now or time.time()
    cur = st.db.execute("UPDATE approval SET state='expired', message=?, decided_at=? WHERE state='pending' "
                        'AND created_at <= ?', (_expired_msg(limit_s), now, now - limit_s))
    if cur.rowcount:
        st._bump()
    return cur.rowcount


def _expired_msg(limit_s):
    return tr('nobody approved within {v0} minutes', v0=int(limit_s // 60)) if limit_s >= 60 else tr('nobody approved within {v0} seconds', v0=int(limit_s))


def pending(st, limit_s=None):
    """Pending approvals; with limit_s the overdue ones are expired first."""
    if limit_s:
        expire_due(st, limit_s)
    rows = st.db.execute("SELECT * FROM approval WHERE state='pending' ORDER BY created_at").fetchall()
    out = []
    for r in rows:
        a = _row(r)
        a['issue_id'] = run_issue(st, a.get('run_id'))
        out.append(a)
    return out


def remembered(st, run_id, tool) -> bool:
    if not run_id:
        return False
    return st.db.execute("SELECT 1 FROM approval WHERE run_id=? AND tool=? AND state='allowed' AND remember=1",
                         (run_id, tool)).fetchone() is not None


def create(st, run_id, tool, inp, tool_use_id=None, requested_by=None, now=None):
    """A pending approval, or an approval allowed at once when the user said "always allow" for this tool and run."""
    if not isinstance(tool, str) or not tool.strip():
        raise ValueError(tr('tool_name is missing'))
    tool = tool.strip()
    run_id = (run_id or '').strip()
    now = now or time.time()
    auto = remembered(st, run_id, tool)
    aid = new_id('ap_')
    raw = json.dumps(inp, ensure_ascii=False)
    if len(raw.encode()) > MAX_INPUT_BYTES:
        raw = json.dumps({'_truncated': True, 'bytes': len(raw.encode())})
    st.db.execute('INSERT INTO approval(id, run_id, tool, input_json, summary, tool_use_id, requested_by, state, '
                  'remember, message, created_at, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                  (aid, run_id, tool, raw, summarize(tool, inp), (tool_use_id or '')[:200] or None,
                   requested_by or None, 'allowed' if auto else 'pending', 0,
                   tr('this run is set to always allow') if auto else None, now, now if auto else None))
    if not auto:
        a = get(st, aid)
        ref = 'issue:' + a['issue_id'] if a['issue_id'] else ('run:' + run_id if run_id else 'approval:' + aid)
        st.add_event('needs_attention', ref, tr('Waiting for your approval · {tool} {v1}', tool=tool, v1=a['summary']).strip(), dedupe=f'approval|{aid}', ts=now)
    st._bump()
    return get(st, aid)


def decide(st, aid, decision, remember=False, message=None, now=None):
    if decision not in ('allow', 'deny'):
        raise ValueError(tr('decision can only be allow or deny'))
    if remember is not None and not isinstance(remember, bool):
        raise ValueError(tr('remember can only be true / false'))
    a = get(st, aid)
    if not a:
        raise Missing(tr('No such approval request: {aid}', aid=aid))
    if a['state'] != 'pending':
        raise Conflict(tr('This request was already handled ({v0})', v0=tr(STATE_ZH.get(a['state'], a['state']))))
    state = 'allowed' if decision == 'allow' else 'denied'
    cur = st.db.execute("UPDATE approval SET state=?, remember=?, message=?, decided_at=? WHERE id=? AND state='pending'",
                        (state, int(bool(remember) and state == 'allowed'), message or None, now or time.time(), aid))
    if not cur.rowcount:
        raise Conflict(tr('This request was already handled'))
    st._bump()
    return get(st, aid)


def expire_if_due(st, a, limit_s, now=None):
    now = now or time.time()
    if a and a['state'] == 'pending' and now - float(a.get('created_at') or now) >= limit_s:
        st.db.execute("UPDATE approval SET state='expired', message=?, decided_at=? WHERE id=? AND state='pending'",
                      (_expired_msg(limit_s), now, a['id']))
        st._bump()
        return get(st, a['id'])
    return a


def cancel(st, aid, now=None):
    """The MCP client cancelled the approve call (notifications/cancelled): a pending approval becomes expired, which
    answers as a deny. A decided one is left as it is."""
    if not get(st, aid):
        raise Missing(tr('No such approval request: {aid}', aid=aid))
    cur = st.db.execute("UPDATE approval SET state='expired', message=?, decided_at=? WHERE id=? AND state='pending'",
                        (tr('request cancelled'), now or time.time(), aid))
    if cur.rowcount:
        st._bump()
    return get(st, aid)


def wait(st, aid, wait_s, limit_s):
    """Blocks up to wait_s for a decision; marks the approval expired once limit_s passed since it was made."""
    a = get(st, aid)
    if not a:
        raise Missing(tr('No such approval request: {aid}', aid=aid))
    end = time.time() + max(0.0, min(float(wait_s), MAX_WAIT_S))
    while True:
        a = expire_if_due(st, get(st, aid), limit_s)
        if a['state'] != 'pending' or time.time() >= end:
            return a
        time.sleep(POLL_S)


STATE_ZH = {'pending': N_('pending'), 'allowed': N_('allowed'), 'denied': N_('denied'), 'expired': N_('expired')}
assert set(STATE_ZH) == set(APPROVAL_STATES)


def reply(a, inp):
    """The Claude Code permission-prompt-tool answer for a decided approval (a dict; reply_text() serialises it)."""
    tool = (a or {}).get('tool') or tr('this tool')
    state = (a or {}).get('state')
    if state == 'allowed':
        return {'behavior': 'allow', 'updatedInput': inp if isinstance(inp, dict) else {}}
    if state == 'denied':
        why = (a.get('message') or '').strip()
        return {'behavior': 'deny', 'message': tr('The user denied {tool}', tool=tool) + (punct('colon') + why if why else '')}
    if state == 'expired':
        return {'behavior': 'deny', 'message': tr('{v0}; denied {tool}', v0=a.get('message') or tr('nobody approved in time'), tool=tool)}
    return {'behavior': 'deny', 'message': tr('Approval timed out; denied {tool}', tool=tool)}


def reply_text(a, inp):
    return json.dumps(reply(a, inp), ensure_ascii=False)


# ---------------------------------------------------------------- run requests (MCP start_run)

def _rq(r):
    return dict(r) if r else None


def get_request(st, rqid):
    return _rq(st.db.execute('SELECT * FROM run_request WHERE id=?', (rqid,)).fetchone())


def pending_requests(st):
    return [dict(r) for r in st.db.execute("SELECT * FROM run_request WHERE state='pending' ORDER BY created_at")]


def request_json(rq):
    return {k: rq.get(k) for k in ('id', 'issue_id', 'profile', 'budget_usd', 'note', 'requested_by', 'state', 'run_id',
                                   'error', 'created_at', 'decided_at')}


def _budget(cfg, v):
    disp = (cfg or {}).get('dispatch') or {}
    if v is None or v == '':
        v = disp.get('budget_usd')
    if v is None or v == '':
        return None                      # no budget = no limit
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError(tr('budget_usd must be a number (dollars)'))
    mx = float(disp.get('max_budget_usd') or 20)
    if v <= 0 or v > mx:
        raise ValueError(tr('budget_usd must be between 0 and {mx:g} dollars', mx=mx))
    return round(float(v), 2)


def request_run(st, cfg, issue_id, profile, budget_usd=None, note=None, requested_by=None, now=None):
    if not isinstance(issue_id, str) or not st.has_issue(issue_id):
        raise Missing(tr('No such task: {issue_id}', issue_id=issue_id))
    profiles = ((cfg or {}).get('dispatch') or {}).get('profiles') or {}
    if profile not in profiles:
        raise ValueError(tr('No such agent profile: {profile} (choose from ', profile=profile) + ' / '.join(profiles) + punct('rparen'))
    budget = _budget(cfg, budget_usd)
    now = now or time.time()
    rqid = new_id('rq_')
    st.db.execute('INSERT INTO run_request(id, issue_id, profile, budget_usd, note, requested_by, state, created_at) '
                  "VALUES (?,?,?,?,?,?,'pending',?)", (rqid, issue_id, profile, budget, (note or '').strip() or None,
                                                       requested_by or None, now))
    label = (profiles.get(profile) or {}).get('label') or profile
    st.add_event('needs_attention', 'issue:' + issue_id, tr('Waiting for you to approve a dispatch · ') + label + ' · ' + (tr('cap ${v0:g}', v0=float(budget)) if budget else tr('no budget cap')),
                 dedupe=f'runreq|{rqid}', ts=now)
    st._bump()
    return get_request(st, rqid)


def _need_pending(st, rqid):
    rq = get_request(st, rqid)
    if not rq:
        raise Missing(tr('No such dispatch request: {rqid}', rqid=rqid))
    if rq['state'] == 'approving':
        # another approve claimed it and is still starting the run: say so, whether this caller read the row
        # before that claim (its own conditional UPDATE then matches nothing) or after it (here)
        raise Conflict(tr('This dispatch request is already being handled'))
    if rq['state'] != 'pending':
        raise Conflict(tr('This dispatch request was already handled'))
    return rq


def approve_request(st, cfg, rqid, dispatch, budget_usd=None, permission_mode=None):
    """Starts the run through dispatch.start (the module passed in). The request is claimed first (pending ->
    approving with a conditional UPDATE), so two clicks or two processes start one run; the loser gets Conflict
    "already being handled". A failed start puts the request back to pending with the error, so the user can fix it (a repo
    path, a budget) and approve again."""
    rq = _need_pending(st, rqid)
    budget = _budget(cfg, budget_usd if budget_usd is not None else rq['budget_usd'])
    cur = st.db.execute("UPDATE run_request SET state='approving' WHERE id=? AND state='pending'", (rqid,))
    if not cur.rowcount:
        raise Conflict(tr('This dispatch request is already being handled'))
    try:
        run = dispatch.start(rq['issue_id'], rq['profile'], budget_usd=budget, permission_mode=permission_mode,
                             repo=None, note=rq.get('note'))
    except BaseException as e:
        st.db.execute("UPDATE run_request SET state='pending', error=? WHERE id=? AND state='approving'",
                      (str(e) or type(e).__name__, rqid))
        st._bump()
        raise
    rid = (run or {}).get('id') if isinstance(run, dict) else None
    st.db.execute("UPDATE run_request SET state='approved', run_id=?, budget_usd=?, error=NULL, decided_at=? "
                  "WHERE id=? AND state='approving'",
                  (rid, budget, time.time(), rqid))
    st._bump()
    return get_request(st, rqid), run


def reject_request(st, rqid, message=None):
    _need_pending(st, rqid)
    cur = st.db.execute("UPDATE run_request SET state='rejected', error=?, decided_at=? WHERE id=? AND state='pending'",
                        (message or None, time.time(), rqid))
    if not cur.rowcount:
        raise Conflict(tr('This dispatch request is already being handled'))
    st._bump()
    return get_request(st, rqid)


# ---------------------------------------------------------------- MCP config for runs

def hub_bin():
    """bin/hub to start the MCP server with: `current/bin/hub` when this code runs from the installed copy (so a later
    `hub install` is picked up), else this checkout's. AGENT_HUB_MCP_BIN overrides."""
    if os.environ.get('AGENT_HUB_MCP_BIN'):
        return os.environ['AGENT_HUB_MCP_BIN']
    root = os.path.realpath(os.path.expanduser('~/.local/share/agent-hub'))
    current = os.path.join(root, 'current', 'bin', 'hub')
    if os.path.realpath(C.REPO_DIR).startswith(root + os.sep) and os.path.isfile(current):
        return current
    return os.path.join(C.REPO_DIR, 'bin', 'hub')


def server_entry(env=None):
    e = {'type': 'stdio', 'command': sys.executable or 'python3', 'args': [hub_bin(), 'mcp']}
    if env:
        e['env'] = dict(env)
    return e


def mcp_config(env=None):
    return {'mcpServers': {SERVER_NAME: server_entry(env)}}


def run_mcp_config(run_id, cfg=None) -> str:
    """Writes <data>/runs/<run id>/mcp.json for `claude --mcp-config` and returns its path. The server it names runs
    `bin/hub mcp` with AGENT_HUB_RUN_ID set, so tool calls and approvals belong to that run."""
    c = C.get()
    data = (cfg or {}).get('data_dir') if isinstance(cfg, dict) else None
    data = os.path.expanduser(os.environ.get('AGENT_HUB_DATA') or data or c.data_dir)
    env = {'AGENT_HUB_RUN_ID': run_id, 'AGENT_HUB_PORT': str(c.app_port), 'AGENT_HUB_DATA': data}
    d = os.path.join(data, 'runs', run_id)
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, 'mcp.json')
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(mcp_config(env), fh, ensure_ascii=False, indent=1)
    os.replace(tmp, path)
    return path


def claude_args(run_id, cfg=None) -> list:
    """The argv fragment for a run in permission mode 'approve'."""
    return ['--permission-prompt-tool', PROMPT_TOOL, '--mcp-config', run_mcp_config(run_id, cfg)]
