"""Live conversation of a workspace that is not a hub chat (docs/api-v3.md § K, "Live conversations").

A run Agent Hub dispatched (source `hub-run`) writes its agent's stream to <data>/runs/<id>/stream.jsonl; a session
started elsewhere (Claude Desktop, Claude Code CLI, Codex, Antigravity) writes its own transcript file. Both are tailed here and
turned into the chat pane's events (agent_hub.chat):

  user {text}                     a message the user sent (a run's later turns, a transcript's user lines)
  note {text}                     a hub line (dispatched, setup, a new session) shown as a muted line
  delta {text, new: true}         one assistant message (these files hold whole messages, not partial text)
  tool {id, name, input_summary}  tool_result {tool_use_id, is_error, summary}
  result {cost_usd, total_cost_usd, duration, is_error, subtype, interrupted}   error {message}

Event ids are positions in the file (end offset of the line * 100 + the event's index in the line), so a reconnect
with Last-Event-ID resumes where it stopped. Nothing is copied or stored: the files are read where they are.
"""
from __future__ import annotations

import json
import os
import re

from . import chat as C
from . import chat_images as CI
from . import dispatch as D
from .i18n import tr

MAX_REPLAY = 8 << 20          # a longer file is replayed from its last 8 MB (whole lines)
PER_LINE = 100


def _short(s, n=C.TOOL_CHARS):
    return C._short(s, n)


def _tool(b):
    return ('tool', {'id': b.get('id'), 'name': b.get('name') or tr('Tool'),
                     'input_summary': D._tool_input(b.get('name'), b.get('input'))})


def _tool_result(b):
    ims = CI.images_of(b.get('content'))
    return ('tool_result', {'tool_use_id': b.get('tool_use_id'), 'is_error': bool(b.get('is_error')),
                            'summary': _short(C._content_text(b.get('content'))), **({'images': ims} if ims else {})})


class Converter:
    """Turns lines of one file into events. kind: 'run' (claude -p / codex exec --json stream with hub lines),
    'claude' (a Claude Code transcript), 'codex' (a Codex rollout) or 'antigravity' (an Antigravity
    transcript_full.jsonl: one step per line)."""

    def __init__(self, kind):
        self.kind = kind
        self.seen = set()          # codex item ids already shown as tools
        self.turn_at = None        # when the run's current turn started (its hub marker)
        self.open_tools = []       # antigravity: tool call ids waiting for their result step, in order

    def feed(self, j):
        if self.kind == 'claude':
            return self._claude_transcript(j)
        if self.kind == 'codex':
            return self._codex_rollout(j)
        if self.kind == 'antigravity':
            return self._antigravity(j)
        return self._run(j)

    # ------------------------------------------------------------ a dispatched run's stream
    def _run(self, j):
        t = j.get('type')
        if t == 'hub':
            text = str(j.get('text') or '')
            if j.get('subtype') == 'turn':
                self.turn_at = j.get('ts') or self.turn_at
                turn = int(j.get('turn') or 1)
                if turn > 1:
                    msg = j.get('message')
                    if not isinstance(msg, str):
                        msg = text.split(tr('You said: '), 1)[1] if tr('You said: ') in text else text
                    fresh = j.get('fresh') or text.startswith(tr('New session'))
                    out = [('note', {'text': tr('New session · turn {turn}', turn=turn)})] if fresh else []
                    return out + [('user', {'text': msg})]
            return [('note', {'text': _short(text, 400)})] if text else []
        if j.get('parent_tool_use_id'):
            return []                                    # subagent traffic: its tool call already shows
        if t == 'assistant':
            out = []
            for b in D._content(j):
                if b.get('type') == 'text' and (b.get('text') or '').strip():
                    out.append(('delta', {'text': b['text'], 'new': True}))
                elif b.get('type') == 'tool_use':
                    out.append(_tool(b))
            return out
        if t == 'user':
            return [_tool_result(b) for b in D._content(j) if b.get('type') == 'tool_result']
        if t == 'result':
            cost = j.get('total_cost_usd')
            dur = j.get('duration_ms')
            out = []
            if j.get('is_error'):
                sub = str(j.get('subtype') or '')
                out.append(('error', {'message': tr('Budget used up; this turn was stopped') if 'budget' in sub
                                      else tr('This turn failed ({v0})', v0=sub or "error")}))
            out.append(('result', {'cost_usd': cost if isinstance(cost, (int, float)) else None,
                                   'total_cost_usd': None,
                                   'duration': round(float(dur) / 1000.0, 3) if isinstance(dur, (int, float)) else None,
                                   'is_error': bool(j.get('is_error')), 'subtype': j.get('subtype') or '',
                                   'interrupted': False}))
            return out
        return self._codex_exec(j)

    def _codex_exec(self, j):
        """`codex exec --json` events (the same reading as a hub chat's codex turns)."""
        t = j.get('type')
        out = []
        if t in ('item.started', 'item.completed'):
            it = j.get('item') or {}
            ty, iid = it.get('type'), it.get('id')
            tool = None
            if ty == 'command_execution':
                tool = (tr('Command'), _short(it.get('command'), 160))
            elif ty == 'mcp_tool_call':
                tool = (f"{it.get('server') or ''} {it.get('tool') or ''}".strip() or 'MCP',
                        _short(it.get('arguments'), 160))
            elif ty == 'web_search':
                tool = (tr('Search'), _short(it.get('query'), 160))
            elif ty == 'file_change':
                paths = [c.get('path') for c in it.get('changes') or [] if isinstance(c, dict) and c.get('path')]
                tool = (tr('Edit files'), _short(', '.join(paths), 160))
            if tool and iid not in self.seen:
                self.seen.add(iid)
                out.append(('tool', {'id': iid, 'name': tool[0], 'input_summary': tool[1]}))
            if t != 'item.completed':
                return out
            if ty in ('agent_message', 'assistant_message') and it.get('text'):
                out.append(('delta', {'text': it['text'], 'new': True}))
            elif ty == 'command_execution':
                code = it.get('exit_code')
                summary = _short(it.get('aggregated_output'))
                if code not in (None, 0):
                    summary = _short(tr('exit code {code} · {summary}', code=code, summary=summary))
                out.append(('tool_result', {'tool_use_id': iid, 'is_error': code not in (None, 0), 'summary': summary}))
            elif ty == 'mcp_tool_call':
                out.append(('tool_result', {'tool_use_id': iid, 'is_error': bool(it.get('error')),
                                            'summary': _short(C._content_text(it.get('result') or it.get('error')))}))
            elif ty == 'error' and it.get('severity') != 'warning':
                out.append(('error', {'message': _short(it.get('message'))}))
        elif t == 'turn.completed':
            out.append(('result', {'cost_usd': None, 'total_cost_usd': None, 'duration': None, 'is_error': False,
                                   'subtype': 'success', 'interrupted': False}))
        elif t == 'turn.failed':
            e = j.get('error')
            msg = e.get('message') if isinstance(e, dict) else (e or '')
            out.append(('error', {'message': _short(tr('Error: ') + str(msg))}))
        return out

    # ------------------------------------------------------------ transcripts of sessions started elsewhere
    def _claude_transcript(self, j):
        t = j.get('type')
        a = j.get('attachment') if t == 'attachment' and isinstance(j.get('attachment'), dict) else {}
        # a message the user sent while the agent worked
        queued = a.get('type') == 'queued_command' and a.get('commandMode') in ('prompt', None) and not a.get('isMeta')
        if queued:
            t = 'user'
        if t not in ('user', 'assistant') or j.get('isMeta') or j.get('isSidechain') or j.get('isCompactSummary'):
            return []
        m = j.get('message') if isinstance(j.get('message'), dict) else {}
        c = a.get('prompt') if queued else m.get('content')
        out = []
        if t == 'user':
            if isinstance(c, str):
                return [('user', {'text': c})] if c.strip() and not c.lstrip().startswith(C.SKIP_USER) else []
            texts, imgs = [], []
            for b in c if isinstance(c, list) else []:
                if not isinstance(b, dict):
                    continue
                if b.get('type') == 'text' and (b.get('text') or '').strip():
                    if not b['text'].lstrip().startswith(C.SKIP_USER):
                        texts.append(b['text'])
                elif b.get('type') == 'image':
                    u = CI.block_image(b)
                    if u:
                        imgs.append(u)
                    else:
                        texts.append(tr('[image]'))
                elif b.get('type') == 'tool_result':
                    out.append(_tool_result(b))
            if texts or imgs:
                out.append(('user', {'text': ' '.join(texts), **({'images': imgs[:CI.MAX_PER_MESSAGE]} if imgs else {})}))
            return out
        for b in c if isinstance(c, list) else []:
            if not isinstance(b, dict):
                continue
            if b.get('type') == 'text' and (b.get('text') or '').strip():
                out.append(('delta', {'text': b['text'], 'new': True}))
            elif b.get('type') == 'tool_use':
                out.append(_tool(b))
        return out

    def _codex_rollout(self, j):
        if j.get('type') != 'response_item' or not isinstance(j.get('payload'), dict):
            return []
        p = j['payload']
        ty = p.get('type')
        if ty == 'message' and p.get('role') in ('user', 'assistant'):
            text = '\n'.join(str(b.get('text') or '') for b in p.get('content') or []
                             if isinstance(b, dict) and b.get('type') in ('input_text', 'output_text', 'text')).strip()
            imgs = CI.images_of(p.get('content'))
            if (not text and not imgs) or (p['role'] == 'user' and text.startswith(C.SKIP_USER)):
                return []
            if p['role'] == 'user':
                return [('user', {'text': text, **({'images': imgs} if imgs else {})})]
            return [('delta', {'text': text, 'new': True})]
        if ty in ('function_call', 'custom_tool_call'):
            name = p.get('name') or tr('Tool')
            return [('tool', {'id': p.get('call_id'), 'name': name,
                              'input_summary': C._codex_args(name, p.get('arguments', p.get('input')))})]
        if ty == 'local_shell_call':
            act = p.get('action') if isinstance(p.get('action'), dict) else {}
            return [('tool', {'id': p.get('call_id'), 'name': 'shell', 'input_summary': C._codex_args('shell', act)})]
        if ty in ('function_call_output', 'custom_tool_call_output'):
            return [('tool_result', {'tool_use_id': p.get('call_id'), 'is_error': False,
                                     'summary': _short(C._content_text(p.get('output')))})]
        return []


AG_REQUEST = re.compile(r'<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>', re.S)
AG_STAMP = re.compile(r'^(Created At|Completed At):[^\n]*\n?', re.M)
AG_ARG_KEYS = ('CommandLine', 'Path', 'AbsolutePath', 'TargetFile', 'Query', 'Url', 'SearchPath', 'Pattern')


def _ag_args(name, args):
    """A one-line summary of an Antigravity tool call's args (CommandLine, Path, Query… first)."""
    if not isinstance(args, dict):
        return _short(args, 160)
    for k in AG_ARG_KEYS:
        v = args.get(k)
        if isinstance(v, str) and v.strip():
            return _short(v, 160)
    return D._tool_input(name, args)


def _ag_step(self, j):
    """One Antigravity transcript step -> events. USER_INPUT: the text inside <USER_REQUEST> (metadata the app adds
    around it is left out). PLANNER_RESPONSE: its text and tool calls (thinking is never shown). GENERIC: the
    result of the oldest open tool call. SYSTEM_MESSAGE: skipped."""
    ty, src = j.get('type'), j.get('source')
    if ty == 'USER_INPUT' and src in ('USER_EXPLICIT', None):
        c = str(j.get('content') or '')
        m = AG_REQUEST.search(c)
        text = (m.group(1) if m else c).strip()
        return [('user', {'text': text})] if text else []
    if ty == 'PLANNER_RESPONSE':
        out = []
        text = str(j.get('content') or '').strip()
        if text:
            out.append(('delta', {'text': text, 'new': True}))
        for k, tc in enumerate(j.get('tool_calls') or []):
            if not isinstance(tc, dict):
                continue
            tid = str(tc.get('id') or f"ag-{j.get('step_index')}-{k}")
            self.open_tools.append(tid)
            name = str(tc.get('name') or tr('Tool'))
            out.append(('tool', {'id': tid, 'name': name, 'input_summary': _ag_args(name, tc.get('args'))}))
        return out
    if ty == 'GENERIC' and self.open_tools:
        tid = self.open_tools.pop(0)
        st = str(j.get('status') or '')
        body = AG_STAMP.sub('', str(j.get('content') or '')).strip() or str(j.get('error') or '')
        return [('tool_result', {'tool_use_id': tid, 'is_error': st in ('ERROR', 'INVALID', 'CANCELED'),
                                 'summary': _short(body)})]
    return []


Converter._antigravity = _ag_step


class Tail:
    """Reads a file incrementally from a byte offset and returns new events (whole lines only)."""

    def __init__(self, path, kind, last_id=None):
        self.path = path
        self.conv = Converter(kind)
        self.pos = 0
        self.skip_to = None
        if last_id is not None:
            self.pos = max(0, int(last_id) // PER_LINE)
        else:
            try:
                size = os.path.getsize(path)
            except OSError:
                size = 0
            if size > MAX_REPLAY:
                self.skip_to = size - MAX_REPLAY

    def read(self):
        """[{id, event, data}] of the whole lines written since the last read."""
        try:
            with open(self.path, 'rb') as fh:
                if self.skip_to is not None:                  # start at the first whole line of the last 8 MB
                    fh.seek(self.skip_to)
                    fh.readline()
                    self.pos = fh.tell()
                    self.skip_to = None
                fh.seek(self.pos)
                data = fh.read()
        except (OSError, TypeError):
            return []
        end = data.rfind(b'\n')
        if end < 0:
            return []
        out = []
        at = self.pos
        for line in data[:end + 1].splitlines(keepends=True):
            at += len(line)
            if not line.strip():
                continue
            try:
                j = json.loads(line)
            except ValueError:
                continue
            if not isinstance(j, dict):
                continue
            try:
                evs = self.conv.feed(j)
            except Exception:
                evs = []                         # one odd line must not end the view
            for k, (name, d) in enumerate(evs[:PER_LINE]):
                out.append({'id': at * PER_LINE + k, 'event': name, 'data': d})
        self.pos += end + 1
        return out


# ---------------------------------------------------------------- which workspace, which file

class NotFound(Exception):
    pass


RUN_PREFIX = 'w_hub-run_'


def run_id_of(wid):
    return wid[len(RUN_PREFIX):] if wid.startswith(RUN_PREFIX) else ''


def find_workspace(board, wid):
    for i in board.get('issues') or []:
        for w in i.get('workspaces') or []:
            if w.get('id') == wid:
                return w, i
    return None, None


def source_of(cfg, w, run=None):
    """(path, kind) of the file that holds this workspace's conversation; path None when it is not there yet."""
    src = w.get('source')
    if src == 'hub-run':
        rd = (run or {}).get('run_dir') or ''
        return (os.path.join(rd, 'stream.jsonl') if rd else None), 'run'
    if src == 'claude-cli':
        return C.claude_file(w.get('native_id'), cfg, w.get('cwd')), 'claude'
    if src == 'desktop':
        try:
            sid = C.manager()._desktop_cli_id(cfg, w.get('native_id') or '')
        except C.ChatError:
            return None, 'claude'
        return C.claude_file(sid, cfg, w.get('cwd')), 'claude'
    if src == 'codex':
        return C.codex_file(w.get('native_id'), cfg), 'codex'
    if src == 'antigravity':
        from .discover import antigravity as AG
        return (AG.transcript_path(AG.root(cfg), w.get('native_id') or '') or None), 'antigravity'
    raise NotFound(tr('This workspace has no conversation to follow'))


def send_mode(w):
    """How the composer continues this conversation: `run` (the same run: queued while it works, then --resume of
    the same session), `resume` (a hub chat that resumes this very session in place: CLI / Codex sessions that are
    not running), `fork` (a copy; the original is never written: Desktop, or a session still running elsewhere) or
    `none` (Antigravity: followed read-only, continued in its own app)."""
    src = w.get('source')
    if src == 'hub-run':
        return 'run'
    if src == 'antigravity':
        return 'none'           # read-only here: the conversation goes on in the Antigravity app
    if src in ('claude-cli', 'codex') and not w.get('live'):
        return 'resume'
    return 'fork'


def run_state(run):
    """The pane's state for a run: running while it is queued, starting or working; idle once it stopped."""
    return 'running' if (run or {}).get('state') in ('queued', 'starting', 'running') else 'idle'


def run_status(run):
    """What the status line reads: state, turn start, cost, budget, what it waits for, queued messages."""
    return {'id': run['id'], 'state': run.get('state'), 'started_at': run.get('started_at'),
            'cost_usd': round(float(run.get('cost_usd') or 0), 4), 'budget_usd': run.get('budget_usd'),
            'needs': run.get('needs') or '', 'turn': run.get('turn') or 1, 'pending': len(D.pending_of(run)),
            'permission_mode': run.get('permission_mode'), 'error': run.get('error') or ''}


def describe(cfg, w, issue, run=None):
    """GET /api/v2/workspaces/<wid>/conversation: what the Chat tab needs to follow this workspace live."""
    path, kind = source_of(cfg, w, run)
    out = {'wid': w['id'], 'source': w.get('source'), 'kind': kind, 'available': bool(path and os.path.isfile(path)),
           'send': send_mode(w), 'live': bool(w.get('live')), 'title': w.get('title') or '',
           'issue_id': (issue or {}).get('id') or '', 'session_id': w.get('native_id') or '',
           'executor': kind if kind in ('codex', 'antigravity') else 'claude', 'model': w.get('model') or '',
           'state': 'running' if w.get('state') == 'running' else 'idle', 'run': None}
    if run:
        out.update(state=run_state(run), run=run_status(run), session_id=run.get('session_id') or '',
                   executor=run.get('executor') or ('codex' if run.get('runner') == 'codex-exec' else 'claude'))
    return out
