"""Chat in the dashboard (wave 3, track K; contract docs/api-v3.md § K): talk to the local Claude Code / Codex CLIs.

Claude: one long-lived process per open chat,
    claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
           --model <m> --permission-mode <mode> --max-budget-usd <left>
           (--session-id <new> | --resume <id> | --resume <other> --fork-session)
           [--permission-prompt-tool mcp__agent_hub__approve --mcp-config <file>]  (mode "approve", track H)
with cwd = the chosen directory and the environment cleaned like a dispatched run. Each user turn is one stream-json
user message on stdin ({"type":"user","message":{"role":"user","content":[blocks]},"parent_tool_use_id":null}, images
as base64 image blocks). A reader thread turns stdout events into chat events fanned out to subscribers (SSE): delta,
tool, tool_result, result, state, error. A ring buffer keeps the current (or last) turn so a late subscriber sees it.
Interrupt = the control request {"type":"control_request","request_id":…,"request":{"subtype":"interrupt"}}, then
SIGINT / SIGTERM to the process group when the turn has not ended after a grace period. A process idle for
chat.idle_close_s (default 600) is closed; the next message reopens it with --resume.

Codex: one process per turn, `codex exec --json -C <dir> [--image=<p>…] -m <m> -s <sandbox> -` (or `codex exec fork
<id> --json … -` to continue a session the hub did not start), then `codex exec resume --json [--image=<p>…]
-c sandbox_mode="<sandbox>" -m <m> <id> -` (resume / fork have no -s; plan stays read-only through -c).

A chat's working directory is a configured repo (or inside it), a hub workspace, or a discovered session's cwd;
never /, home itself or a system tree. Cost: total_cost_usd is the session's running total and includes what a
resumed or forked session already spent; our own resumed session starts from the last total we saw, a fork of a
session we did not start treats its first result as a baseline (that turn's cost is reported as unknown). Whether
--max-budget-usd also counts the restored total is not documented.

Continuing a Desktop conversation (or any session still running elsewhere) forks (`--resume <id> --fork-session`):
the original is never written. A Claude Code CLI or Codex session that is not running may be continued in place
(resume_session + fork: false; `--resume <id>` / `codex exec resume <id>`), so the same conversation goes on.
The hub stores only an index row per chat (table `chat` in hub.db); messages are read back from the CLIs' own session
files (~/.claude/projects/<encoded cwd>/<session>.jsonl, ~/.codex/sessions/…/rollout-…-<id>.jsonl).

User errors raise ChatError(status, '<message>').
"""
from __future__ import annotations

import base64
import collections
import glob
import inspect
import json
import os
import queue
import re
import signal
import subprocess
import threading
import time
import uuid

from . import chat_images as CI
from . import dispatch as D
from . import events
from . import health as H
from .discover import _util as U
from .i18n import N_, punct, tr
from .store import Store

EXECUTORS = {'claude': 'claude-print', 'codex': 'codex-exec'}
STATES = ('idle', 'running', 'closed', 'failed')
MODES = ('default', 'acceptEdits', 'plan', 'auto', 'approve')
IMAGE_TYPES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
               '.webp': 'image/webp'}
MAX_IMAGE = 10 * 1024 * 1024
MAX_IMAGES = 8
MAX_TEXT = 20000
TOOL_CHARS = 400
RING = 2000
DEFAULTS = {'idle_close_s': 600, 'keepalive_s': 15, 'interrupt_grace_s': 5}
SID_RX = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$')          # never an option ("-x") on a command line
MODEL_RX = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._:\[\]/-]{0,79}$')
MAX_IMAGES_BYTES = 20 * 1024 * 1024
# never a chat's working directory: the file-system root, home itself and system trees
REFUSE_EXACT = ('/', '/Users', '/home', '/private', '/var', '/private/var', '/tmp', '/private/tmp', '/opt', '/Volumes')
REFUSE_TREES = ('/System', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/dev', '/Library', '/Applications',
                '/cores')
WORKSPACES_ROOT = '~/.local/share/agent-hub/workspaces'
END = object()          # sentinel a subscription returns when the manager shuts down

COLUMNS = [
    ('id', 'TEXT PRIMARY KEY'), ('executor', 'TEXT NOT NULL'), ('profile', 'TEXT'), ('model', 'TEXT'),
    ('dir', 'TEXT'), ('session_id', 'TEXT'), ('forked_from', 'TEXT'), ('issue_id', 'TEXT'),
    ('permission_mode', 'TEXT'), ('budget_usd', 'REAL'), ('cost_usd', 'REAL NOT NULL DEFAULT 0'),
    ('state', 'TEXT NOT NULL'), ('title', 'TEXT'), ('error', 'TEXT'), ('turns', 'INTEGER NOT NULL DEFAULT 0'),
    ('cli_total', 'REAL'),
    ('created_at', 'REAL'), ('last_at', 'REAL'),
    # 1: a CLI / Codex session started elsewhere, continued in place (resume_session + fork false), not a copy
    ('adopted', 'INTEGER NOT NULL DEFAULT 0'),
]
_NAMES = [c for c, _ in COLUMNS]


class ChatError(Exception):
    def __init__(self, status, msg):
        super().__init__(msg)
        self.status = status
        self.msg = msg


# ---------------------------------------------------------------- config / store

def load_cfg():
    from .board import load_config
    return load_config()


def chat_cfg(cfg) -> dict:
    out = dict(DEFAULTS)
    for k, v in ((cfg or {}).get('chat') or {}).items():
        if k in DEFAULTS and isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0:
            out[k] = float(v)
    return out


_stores = {}
_ready = set()
_slock = threading.Lock()


def store(cfg=None) -> Store:
    path = os.path.join(U.data_dir(cfg if cfg is not None else load_cfg()), 'hub.db')
    with _slock:
        st = _stores.get(path)
        if st is None:
            st = _stores[path] = Store(path)
    ensure(st)
    return st


def ensure(st):
    """Creates the chat table once per database path and process; adds columns a newer version introduced."""
    if st.path in _ready:
        return
    db = st.db
    db.execute('CREATE TABLE IF NOT EXISTS chat (' + ', '.join(f'{c} {t}' for c, t in COLUMNS) + ')')
    have = {r[1] for r in db.execute('PRAGMA table_info(chat)').fetchall()}
    for c, t in COLUMNS:
        if c not in have:
            db.execute(f'ALTER TABLE chat ADD COLUMN {c} {t.replace("PRIMARY KEY", "")}')
    db.execute('CREATE INDEX IF NOT EXISTS chat_issue ON chat(issue_id)')
    _ready.add(st.path)


def has_table(st) -> bool:
    return bool(st.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat'").fetchone())


def _row(st, cid):
    r = st.db.execute('SELECT * FROM chat WHERE id=?', (cid,)).fetchone()
    return {k: r[k] for k in r.keys()} if r else None


def all_rows(st, issue_id=None):
    sql, args = 'SELECT * FROM chat', []
    if issue_id is not None:
        sql += ' WHERE issue_id=?'
        args.append(issue_id)
    sql += ' ORDER BY last_at DESC, id'
    return [{k: r[k] for k in r.keys()} for r in st.db.execute(sql, args).fetchall()]


def _update(st, cid, **fields):
    fields = {k: v for k, v in fields.items() if k in _NAMES and k != 'id'}
    if fields:
        sets = ', '.join(f'{k}=?' for k in fields)
        st.db.execute(f'UPDATE chat SET {sets} WHERE id=?', list(fields.values()) + [cid])


def to_json(row, live=None) -> dict:
    keep = ('id', 'executor', 'profile', 'model', 'dir', 'session_id', 'forked_from', 'issue_id', 'permission_mode',
            'budget_usd', 'state', 'title', 'error', 'turns', 'created_at', 'last_at')
    out = {k: row.get(k) for k in keep}
    out['cost_usd'] = round(float(row.get('cost_usd') or 0), 4)
    out['running'] = bool(live and live.running)
    out['open'] = bool(live and live.proc is not None and live.proc.poll() is None)
    if row.get('executor') == 'codex':
        out['open'] = out['running']        # codex runs one process per turn
    if out['state'] == 'running' and not out['running']:
        out['state'] = 'idle'           # the process that ran it is gone (hub restarted)
    return out


def row_json(row) -> dict:
    """to_json with this process's live state when a manager runs here (discovery calls it)."""
    m = _mgr
    return to_json(row, m.lives.get(row['id']) if m else None)


# ---------------------------------------------------------------- small helpers

def _short(s, n=TOOL_CHARS):
    s = ' '.join(str(s or '').split())
    return s if len(s) <= n else s[:n - 1] + '…'


def _str(v, label, max_len=200, required=False):
    if v is None or v == '':
        if required:
            raise ChatError(400, tr('{label} is missing', label=label))
        return None
    if not isinstance(v, str):
        raise ChatError(400, tr('{label} must be text', label=label))
    v = v.strip()
    if required and not v:
        raise ChatError(400, tr('{label} cannot be empty', label=label))
    if len(v) > max_len:
        raise ChatError(400, tr('{label} is too long (at most {max_len} characters)', label=label, max_len=max_len))
    return v or None


def _content_text(c):
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return ' '.join(str(x.get('text') or '') for x in c if isinstance(x, dict) and x.get('type') in ('text', None))
    if isinstance(c, dict):
        return str(c.get('output') or c.get('content') or c.get('text') or '')
    return str(c or '')


def _encode_cwd(d):
    return re.sub(r'[^A-Za-z0-9]', '-', d or '')


def claude_file(sid, cfg, cwd=None):
    if not sid or not SID_RX.match(sid):
        return None
    root = U.path(cfg, 'claude_projects', '~/.claude/projects')
    if cwd:
        p = os.path.join(root, _encode_cwd(cwd), sid + '.jsonl')
        if os.path.isfile(p):
            return p
    hits = glob.glob(os.path.join(root, '*', sid + '.jsonl'))
    return hits[0] if hits else None


def codex_file(tid, cfg):
    if not tid or not SID_RX.match(tid):
        return None
    root = U.path(cfg, 'codex_sessions', '~/.codex/sessions')
    hits = glob.glob(os.path.join(root, '*', '*', '*', f'rollout-*-{tid}.jsonl'))
    return sorted(hits)[-1] if hits else None


def _jsonl(path):
    try:
        with open(path, 'rb') as fh:
            for line in fh:
                if line.strip():
                    j = U.loads(line)
                    if isinstance(j, dict):
                        yield j
    except OSError:
        return


def _first_cwd(path, key='cwd'):
    for j in _jsonl(path):
        if isinstance(j.get(key), str) and j[key]:
            return j[key]
        p = j.get('payload')
        if isinstance(p, dict) and isinstance(p.get(key), str) and p[key]:
            return p[key]
    return None


# ---------------------------------------------------------------- reading messages back from the CLIs' files

SKIP_USER = ('<command-', '<local-command', '<environment_context>', '<user_instructions>', '<permissions',
             '# AGENTS.md', '<system-reminder>')


def read_claude_messages(sid, cfg, cwd=None, limit=1000):
    """[{role: user|assistant|tool|tool_result, text, ts, name?, id?, tool_use_id?, is_error?}] from a transcript.
    Text and tool summaries only (tool entries ≤ 400 chars); thinking, meta lines and subagent lines are skipped."""
    f = claude_file(sid, cfg, cwd)
    if not f:
        return []
    out = []
    for j in _jsonl(f):
        t = j.get('type')
        if t not in ('user', 'assistant') or j.get('isMeta') or j.get('isSidechain') or j.get('isCompactSummary'):
            continue
        m = j.get('message') if isinstance(j.get('message'), dict) else {}
        c = m.get('content')
        ts = j.get('timestamp')
        if t == 'user':
            if isinstance(c, str):
                if c.strip() and not c.lstrip().startswith(SKIP_USER):
                    out.append({'role': 'user', 'text': c, 'ts': ts})
                continue
            texts, imgs = [], []
            for b in c if isinstance(c, list) else []:
                if not isinstance(b, dict):
                    continue
                if b.get('type') == 'text' and (b.get('text') or '').strip():
                    if not b['text'].lstrip().startswith(SKIP_USER):
                        texts.append(b['text'])
                elif b.get('type') == 'image':
                    u = CI.block_image(b)
                    if u:
                        imgs.append(u)
                    else:
                        texts.append(tr('[image]'))
                elif b.get('type') == 'tool_result':
                    e = {'role': 'tool_result', 'text': _short(_content_text(b.get('content'))), 'ts': ts,
                         'tool_use_id': b.get('tool_use_id')}
                    if b.get('is_error'):
                        e['is_error'] = True
                    ims = CI.images_of(b.get('content'))
                    if ims:
                        e['images'] = ims
                    out.append(e)
            if texts or imgs:
                e = {'role': 'user', 'text': ' '.join(texts), 'ts': ts}
                if imgs:
                    e['images'] = imgs[:CI.MAX_PER_MESSAGE]
                out.append(e)
        else:
            buf = []
            for b in c if isinstance(c, list) else []:
                if not isinstance(b, dict):
                    continue
                if b.get('type') == 'text' and (b.get('text') or '').strip():
                    buf.append(b['text'])
                elif b.get('type') == 'tool_use':
                    if buf:
                        out.append({'role': 'assistant', 'text': '\n'.join(buf), 'ts': ts})
                        buf = []
                    name = b.get('name') or tr('Tool')
                    out.append({'role': 'tool', 'name': name, 'id': b.get('id'), 'ts': ts,
                                'text': _short(f'{name} · {D._tool_input(name, b.get("input"))}')})
            if buf:
                out.append({'role': 'assistant', 'text': '\n'.join(buf), 'ts': ts})
    return out[-limit:]


# A user PermissionRequest hook (e.g. a desktop notifier app) can deny a headless session's prompt before the
# approve tool is asked; the CLI then reports this text as the tool result. Seen with another permission hook installed.
HOOK_DENY = re.compile(r'non-interactive session; auto-denied', re.I)
HOOK_DENY_HINT = (N_("This tool call never reached Agent Hub's approval: a PermissionRequest hook in this machine's Claude Code settings refused it first (it refuses every background session). To approve one by one, let that hook pass background sessions, or use auto / acceptEdits."))
_NOISE = re.compile(r'\bWARN(ING)?\b|codex_mcp_startup|failed to load skill|^- To |approval', re.I)


def _codex_args(name, args):
    try:
        a = json.loads(args) if isinstance(args, str) else args
    except ValueError:
        return _short(args, 160)
    if isinstance(a, dict):
        cmd = a.get('command') or a.get('cmd')
        if isinstance(cmd, list):
            return _short(' '.join(str(x) for x in cmd), 160)
        if cmd:
            return _short(cmd, 160)
        return D._tool_input(name, a)
    return _short(a, 160)


def read_codex_messages(tid, cfg, limit=1000):
    """Same shape from a Codex rollout: response_item messages (user / assistant), tool calls and their outputs.
    Instructions, developer messages, environment context and reasoning are skipped."""
    f = codex_file(tid, cfg)
    if not f:
        return []
    out = []
    for j in _jsonl(f):
        if j.get('type') != 'response_item' or not isinstance(j.get('payload'), dict):
            continue
        p = j['payload']
        ts = j.get('timestamp')
        ty = p.get('type')
        if ty == 'message' and p.get('role') in ('user', 'assistant'):
            text = '\n'.join(str(b.get('text') or '') for b in p.get('content') or []
                             if isinstance(b, dict) and b.get('type') in ('input_text', 'output_text', 'text')).strip()
            imgs = CI.images_of(p.get('content'))
            if (not text and not imgs) or (p['role'] == 'user' and text.startswith(SKIP_USER)):
                continue
            out.append({'role': p['role'], 'text': text, 'ts': ts, **({'images': imgs} if imgs else {})})
        elif ty in ('function_call', 'custom_tool_call'):
            name = p.get('name') or tr('Tool')
            out.append({'role': 'tool', 'name': name, 'id': p.get('call_id'), 'ts': ts,
                        'text': _short(f'{name} · {_codex_args(name, p.get("arguments", p.get("input")))}')})
        elif ty == 'local_shell_call':
            act = p.get('action') if isinstance(p.get('action'), dict) else {}
            out.append({'role': 'tool', 'name': 'shell', 'id': p.get('call_id'), 'ts': ts,
                        'text': _short('shell · ' + _codex_args('shell', act))})
        elif ty in ('function_call_output', 'custom_tool_call_output'):
            out.append({'role': 'tool_result', 'tool_use_id': p.get('call_id'), 'ts': ts,
                        'text': _short(_content_text(p.get('output')))})
    return out[-limit:]


# ---------------------------------------------------------------- live chats

class Live:
    """One chat's in-process state: its process, subscribers and the buffered events of the current turn."""

    def __init__(self, cid):
        self.cid = cid
        self.lock = threading.RLock()
        self.write_lock = threading.Lock()   # one writer on the process's stdin at a time (never under self.lock)
        self.proc = None
        self.subs = set()
        self.ring = collections.deque(maxlen=RING)
        self.seq = 0
        self.running = False
        self.turn = 0
        self.turn_at = 0.0
        self.last_activity = time.time()
        self.stopping = set()            # processes we stop on purpose (close, idle, interrupt)
        self.interrupting = False
        self.fail_msg = ''                  # the CLI's own reason for the last failed turn (codex turn.failed)
        self.new_text = False               # the next text delta opens a new assistant message
        self.hook_deny_said = False         # HOOK_DENY_HINT shown once per open process
        self.partial = False             # this process streams text deltas (--include-partial-messages)
        self.proc_total = 0.0            # last total_cost_usd this process reported
        self.baseline = False            # the next total is a baseline (a fork restored a total we do not know)
        self.seen_items = set()

    def emit(self, event, data, buffer=True):
        events.touch()                  # a chat that talks keeps the hub from idle-exiting
        with self.lock:
            self.seq += 1
            ev = {'id': self.seq, 'event': event, 'data': data}
            if buffer:
                self._buffer(ev)
            for q in list(self.subs):
                try:
                    q.put_nowait(ev)
                except queue.Full:       # a subscriber that cannot keep up is closed; it reconnects with Last-Event-ID
                    self.subs.discard(q)
                    with q.mutex:
                        q.queue.clear()
                    q.put_nowait(END)

    def _buffer(self, ev):
        """Ring of the current turn. Consecutive deltas are coalesced into one entry (with the id and text offset of
        every piece) so a long answer never pushes its own beginning out of the ring."""
        last = self.ring[-1] if self.ring else None
        text = str(ev['data'].get('text') or '') if ev['event'] == 'delta' else ''
        new = bool(ev['data'].get('new')) if ev['event'] == 'delta' else False
        if ev['event'] == 'delta' and not new and last is not None and last['event'] == 'delta':
            last['pieces'].append((ev['id'], len(last['text'])))
            last['text'] += text
            last['id'] = ev['id']
        elif ev['event'] == 'delta':
            self.ring.append({'id': ev['id'], 'event': 'delta', 'text': text, 'pieces': [(ev['id'], 0)], 'new': new})
        else:
            self.ring.append(ev)

    def replay(self, last_id=None):
        """Buffered events newer than last_id; a coalesced delta run is cut at the first piece after last_id."""
        out = []
        for e in self.ring:
            if last_id is not None and e['id'] <= last_id:
                continue
            if e['event'] != 'delta':
                out.append(e)
                continue
            start = 0
            if last_id is not None:
                start = next((off for pid, off in e['pieces'] if pid > last_id), 0)
            data = {'text': e['text'][start:]}
            if e.get('new') and start == 0:
                data['new'] = True
            out.append({'id': e['id'], 'event': 'delta', 'data': data})
        return out


class Subscription:
    def __init__(self, live, q):
        self.live = live
        self.q = q

    def get(self, timeout=None):
        """The next event, None on timeout, END when the stream must close (manager shut down, or this subscriber
        fell too far behind)."""
        try:
            return self.q.get(timeout=timeout)
        except queue.Empty:
            return None

    def close(self):
        with self.live.lock:
            self.live.subs.discard(self.q)


def _refused_dir(d):
    rp = os.path.realpath(d)
    home = os.path.realpath(os.path.expanduser('~'))
    if rp in REFUSE_EXACT or rp == home or rp in {os.path.realpath(x) for x in REFUSE_EXACT}:
        return True
    trees = REFUSE_TREES + tuple(os.path.realpath(x) for x in REFUSE_TREES)
    return any(rp == t or rp.startswith(t + os.sep) for t in trees)


def _inside(d, root):
    d, root = os.path.realpath(d), os.path.realpath(root)
    return d == root or d.startswith(root.rstrip(os.sep) + os.sep)


def _alive(p):
    return p is not None and p.poll() is None


def _stop_proc(p, grace=3.0, close_stdin=True):
    """Ends a chat process: EOF on stdin first (claude exits after its turn), then SIGTERM, then SIGKILL."""
    if p is None:
        return
    if close_stdin and p.stdin:
        try:
            p.stdin.close()
        except Exception:
            pass
    try:
        p.wait(timeout=grace)
        return
    except subprocess.TimeoutExpired:
        pass
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(p.pid, sig)
        except (ProcessLookupError, PermissionError, OSError):
            return
        try:
            p.wait(timeout=2)
            return
        except subprocess.TimeoutExpired:
            continue


class ChatManager:
    def __init__(self):
        self.lives = {}
        self.cfg = None                 # the cfg of the last create / message (the idle watch reads chat.* from it)
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._watch = threading.Thread(target=self._watch_loop, daemon=True, name='chat-idle')
        self._watch.start()

    # -------------------------------------------------------------- plumbing
    def _live(self, cid):
        with self._lock:
            lv = self.lives.get(cid)
            if lv is None:
                lv = self.lives[cid] = Live(cid)
            return lv

    def _need(self, st, cid):
        if not isinstance(cid, str) or not SID_RX.match(cid):
            raise ChatError(404, tr('No such conversation: {cid}', cid=cid))
        row = _row(st, cid)
        if not row:
            raise ChatError(404, tr('No such conversation: {cid}', cid=cid))
        return row

    def _json(self, row):
        return to_json(row, self.lives.get(row['id']))

    def _state(self, live, row, state=None):
        j = to_json(row, live)
        return {'state': state or j['state'], 'open': j['open'], 'running': j['running'], 'cost_usd': j['cost_usd'],
                'session_id': j['session_id']}

    def subscriber_count(self, cid):
        lv = self.lives.get(cid)
        return len(lv.subs) if lv else 0

    # -------------------------------------------------------------- create / read
    def create(self, executor=None, profile=None, dir=None, wid=None, repo=None, resume_session=None, fork=None,
               permission_mode=None, issue_id=None, budget_usd=None, model=None, cfg=None):
        cfg = cfg or load_cfg()
        st = store(cfg)
        disp = D._disp(cfg)
        executor = _str(executor, 'executor', 20)
        profile = _str(profile, 'profile', 40)
        if executor is not None and executor not in EXECUTORS:
            raise ChatError(400, tr('executor can only be claude or codex'))
        profiles = disp.get('profiles') or {}
        if profile:
            prof = profiles.get(profile)
            if not prof:
                raise ChatError(400, tr('No such agent profile: {profile}', profile=profile))
            runner = prof.get('runner')
            ex = next((k for k, v in EXECUTORS.items() if v == runner), None)
            if not ex:
                raise ChatError(400, tr('Profile {profile} cannot chat (runner {runner})', profile=profile, runner=runner))
            if executor and executor != ex:
                raise ChatError(400, tr('Profile {profile} is {ex}, not {executor}', profile=profile, ex=ex, executor=executor))
            executor = ex
        elif executor:
            want = EXECUTORS[executor]
            names = [disp.get('default_profile')] + list(profiles)
            profile = next((n for n in names if n and (profiles.get(n) or {}).get('runner') == want), None)
            prof = profiles.get(profile) or {}
        else:
            raise ChatError(400, tr('Choose claude or codex'))
        model = _str(model, 'model', 80) or prof.get('model')
        if not model or not MODEL_RX.match(model):
            raise ChatError(400, tr('No model available (the profile has no model)'))
        mode = permission_mode if permission_mode not in (None, '') else (disp.get('permission_mode') or 'auto')
        if mode == 'bypassPermissions':
            raise ChatError(400, tr('bypassPermissions (skipping every permission check) is not allowed'))
        if mode not in MODES:
            raise ChatError(400, tr('Unsupported permission mode: {mode} (choose from {v1})', mode=mode, v1=" / ".join(MODES)))
        if mode == 'approve' and executor == 'codex':
            raise ChatError(400, tr('Codex does not support approving one by one'))
        try:
            if budget_usd is not None and (isinstance(budget_usd, bool) or not isinstance(budget_usd, (int, float))):
                raise ChatError(400, tr('The budget must be a number (dollars)'))
            budget = D._budget(cfg, budget_usd if budget_usd is not None
                               else (prof.get('budget_usd') or disp.get('default_budget_usd')))
        except D.DispatchError as e:
            raise ChatError(e.status, e.message)
        if issue_id is not None:
            if not isinstance(issue_id, str) or not issue_id or not st.has_issue(issue_id):
                raise ChatError(404, tr('No such task: {issue_id}', issue_id=issue_id))
        if fork is not None and not isinstance(fork, bool):
            raise ChatError(400, tr('fork can only be true / false'))
        given = [k for k, v in (('dir', dir), ('wid', wid), ('repo', repo)) if v]
        if len(given) > 1:
            raise ChatError(400, tr('Give only one of dir / wid / repo'))
        cwd = None
        if dir:
            d = _str(dir, 'dir', 1000)
            d = os.path.expanduser(d)
            if not os.path.isabs(d) or not os.path.isdir(d):
                raise ChatError(400, tr('Directory not found: {dir}', dir=dir))
            cwd = os.path.realpath(d)
            self._check_dir(cfg, cwd)
        elif repo:
            key = D.repo_key(cfg, _str(repo, 'repo', 100))
            path = D.repo_paths(cfg, D._store(cfg)).get(key) if key else None
            if not path:
                raise ChatError(400, tr('No local checkout of {repo} found', repo=repo))
            cwd = os.path.realpath(path)
        elif wid:
            cwd = self._wid_dir(cfg, _str(wid, 'wid', 100))
        forked_from = None
        adopted = None
        resume_session = _str(resume_session, 'resume_session', 100)
        if resume_session:
            sid = resume_session
            if fork is False and sid.startswith('local_'):
                raise ChatError(400, tr('A Desktop conversation can only be continued as a copy (fork)'))
            if not SID_RX.match(sid):
                raise ChatError(400, tr('Bad conversation id: {resume_session}', resume_session=resume_session))
            if executor == 'claude':
                if sid.startswith('local_'):
                    sid = self._desktop_cli_id(cfg, sid)
                f = claude_file(sid, cfg)
                if not f:
                    raise ChatError(404, tr('Claude conversation not found: {resume_session}', resume_session=resume_session))
            else:
                f = codex_file(sid, cfg)
                if not f:
                    raise ChatError(404, tr('Codex conversation not found: {resume_session}', resume_session=resume_session))
            if not cwd:
                c = _first_cwd(f)
                cwd = os.path.realpath(c) if c and os.path.isdir(c) else None
            if fork is False:
                adopted = self._in_place(cfg, st, executor, resume_session, sid)
                if adopted is not None and not isinstance(adopted, str):
                    return self._json(adopted)            # this session is already continued by a hub chat
            else:
                forked_from = sid
        if not cwd:
            raise ChatError(400, tr('Choose a directory, workspace or repo'))
        if _refused_dir(cwd):
            raise ChatError(400, tr('Cannot chat in this directory: {cwd} (choose a repo or workspace)', cwd=cwd))
        cid = 'c_' + uuid.uuid4().hex[:10]
        now = time.time()
        row = {'id': cid, 'executor': executor, 'profile': profile, 'model': model, 'dir': cwd,
               'session_id': adopted or (str(uuid.uuid4()) if executor == 'claude' and not forked_from else None),
               'adopted': 1 if adopted else 0,
               'forked_from': forked_from, 'issue_id': issue_id, 'permission_mode': mode, 'budget_usd': budget,
               'cost_usd': 0.0, 'state': 'idle', 'turns': 0, 'created_at': now, 'last_at': now}
        keys = list(row)
        st.db.execute(f'INSERT INTO chat ({", ".join(keys)}) VALUES ({", ".join("?" for _ in keys)})',
                      [row[k] for k in keys])
        if issue_id:
            st.lock_membership(f'hub-chat:{cid}', f'issue:{issue_id}', tr('Chat on the board'))
        return self._json(_row(st, cid))

    def _in_place(self, cfg, st, executor, given, sid):
        """May this session be continued in place (written to, not copied)? Only a Claude Code CLI or Codex session
        that is not running anywhere: never a Desktop conversation (it stays a copy), a dispatched run's session (it
        continues in its run) or a session a process is working in. Returns the session id, or the hub chat row
        that already continues it."""
        if given.startswith('local_'):
            raise ChatError(400, tr('A Desktop conversation can only be continued as a copy (fork)'))
        from . import runs as R
        if sid in R.session_ids(D._store(cfg)):
            raise ChatError(409, tr('This conversation was dispatched by Agent Hub; continue it in its workspace'))
        r = st.db.execute('SELECT * FROM chat WHERE session_id=? AND executor=? ORDER BY last_at DESC',
                          (sid, executor)).fetchone()
        if r:
            return {k: r[k] for k in r.keys()}
        from .discover import discover_all
        records, _ = discover_all(cfg)
        for rec in records:
            ids = {rec.native_id, *[x for x in rec.extra.get('cli_ids') or [] if isinstance(x, str)]}
            if sid not in ids:
                continue
            if rec.source == 'desktop':
                raise ChatError(400, tr('A Desktop conversation can only be continued as a copy (fork)'))
            if rec.state in ('running', 'waiting'):
                raise ChatError(409, tr('This conversation is still running elsewhere and cannot be continued directly; continue a copy instead'))
        return sid

    def _check_dir(self, cfg, d):
        """A dir given by hand must be a configured repo (or inside one: its worktrees), a hub workspace, or the cwd
        (or inside the cwd) of a discovered session. Root, home itself and system trees never are."""
        if _refused_dir(d):
            raise ChatError(400, tr('Cannot chat in this directory: {d} (choose a repo or workspace)', d=d))
        roots = [p for p in D.repo_paths(cfg, D._store(cfg)).values() if p]
        roots.append(os.path.expanduser(WORKSPACES_ROOT))
        if any(_inside(d, r) for r in roots):
            return
        from .discover import discover_all
        records, _ = discover_all(cfg)
        for r in records:
            for c in (r.cwd, r.worktree):
                if c and not _refused_dir(os.path.realpath(c)) and _inside(d, c):
                    return
        raise ChatError(400, tr("This directory is not a configured repo, a workspace or a conversation's directory: {d}", d=d))

    def _wid_dir(self, cfg, wid):
        from . import grouping as G
        from .discover import discover_all
        records, _ = discover_all(cfg)
        for r in records:
            if 'w_' + G.short_id(r) == wid:
                for d in (r.worktree, r.cwd):
                    if d and os.path.isdir(d):
                        return os.path.realpath(d)
                raise ChatError(400, tr("This workspace's directory is gone"))
        raise ChatError(404, tr('No such workspace: {wid}', wid=wid))

    def _desktop_cli_id(self, cfg, local_id):
        from .discover import desktop
        recs, _ = desktop.discover(cfg)
        for r in recs:
            if r.native_id == local_id:
                ids = [x for x in r.extra.get('cli_ids') or [] if isinstance(x, str)]
                if ids:
                    return ids[-1]
                break
        raise ChatError(404, tr('This Desktop conversation has no Claude session to continue: {local_id}', local_id=local_id))

    def list(self, issue_id=None, cfg=None):
        st = store(cfg)
        return [self._json(r) for r in all_rows(st, issue_id)]

    def get(self, cid, cfg=None, limit=1000):
        cfg = cfg or load_cfg()
        st = store(cfg)
        row = self._need(st, cid)
        j = self._json(row)
        if row['state'] == 'running' and j['state'] != 'running':
            _update(st, cid, state='idle')
        sid = row.get('session_id') or row.get('forked_from')
        if row['executor'] == 'claude':
            msgs = read_claude_messages(sid, cfg, cwd=row.get('dir'), limit=limit) if sid else []
        else:
            msgs = read_codex_messages(sid, cfg, limit=limit) if sid else []
        return {'chat': j, 'messages': msgs}

    def subscribe(self, cid, last_id=None, replay=True, cfg=None, maxsize=20000):
        """A subscription: a `state` snapshot first, then (with replay) the buffered events of the current or last turn
        newer than last_id, then live events. A subscriber more than maxsize events behind gets END."""
        st = store(cfg)
        row = self._need(st, cid)
        live = self._live(cid)
        q = queue.Queue(maxsize=max(2, int(maxsize)))
        with live.lock:
            backlog = [{'event': 'state', 'data': self._state(live, row)}] + (live.replay(last_id) if replay else [])
            for ev in backlog[:q.maxsize - 1]:
                q.put_nowait(ev)
            live.subs.add(q)
        return Subscription(live, q)

    # -------------------------------------------------------------- turns
    def _images(self, images, cfg):
        if images is None:
            return []
        if not isinstance(images, list) or len(images) > MAX_IMAGES:
            raise ChatError(400, tr('images must be a list of paths (at most {MAX_IMAGES})', MAX_IMAGES=MAX_IMAGES))
        root = os.path.realpath(os.path.join(U.data_dir(cfg), 'uploads'))
        out, total = [], 0
        for p in images:
            if not isinstance(p, str) or not p:
                raise ChatError(400, tr('An image path must be text'))
            rp = os.path.realpath(os.path.expanduser(p))
            if not rp.startswith(root + os.sep):
                raise ChatError(400, tr('Upload images to the board first (only files in the uploads directory are accepted)'))
            ext = os.path.splitext(rp)[1].lower()
            if ext not in IMAGE_TYPES:
                raise ChatError(400, tr('Only png / jpg / gif / webp images are supported'))
            if not os.path.isfile(rp):
                raise ChatError(400, tr('Image is gone: {v0}', v0=os.path.basename(rp)))
            size = os.path.getsize(rp)
            if size > MAX_IMAGE:
                raise ChatError(400, tr('Image too large (10 MB each at most)'))
            total += size
            if total > MAX_IMAGES_BYTES:
                raise ChatError(400, tr('Images too large in total (20 MB per message at most)'))
            out.append(rp)
        return out

    @staticmethod
    def claude_line(text, imgs):
        """The stream-json user message line (bytes). Images become base64 image blocks."""
        content = [{'type': 'text', 'text': text}]
        for p in imgs:
            with open(p, 'rb') as fh:
                data = base64.b64encode(fh.read()).decode('ascii')
            content.append({'type': 'image', 'source': {'type': 'base64',
                                                        'media_type': IMAGE_TYPES[os.path.splitext(p)[1].lower()],
                                                        'data': data}})
        return (json.dumps({'type': 'user', 'message': {'role': 'user', 'content': content},
                            'parent_tool_use_id': None}, ensure_ascii=False) + '\n').encode()

    def message(self, cid, text, images=None, cfg=None):
        """Starts a turn. Slow work (reading and encoding images, `--help` probes, the MCP config, the stdin write)
        happens outside the chat lock so the reader thread and other requests never wait on it."""
        cfg = cfg or load_cfg()
        self.cfg = cfg
        st = store(cfg)
        text = _str(text, tr('Message'), MAX_TEXT, required=True)
        imgs = self._images(images, cfg)
        row = self._need(st, cid)
        live = self._live(cid)
        if live.running:
            raise ChatError(409, tr('It is still answering; wait for it to finish or press Stop first'))
        if row['executor'] == 'claude':
            payload = self.claude_line(text, imgs)
            binary = D.runner_bin(cfg, 'claude-print')
            if not binary:
                raise ChatError(501, tr('claude command not found'))
            D.claude_features(binary)                      # cached `--help` probe
            approve = row.get('permission_mode') == 'approve' and not _alive(live.proc)
            mcp = self._approve_config(row, cfg) if approve else None
        else:
            payload = text.encode()
            binary = D.runner_bin(cfg, 'codex-exec')
            if not binary:
                raise ChatError(501, tr('codex command not found'))
            if row.get('session_id') and not D.codex_features(binary)['resume']:
                raise ChatError(501, tr('This codex version cannot continue a conversation (no exec resume)'))
            mcp = None
        with live.lock:
            row = _row(st, cid)
            if live.running:
                raise ChatError(409, tr('It is still answering; wait for it to finish or press Stop first'))
            if (row['executor'] == 'claude' and D.has_budget(row.get('budget_usd'))
                    and float(row.get('cost_usd') or 0) >= float(row['budget_usd'])):
                raise ChatError(409, tr('The budget is used up (${v0:.2f} / ${v1:g}); start a new conversation', v0=float(row.get('cost_usd') or 0), v1=float(row.get('budget_usd') or 0)))
            if row['executor'] == 'claude':
                if not _alive(live.proc):
                    if row.get('permission_mode') == 'approve' and mcp is None:
                        raise ChatError(409, tr('The process just closed; send it again'))
                    self._spawn_claude(live, row, cfg, st, binary, mcp)
            else:
                self._spawn_codex(live, row, cfg, st, binary, imgs)
            p = live.proc
            live.ring.clear()
            live.interrupting = False
            live.seen_items = set()
            live.running = True
            live.turn += 1
            live.turn_at = live.last_activity = time.time()
            fields = {'state': 'running', 'last_at': time.time(), 'turns': int(row.get('turns') or 0) + 1,
                      'error': None}
            if not row.get('title'):
                fields['title'] = _short(text, 60)
            _update(st, cid, **fields)
            row = _row(st, cid)
            live.emit('state', self._state(live, row, 'running'))
        self._write(live, p, payload, close=row['executor'] == 'codex')
        return self._json(_row(st, cid))

    def _write(self, live, p, data, close=False):
        """Writes to the process's stdin outside the chat lock. A failed write ends the process; the reader thread
        then reports the turn as failed."""
        try:
            with live.write_lock:
                p.stdin.write(data)
                p.stdin.flush()
                if close:
                    p.stdin.close()
        except (BrokenPipeError, OSError, ValueError):
            _stop_proc(p, grace=1, close_stdin=False)
            raise ChatError(500, tr('The process did not take the message; this turn was not sent'))

    def _approve_config(self, row, cfg):
        try:
            from .approvals import run_mcp_config
        except ImportError:
            raise ChatError(501, tr('Approving one by one is not installed yet (agent_hub.approvals)'))
        rid = 'chat:' + row['id']
        try:
            params = list(inspect.signature(run_mcp_config).parameters.values())
        except (TypeError, ValueError):
            params = []
        positional = [x for x in params if x.kind in (x.POSITIONAL_ONLY, x.POSITIONAL_OR_KEYWORD)]
        takes_cfg = len(positional) >= 2 or any(x.kind == x.VAR_POSITIONAL for x in params)
        try:
            res = run_mcp_config(rid, cfg) if takes_cfg else run_mcp_config(rid)
        except Exception as e:
            raise ChatError(500, tr('Could not make the MCP config for approval mode: {v0}: {v1}', v0=type(e).__name__, v1=_short(e, 160)))
        if isinstance(res, dict):
            d = os.path.join(U.data_dir(cfg), 'chats', row['id'])
            os.makedirs(d, exist_ok=True)
            path = os.path.join(d, 'mcp.json')
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, 'w', encoding='utf-8') as fh:
                json.dump(res, fh)
            os.chmod(path, 0o600)
            return path
        if not res:
            raise ChatError(500, tr('The MCP config for approval mode was not made'))
        return str(res)

    def claude_argv(self, row, cfg, binary, mcp=None):
        """--session-id while the CLI has not written the session yet (also after a first turn that crashed),
        --resume once the session file exists, --resume <other> --fork-session for a copy of someone else's."""
        feats = D.claude_features(binary)
        mode = row.get('permission_mode') or 'auto'
        argv = [binary, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
                '--include-partial-messages', '--model', row['model'],
                '--permission-mode', D._cli_mode('default' if mode == 'approve' else mode, feats)]
        if D.has_budget(row.get('budget_usd')):          # a chat without a budget has no cap
            left = max(0.01, float(row['budget_usd']) - float(row.get('cost_usd') or 0))
            argv += ['--max-budget-usd', f'{left:.2f}']
        sid = row.get('session_id')
        if sid and claude_file(sid, cfg, row.get('dir')):
            argv += ['--resume', sid]
        elif row.get('forked_from'):
            argv += ['--resume', row['forked_from'], '--fork-session']
        elif sid:
            argv += ['--session-id', sid]
        else:
            raise ChatError(409, tr('This conversation has no session id; cannot open it'))
        env = D._child_env()
        if mode == 'approve':
            argv += ['--permission-prompt-tool', 'mcp__agent_hub__approve',
                     '--mcp-config', mcp or self._approve_config(row, cfg)]
            if feats.get('permission_prompts_host'):
                argv += ['--permission-prompts', 'host']    # prompts go to the approve tool, whatever the default
            env['AGENT_HUB_RUN_ID'] = 'chat:' + row['id']
        elif feats.get('permission_prompts_none'):
            argv += ['--permission-prompts', 'none']
        return argv, env

    def _popen(self, argv, row, cfg, env):
        if not os.path.isdir(row['dir'] or ''):
            raise ChatError(409, tr('Directory is gone: {v0}', v0=row['dir']))
        d = os.path.join(U.data_dir(cfg), 'chats', row['id'])
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, 'stderr.log'), 'ab') as ferr:
            try:
                return subprocess.Popen(argv, cwd=row['dir'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=ferr, start_new_session=True, env=env, close_fds=True)
            except OSError as e:
                raise ChatError(500, tr('Could not start: {v0}: {v1}', v0=type(e).__name__, v1=str(e)[:160]))

    def _spawn_claude(self, live, row, cfg, st, binary, mcp=None):
        argv, env = self.claude_argv(row, cfg, binary, mcp)
        p = self._popen(argv, row, cfg, env)
        live.proc = p
        live.partial = False
        live.baseline = False
        # total_cost_usd counts what a resumed or forked session already spent. Our own session: start from the last
        # total we saw. A fork: the original's total when it is one of our chats, else the first result is a baseline.
        if '--fork-session' in argv:
            r = st.db.execute('SELECT cli_total FROM chat WHERE session_id=? AND cli_total IS NOT NULL',
                              (row['forked_from'],)).fetchone()
            live.proc_total = float(r[0]) if r else 0.0
            live.baseline = r is None
        elif '--resume' in argv:
            live.proc_total = float(row.get('cli_total') or 0)
            # a session started elsewhere and continued in place: its first total includes what it spent before
            live.baseline = bool(row.get('adopted')) and row.get('cli_total') is None
        else:
            live.proc_total = 0.0
        threading.Thread(target=self._read, args=(live, p, self._on_claude, cfg, st), daemon=True,
                         name=f'chat-{row["id"]}').start()

    def codex_argv(self, row, binary, imgs=()):
        """Images go as --image=<path> before -m: on `exec` -i takes several values and would swallow what follows.
        `exec resume` / `exec fork` have no -s, so the sandbox is set with -c sandbox_mode=… on every turn."""
        sandbox = 'read-only' if row.get('permission_mode') == 'plan' else 'workspace-write'
        img = [f'--image={p}' for p in imgs]
        sid = row.get('session_id')
        if sid:
            return [binary, 'exec', 'resume', '--json'] + img + ['-c', f'sandbox_mode="{sandbox}"',
                                                                 '-m', row['model'], sid, '-']
        if row.get('forked_from'):
            return [binary, 'exec', 'fork', row['forked_from'], '--json'] + img + [
                '-c', f'sandbox_mode="{sandbox}"', '-m', row['model'], '-']
        argv = [binary, 'exec', '--json', '-C', row['dir']] + img + ['-m', row['model'], '-s', sandbox]
        if D._git(['rev-parse', '--is-inside-work-tree'], row['dir'], timeout=5).returncode != 0:
            argv.append('--skip-git-repo-check')
        return argv + ['-']

    def _spawn_codex(self, live, row, cfg, st, binary, imgs):
        p = self._popen(self.codex_argv(row, binary, imgs), row, cfg, D._child_env())
        live.proc = p
        threading.Thread(target=self._read, args=(live, p, self._on_codex, cfg, st), daemon=True,
                         name=f'chat-{row["id"]}').start()

    # -------------------------------------------------------------- reading events
    def _read(self, live, p, handle, cfg, st):
        """Reader thread: the store and cfg are the caller's (never reloaded here); after shutdown() nothing is
        written, so a reset never brings a store back."""
        try:
            for raw in p.stdout:
                if self._stop.is_set():
                    continue                  # drain until EOF, write nothing
                j = U.loads(raw)
                if not isinstance(j, dict):
                    continue
                try:
                    handle(live, st, j)
                except Exception:
                    pass                      # one odd event must not end the chat
        except Exception:
            pass
        rc = p.wait()
        for f in (p.stdout, p.stdin):
            try:
                if f:
                    f.close()
            except Exception:
                pass
        if self._stop.is_set():
            return
        try:
            self._ended(live, st, p, rc, cfg)
        finally:
            st.close()

    def _ended(self, live, st, p, rc, cfg):
        with live.lock:
            current = live.proc is p
            if current:
                live.proc = None
            on_purpose = p in live.stopping
            live.stopping.discard(p)
            row = _row(st, live.cid)
            if row is None or not current:
                return                     # an older process (a finished codex turn, a replaced claude) ended late
            if live.running:
                live.running = False
                live.last_activity = time.time()
                if on_purpose or live.interrupting or (row['executor'] == 'codex' and rc == 0):
                    state = 'closed' if row['state'] == 'closed' else 'idle'
                    _update(st, live.cid, state=state, last_at=time.time())
                else:
                    reason = live.fail_msg
                    live.fail_msg = ''
                    msg = (tr('{v0} error: ', v0=row['executor']) + _short(reason, 300) if reason else
                           tr('{v0} exited unexpectedly (exit code {rc})', v0=row['executor'], rc=rc) + self._stderr_hint(row, cfg))
                    _update(st, live.cid, state='failed', error=msg, last_at=time.time())
                    H.note_failure(st, row['executor'], reason or msg)
                    if not reason:                 # a turn.failed reason was already said in the chat
                        live.emit('error', {'message': msg})
                live.emit('state', self._state(live, _row(st, live.cid)))
            elif row['executor'] == 'claude':
                live.emit('state', self._state(live, row), buffer=False)

    def _stderr_hint(self, row, cfg):
        p = os.path.join(U.data_dir(cfg), 'chats', row['id'], 'stderr.log')
        try:
            with open(p, 'rb') as fh:
                fh.seek(0, 2)
                fh.seek(max(0, fh.tell() - 2000))
                lines = [x for x in fh.read().decode('utf-8', 'replace').splitlines() if x.strip()]
        except OSError:
            return ''
        # CLI start-up noise (MCP servers that did not start, skill files it could not parse) is not the cause
        useful = [x for x in lines if not _NOISE.search(x)]
        pick = (useful or lines)[-1:]
        return punct('colon') + _short(pick[0], 200) if pick else ''

    def _turn_done(self, live, st, result):
        row = _row(st, live.cid)
        if row and not result.get('is_error'):
            H.note_ok(st, row['executor'])
        elif row:
            H.note_failure(st, row['executor'], str(result.get('result') or result.get('subtype') or ''))
        live.running = False
        live.last_activity = time.time()
        live.emit('result', result)
        row = _row(st, live.cid)
        _update(st, live.cid, state='idle' if row['state'] != 'closed' else 'closed', last_at=time.time())
        live.emit('state', self._state(live, _row(st, live.cid)))

    def _on_claude(self, live, st, j):
        t = j.get('type')
        with live.lock:
            if t == 'system' and j.get('subtype') == 'init':
                sid = j.get('session_id')
                row = _row(st, live.cid)
                if sid and row and row.get('session_id') != sid:
                    _update(st, live.cid, session_id=sid)
                return
            if j.get('parent_tool_use_id'):
                return                                   # subagent traffic: the tool call already shows
            if t == 'stream_event':
                ev = j.get('event') or {}
                if ev.get('type') == 'message_start':
                    live.partial = False
                    live.new_text = True
                elif ev.get('type') == 'content_block_delta':
                    d = ev.get('delta') or {}
                    if d.get('type') == 'text_delta' and d.get('text'):
                        live.partial = True
                        # the first text of a new assistant message starts its own bubble (two answers in one turn,
                        # e.g. a reply after a Stop hook, are not glued together)
                        live.emit('delta', {'text': d['text'], 'new': True} if live.new_text else {'text': d['text']})
                        live.new_text = False
                return
            if t == 'assistant':
                for b in D._content(j):
                    if b.get('type') == 'text' and b.get('text') and not live.partial:
                        live.emit('delta', {'text': b['text'], 'new': True})
                    elif b.get('type') == 'tool_use':
                        live.emit('tool', {'id': b.get('id'), 'name': b.get('name') or tr('Tool'),
                                           'input_summary': D._tool_input(b.get('name'), b.get('input'))})
                return
            if t == 'user':
                for b in D._content(j):
                    if b.get('type') == 'tool_result':
                        text = _content_text(b.get('content'))
                        ims = CI.images_of(b.get('content'))
                        live.emit('tool_result', {'tool_use_id': b.get('tool_use_id'),
                                                  'is_error': bool(b.get('is_error')),
                                                  'summary': _short(text), **({'images': ims} if ims else {})})
                        if b.get('is_error') and HOOK_DENY.search(text or '') and not live.hook_deny_said:
                            live.hook_deny_said = True
                            row = _row(st, live.cid)
                            if row and row.get('permission_mode') == 'approve':
                                live.emit('error', {'message': tr(HOOK_DENY_HINT)})
                return
            if t == 'result':
                total = j.get('total_cost_usd')
                turn_cost = 0.0
                if isinstance(total, (int, float)) and total > 0:
                    # total_cost_usd is the session's running total (streaming input), including the totals the
                    # CLI restored on --resume / --fork-session; a smaller number means it started the count again.
                    # A zero total (a crashed turn) is skipped. After a fork of a session we did not start, the
                    # first total is only a baseline: this turn's own cost is unknown (cost_usd null).
                    if live.baseline:
                        turn_cost = None
                        live.baseline = False
                    else:
                        turn_cost = total - live.proc_total if total >= live.proc_total else float(total)
                    live.proc_total = float(total)
                row = _row(st, live.cid)
                cost = float(row.get('cost_usd') or 0) + max(0.0, turn_cost or 0.0)
                _update(st, live.cid, cost_usd=cost, cli_total=live.proc_total or row.get('cli_total'))
                dur = j.get('duration_ms')
                res = {'cost_usd': None if turn_cost is None else round(max(0.0, turn_cost), 6),
                       'total_cost_usd': round(cost, 6),
                       'duration': round(float(dur) / 1000.0, 3) if isinstance(dur, (int, float)) else
                       round(time.time() - live.turn_at, 3),
                       'is_error': bool(j.get('is_error')), 'subtype': j.get('subtype') or '',
                       'interrupted': live.interrupting}
                if j.get('is_error') and not live.interrupting:
                    sub = j.get('subtype') or ''
                    msg = tr('The budget ran out; this turn was stopped') if 'budget' in sub else tr('This turn failed ({v0})', v0=sub or "error")
                    if isinstance(j.get('result'), str) and j['result'].strip():
                        msg += punct('colon') + _short(j['result'], 200)
                    live.emit('error', {'message': msg})
                self._turn_done(live, st, res)

    def _on_codex(self, live, st, j):
        t = j.get('type')
        with live.lock:
            if t == 'thread.started':
                tid = j.get('thread_id')
                row = _row(st, live.cid)
                if tid and row and row.get('session_id') != tid:
                    _update(st, live.cid, session_id=tid)
            elif t in ('item.started', 'item.completed'):
                it = j.get('item') or {}
                ty, iid = it.get('type'), it.get('id')
                tool = None
                if ty == 'command_execution':
                    tool = (tr('Command'), _short(it.get('command'), 160))
                elif ty == 'mcp_tool_call':
                    name = f"{it.get('server') or ''} {it.get('tool') or ''}".strip() or 'MCP'
                    tool = (name, _short(it.get('arguments'), 160))
                elif ty == 'web_search':
                    tool = (tr('Search'), _short(it.get('query'), 160))
                elif ty == 'file_change':
                    paths = [c.get('path') for c in it.get('changes') or [] if isinstance(c, dict) and c.get('path')]
                    tool = (tr('Edit files'), _short(', '.join(paths), 160))
                if tool and iid not in live.seen_items:
                    live.seen_items.add(iid)
                    live.emit('tool', {'id': iid, 'name': tool[0], 'input_summary': tool[1]})
                if t != 'item.completed':
                    return
                if ty in ('agent_message', 'assistant_message') and it.get('text'):
                    live.emit('delta', {'text': it['text']})
                elif ty == 'command_execution':
                    code = it.get('exit_code')
                    out = _short(it.get('aggregated_output'))
                    if code not in (None, 0):
                        out = _short(tr('exit code {code} · {out}', code=code, out=out))
                    live.emit('tool_result', {'tool_use_id': iid, 'is_error': code not in (None, 0), 'summary': out})
                elif ty == 'mcp_tool_call':
                    live.emit('tool_result', {'tool_use_id': iid, 'is_error': bool(it.get('error')),
                                              'summary': _short(_content_text(it.get('result') or it.get('error')))})
                elif ty == 'error' and it.get('severity') != 'warning':
                    live.emit('error', {'message': _short(it.get('message'))})
            elif t == 'turn.completed':
                self._turn_done(live, st, {'cost_usd': None, 'total_cost_usd': None, 'usage': j.get('usage') or {},
                                           'duration': round(time.time() - live.turn_at, 3), 'is_error': False,
                                           'subtype': 'success', 'interrupted': False})
            elif t in ('turn.failed', 'error'):
                e = j.get('error')
                msg = e.get('message') if isinstance(e, dict) else (e or j.get('message'))
                repeat = bool(msg) and str(msg) == live.fail_msg    # codex sends `error` then `turn.failed`
                if msg:
                    live.fail_msg = str(msg)
                if not live.interrupting and not repeat:
                    live.emit('error', {'message': _short(tr('Error: ') + str(msg or ''))})

    # -------------------------------------------------------------- interrupt / close / idle
    def interrupt(self, cid, grace_s=None, cfg=None):
        cfg = cfg or load_cfg()
        st = store(cfg)
        row = self._need(st, cid)
        live = self._live(cid)
        grace = float(grace_s if grace_s is not None else chat_cfg(cfg)['interrupt_grace_s'])
        with live.lock:
            p = live.proc
            if not live.running or not _alive(p):
                return self._json(row)
            live.interrupting = True
            turn = live.turn
        sent = False
        if row['executor'] == 'claude' and live.write_lock.acquire(timeout=0.5):   # busy with a big write -> signal
            req = {'type': 'control_request', 'request_id': 'int_' + uuid.uuid4().hex[:12],
                   'request': {'subtype': 'interrupt'}}
            try:
                p.stdin.write((json.dumps(req) + '\n').encode())
                p.stdin.flush()
                sent = True
            except (BrokenPipeError, OSError, ValueError):
                pass
            finally:
                live.write_lock.release()
        if not sent:
            self._signal(live, p, turn, grace)
        else:
            t = threading.Timer(grace, self._signal, args=(live, p, turn, grace))
            t.daemon = True
            t.start()
        return self._json(_row(st, cid))

    def _signal(self, live, p, turn, grace):
        """SIGINT the process group when the turn is still running, then SIGTERM / SIGKILL after grace."""
        with live.lock:
            if not (live.running and live.turn == turn and live.proc is p and _alive(p)):
                return
            live.stopping.add(p)
        try:
            os.killpg(p.pid, signal.SIGINT)
        except (ProcessLookupError, PermissionError, OSError):
            return
        try:
            p.wait(timeout=grace)
        except subprocess.TimeoutExpired:
            _stop_proc(p, grace=0.1, close_stdin=False)

    def close(self, cid, cfg=None):
        st = store(cfg)
        self._need(st, cid)
        live = self._live(cid)
        with live.lock:
            p = live.proc
            if p is not None:
                live.stopping.add(p)
            _update(st, cid, state='closed', last_at=time.time())
        if p is not None:
            _stop_proc(p)
        with live.lock:
            if live.proc is p:
                live.proc = None
            row = _row(st, cid)
            live.emit('state', self._state(live, row, 'closed'), buffer=False)
        return self._json(row)

    def _watch_loop(self):
        """Closes processes idle for chat.idle_close_s and forgets chats with no process, no subscriber and no
        turn for as long (their buffered turn goes with them)."""
        while not self._stop.is_set():
            try:
                idle = chat_cfg(self.cfg if self.cfg is not None else load_cfg())['idle_close_s']
            except Exception:
                idle = DEFAULTS['idle_close_s']
            self._stop.wait(max(0.05, min(5.0, idle / 3)))
            now = time.time()
            for cid, live in list(self.lives.items()):
                p = None
                with live.lock:
                    quiet = now - live.last_activity > idle
                    if live.proc is not None and not live.running and quiet and _alive(live.proc):
                        p = live.proc
                        live.stopping.add(p)
                    elif live.proc is None and not live.running and not live.subs and quiet:
                        with self._lock:
                            if self.lives.get(cid) is live:
                                del self.lives[cid]
                if p is not None:
                    threading.Thread(target=_stop_proc, args=(p,), daemon=True).start()

    def shutdown(self):
        self._stop.set()
        for live in list(self.lives.values()):
            with live.lock:
                p = live.proc
                if p is not None:
                    live.stopping.add(p)
                subs = list(live.subs)
            if p is not None:
                _stop_proc(p, grace=1)
            for q in subs:
                try:
                    q.put_nowait(END)
                except queue.Full:
                    pass


_mgr = None
_mgr_lock = threading.Lock()


def any_running() -> bool:
    """A chat turn in flight in this process (a restart would cut it off)."""
    m = _mgr
    return bool(m) and any(lv.running for lv in list(m.lives.values()))


def manager() -> ChatManager:
    global _mgr
    with _mgr_lock:
        if _mgr is None:
            _mgr = ChatManager()
        return _mgr


def reset():
    """Stops every chat process and forgets the manager and stores (tests; a hub restart does the same)."""
    global _mgr
    with _mgr_lock:
        m, _mgr = _mgr, None
    if m is not None:
        m.shutdown()
    with _slock:
        for st in _stores.values():
            st.close()
        _stores.clear()
        _ready.clear()
