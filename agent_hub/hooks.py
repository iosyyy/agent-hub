"""`hub hook <agent> <event>`: the Claude Code / Codex hook entry point (docs/api-v3.md § M).

Reads the hook JSON on stdin and records a heartbeat for the session (agent_hub.collab.record_beat) through
POST /api/v2/hooks on the running hub; when no hub answers, the beat goes to <data>/hook-spool.jsonl, which the
hub ingests at its next board build. It never blocks the agent: a hard 2 s budget (then it exits 0 whatever it was
doing), always exit 0, nothing on stdout except, for SessionStart / UserPromptSubmit, the protocol's
{"hookSpecificOutput": {"hookEventName", "additionalContext"}} when the hub has something to tell the agent (which
task it is, and that it should file itself under a requirement). Errors go to <data>/hooks.log.

Of a prompt only a hash and the first 200 characters are kept. Event -> state:
  claude  SessionStart idle · UserPromptSubmit running · PostToolUse running · Stop idle · SubagentStop (none) ·
          Notification permission_prompt / elicitation_dialog -> waiting (needs = the message), others (none) ·
          SessionEnd done
  codex   SessionStart idle · UserPromptSubmit running · PermissionRequest waiting (Waiting for your approval: <tool>) ·
          PostToolUse running · Stop idle · Interrupt idle · SessionEnd done
Payload fields verified 2026-12-20: Claude Code 2.1.336 (the hook inputs built in its binary) and Codex CLI 0.179.0
(the *.command.input JSON schemas built in its binary). Only Claude's Stop gets the end-of-turn ask (`block`): Codex
0.179.0's stop.command.output also accepts {"decision": "block", "reason"}, but Codex is kept on the note for now
(docs/design-h1.md § Open).

Antigravity (`hub hook antigravity <event>`, a plugin hooks.json under ~/.gemini/config/plugins/agent-hub, written by
`hub agents install --antigravity`) sends camelCase payloads: conversationId, transcriptPath (its sibling
transcript_full.jsonl is the full transcript), cwd or workspacePaths[], hookEventName, lastUserInput and invocationNum
(PreInvocation), continuationActive and terminationReason (Stop), toolCall {name, args, id} (tool events). Kept: the
conversation id, the full transcript path, cwd (else the first workspace path), the first turn's prompt (hash + 200
characters; the session's first one is kept as a title for a conversation the app has not named), the tool name, and
whether this Stop may get one more step (only terminationReason NO_TOOL_CALL or none, and not a continuation). No
model in the payload: discovery reads it from the transcript. Events, as seen in the app's own plugin hooks (2026-12):
  antigravity  SessionStart idle · PreInvocation running (the first of a turn, invocationNum 0, counts as
               UserPromptSubmit and may get the note) · PostToolUse running · Stop idle
Its replies: a note is {"injectSteps": [{"systemMessage": {"systemMessage": text}}], "terminationBehavior": ""};
Stop answers {"decision": "allow"} or {"decision": "continue", "reason"} (one more step); anything else {}.
Gemini CLI (`hub hook gemini <event>`, ~/.gemini/settings.json; the hooks reference shipped with gemini-cli):
  gemini       SessionStart idle · BeforeAgent running (= UserPromptSubmit) · AfterTool running · AfterAgent idle
               (= Stop; {"decision": "deny", "reason"} sends the reason as a new prompt) · Notification ToolPermission
               waiting · SessionEnd done
Both always print a JSON object, as their hook runners expect.
"""
from __future__ import annotations

import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request

from . import collab as CL
from .i18n import tr

BUDGET_S = 2.0
MAX_IN = 1 << 20
SPOOL = 'hook-spool.jsonl'
SPOOL_MAX = 1 << 20
LOG = 'hooks.log'
LOG_MAX = 256 << 10
CONTEXT_EVENTS = ('SessionStart', 'UserPromptSubmit')
EVENTS = {
    'claude': ('SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'SubagentStop', 'Notification', 'SessionEnd'),
    'codex': ('SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop', 'Interrupt', 'SessionEnd'),
    'antigravity': ('SessionStart', 'PreInvocation', 'PostToolUse', 'Stop'),
    'gemini': ('SessionStart', 'BeforeAgent', 'AfterTool', 'AfterAgent', 'Notification', 'SessionEnd'),
}
# native event -> the hub's event name (the rest of the hub speaks Claude Code's names)
GEMINI_EVENT = {'BeforeAgent': 'UserPromptSubmit', 'AfterTool': 'PostToolUse', 'AfterAgent': 'Stop'}
STATE = {'SessionStart': 'idle', 'UserPromptSubmit': 'running', 'PostToolUse': 'running', 'Stop': 'idle',
         'Interrupt': 'idle', 'SessionEnd': 'done', 'PermissionRequest': 'waiting', 'PreInvocation': 'running'}
WAIT_NOTIFICATIONS = ('permission_prompt', 'elicitation_dialog', 'ToolPermission')


def _full_transcript(path):
    """Antigravity's transcriptPath names transcript.jsonl (fields cut short); transcript_full.jsonl beside it is whole."""
    path = str(path or '')
    if path:
        full = os.path.join(os.path.dirname(path), 'transcript_full.jsonl')
        if os.path.isfile(full):
            return full
    return path


def normalize(agent, event, p):
    """(hub event, payload in Claude Code's field names, native event) for an Antigravity / Gemini CLI payload; other
    agents pass through."""
    if not isinstance(p, dict):
        return event, p, event
    if agent == 'antigravity':
        native = str(p.get('hookEventName') or event or '')
        ws = p.get('workspacePaths') if isinstance(p.get('workspacePaths'), list) else []
        q = {'session_id': p.get('conversationId') or p.get('session_id') or '',
             'cwd': p.get('cwd') or (ws[0] if ws and isinstance(ws[0], str) else ''),
             'transcript_path': _full_transcript(p.get('transcriptPath') or p.get('transcript_path')),
             'model': p.get('model') if isinstance(p.get('model'), str) else ''}
        ev = native
        tc = p.get('toolCall') if isinstance(p.get('toolCall'), dict) else {}
        if isinstance(tc.get('name'), str) and tc['name']:
            q['tool_name'] = tc['name']
        if native == 'PreInvocation':
            first = p.get('invocationNum') in (None, 0, '0')
            ev = 'UserPromptSubmit' if first else 'PreInvocation'
            if first and isinstance(p.get('lastUserInput'), str):
                q['prompt'] = p['lastUserInput']
        elif native == 'Stop':
            # one more step only when the turn ended on its own (no tool call left), as the app's own Stop hooks
            # check: a cancelled or failed turn (terminationReason set to something else) is left alone
            reason = str(p.get('terminationReason') or '')
            q['stop_hook_active'] = bool(p.get('continuationActive')) or (reason not in ('', 'NO_TOOL_CALL'))
        q['hook_event_name'] = ev
        return ev, q, native
    if agent == 'gemini':
        native = str(p.get('hook_event_name') or event or '')
        ev = GEMINI_EVENT.get(native, native)
        return ev, {**p, 'hook_event_name': ev}, native
    return event, p, event


def beat_of(agent, event, p, now=None):
    """Hook payload -> heartbeat dict, or None when it names no session."""
    if not isinstance(p, dict):
        return None
    sid = str(p.get('session_id') or '').strip()
    if not sid:
        return None
    event = str(p.get('hook_event_name') or event or '')
    state, needs = STATE.get(event), ''
    if event == 'Notification':
        nt = str(p.get('notification_type') or '')
        if nt in WAIT_NOTIFICATIONS:
            state, needs = 'waiting', str(p.get('message') or p.get('title') or tr('Needs you'))[:200]
    elif event == 'PermissionRequest':
        needs = tr('Waiting for your approval: {v0}', v0=str(p.get('tool_name') or tr('tool'))[:60])
    b = {'session': sid, 'agent': agent if agent in CL.AGENTS else 'claude', 'event': event, 'state': state,
         'needs': needs, 'cwd': str(p.get('cwd') or ''), 'transcript': str(p.get('transcript_path') or ''),
         'model': str(p.get('model') or '') if isinstance(p.get('model'), str) else '', 'ts': now or time.time()}
    if event == 'Stop':
        b['stop_active'] = bool(p.get('stop_hook_active'))
    if event == 'PostToolUse' and isinstance(p.get('tool_name'), str) and p['tool_name']:
        b['tool'] = p['tool_name'][:60]
    if event == 'UserPromptSubmit' and isinstance(p.get('prompt'), str):
        b['prompt_hash'] = CL.prompt_hash(p['prompt'])
        b['prompt_excerpt'] = p['prompt'][:200]
    return b


# ---------------------------------------------------------------- spool and log

def _data_dir():
    from . import config
    return config.data_dir()


def log(msg, data_dir=None):
    try:
        d = data_dir or _data_dir()
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, LOG)
        if os.path.exists(path) and os.path.getsize(path) > LOG_MAX:
            os.replace(path, path + '.1')
        with open(path, 'a', encoding='utf-8') as f:
            f.write(time.strftime('%Y-%m-%dT%H:%M:%S ') + msg.replace('\n', ' ')[:500] + '\n')
    except Exception:
        pass


def spool(b, data_dir=None):
    d = data_dir or _data_dir()
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, SPOOL)
    if os.path.exists(path) and os.path.getsize(path) > SPOOL_MAX:
        log('spool full, beat dropped', d)
        return False
    line = json.dumps(b, ensure_ascii=False) + '\n'
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(fd, line.encode('utf-8'))
    finally:
        os.close(fd)
    return True


def ingest_spool(st, data_dir):
    """Record every spooled beat (oldest first; record_beat keeps the newest per session). Returns the count."""
    path = os.path.join(data_dir, SPOOL)
    try:
        if not os.path.getsize(path):
            return 0
    except OSError:
        return 0
    work = f'{path}.ingest-{os.getpid()}-{threading.get_ident()}'
    try:
        os.replace(path, work)
    except OSError:
        return 0
    n = 0
    try:
        with open(work, encoding='utf-8', errors='replace') as f:
            for line in f:
                try:
                    b = json.loads(line)
                    CL.record_beat(st, b)
                    n += 1
                except Exception:
                    continue
    finally:
        try:
            os.remove(work)
        except OSError:
            pass
    return n


# ---------------------------------------------------------------- send

def post(b, port, timeout):
    data = json.dumps(b, ensure_ascii=False).encode('utf-8')
    req = urllib.request.Request(f'http://127.0.0.1:{port}/api/v2/hooks', data=data, method='POST',
                                 headers={'Host': f'127.0.0.1:{port}', 'Content-Type': 'application/json',
                                          'X-Agent-Hub': '1', 'X-Agent-Hub-Caller': 'hook'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8') or '{}')


def output(event, context):
    """The stdout a hook may print: additionalContext for SessionStart / UserPromptSubmit (Claude Code and Codex use
    the same shape), else nothing."""
    if not context or event not in CONTEXT_EVENTS:
        return ''
    return json.dumps({'hookSpecificOutput': {'hookEventName': event, 'additionalContext': context}},
                      ensure_ascii=False)


def run(agent, event, raw, port=None, data_dir=None, now=None):
    """One hook call without the process plumbing: returns what to print (maybe ''). Never raises."""
    if os.environ.get('AGENT_HUB_QUIET_RUN'):
        return fallback(agent, event)   # a run the hub itself started for its own chores (a logo): not a task on the board
    try:
        p = json.loads(raw.decode('utf-8', 'replace') if isinstance(raw, bytes) else raw) if raw else {}
    except ValueError:
        log(f'{agent} {event}: stdin is not JSON', data_dir)
        return fallback(agent, event)
    event, p, native = normalize(agent, event, p)
    b = beat_of(agent, event, p, now)
    if b is None:
        log(f'{agent} {event}: no session_id', data_dir)
        return fallback(agent, native)
    if port is None:
        from . import config
        port = config.get().app_port
    reply = None
    try:
        # Stop waits like the context events: its reply may carry the end-of-turn ask, which the hub marks as sent
        reply = post(b, port, 1.4 if b['event'] in CONTEXT_EVENTS + ('Stop',) else 0.8)
    except Exception as e:
        try:
            spool(b, data_dir)
        except Exception as e2:
            log(f'{agent} {event}: spool failed: {type(e2).__name__}: {e2}', data_dir)
        if not isinstance(e, (OSError, urllib.error.URLError)) or getattr(e, 'code', None):
            log(f'{agent} {event}: hub replied {type(e).__name__}: {e}', data_dir)
        return fallback(agent, native)
    block = (reply or {}).get('block') if b['event'] == 'Stop' else ''
    context = (reply or {}).get('context') or ''
    if agent == 'antigravity':
        return output_antigravity(b['event'], context, block)
    if agent == 'gemini':
        return output_gemini(b['event'], native, context, block)
    if block and agent in ('claude', 'codex'):
        # Codex 0.179's Stop output schema takes the same {decision: block, reason}
        # Claude Code's Stop hook: {"decision": "block", "reason"} makes the agent do one more step before finishing
        return json.dumps({'decision': 'block', 'reason': block}, ensure_ascii=False)
    return output(b['event'], context)


def fallback(agent, native):
    """What to print when there is nothing to say: Antigravity and Gemini CLI parse stdout as JSON."""
    if agent == 'antigravity':
        return json.dumps({'decision': 'allow'}) if native == 'Stop' else '{}'
    if agent == 'gemini':
        return '{}'
    return ''


def output_antigravity(event, context, block):
    if event == 'Stop':
        if block:
            return json.dumps({'decision': 'continue', 'reason': block}, ensure_ascii=False)
        return json.dumps({'decision': 'allow'})
    if context and event in CONTEXT_EVENTS:
        return json.dumps({'injectSteps': [{'systemMessage': {'systemMessage': context}}], 'terminationBehavior': ''},
                          ensure_ascii=False)
    return '{}'


def output_gemini(event, native, context, block):
    if event == 'Stop' and block:
        return json.dumps({'decision': 'deny', 'reason': block}, ensure_ascii=False)
    if context and event in CONTEXT_EVENTS:
        return json.dumps({'hookSpecificOutput': {'hookEventName': native, 'additionalContext': context}},
                          ensure_ascii=False)
    return '{}'


def main(argv):
    """hub hook <claude|codex|antigravity|gemini> <event>. Exit code is always 0."""
    agent = argv[0] if argv else 'claude'
    event = argv[1] if len(argv) > 1 else ''

    def out_of_time():
        dflt = fallback(agent, event)
        if dflt:
            try:
                os.write(1, (dflt + '\n').encode())
            except OSError:
                pass
        os._exit(0)

    timer = threading.Timer(BUDGET_S, out_of_time)
    timer.daemon = True
    timer.start()
    try:
        raw = b''
        if not sys.stdin.isatty():
            raw = sys.stdin.buffer.read(MAX_IN)
        out = run(agent, event, raw)
        if out:
            sys.stdout.write(out + '\n')
            sys.stdout.flush()
    except BaseException as e:      # noqa: BLE001 — a hook must never fail the agent
        if not isinstance(e, SystemExit):
            log(f'hook crashed: {type(e).__name__}: {e}')
            dflt = fallback(agent, event)
            if dflt:
                sys.stdout.write(dflt + '\n')
                sys.stdout.flush()
    os._exit(0)
