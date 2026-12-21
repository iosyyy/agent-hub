#!/usr/bin/env python3
"""Fake `claude` / `codex` for the chat tests. Never calls a model.

claude (any argv not starting with `exec`): `--help` prints help text. Otherwise it speaks the stream-json protocol of
`claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`: reads one JSON
line per user message (or control request) on stdin and writes events on stdout until stdin closes. Session id:
--session-id, or --resume <id> (a new uuid with --fork-session, copying the original transcript). The transcript is
written to $FAKE_CHAT_PROJECTS/<encoded cwd>/<session>.jsonl in the CLI's own line shapes.

User text decides the turn:
  "slow"   -> one delta, then wait until an interrupt control request (or SIGINT) arrives
  "tool"   -> a Bash tool_use, its tool_result, then text
  "boom"   -> exit 3 in the middle of the turn
  anything -> deltas "got it" + ": <text>", the full assistant message, a result
Each result carries total_cost_usd = restored + 0.01 * turns answered by this process (the session's running total,
like the CLI): on a normal exit (stdin closed) the total is saved next to the transcript (<session>.total) and restored
by --resume or --fork-session.
  "spend-cap" (codex) -> warning item + turn.failed with the reason, exit 1
  "crash-early" -> exit 3 at once, before the session is written (like a CLI that dies on start-up)
--resume <id> without --fork-session and without that transcript fails like the CLI ("No conversation found").
ctl (JSON file named by $FAKE_CHAT_CTL): ignore_interrupt: true -> control interrupts are acknowledged but ignored;
ticks_before_read: n -> emit n "tick" deltas 50 ms apart before reading stdin at all (a CLI busy with output).

codex (`exec …`): `exec --help` prints help with resume. `exec [--json …] -`, `exec resume … <id> -` and
`exec fork <id> … -` read the prompt from stdin and print codex exec --json events; the rollout is written to
$FAKE_CODEX_SESSIONS/2026/12/19/rollout-2026-12-19T00-00-00-<thread>.jsonl.

Every invocation appends {argv, cwd, run_id, claudecode, stdin_lines} to <ctl dir>/calls.jsonl (stdin lines are
appended as they arrive for claude, as the whole prompt for codex).
"""
import base64
import glob
import json
import os
import re
import shutil
import signal
import sys
import threading
import time
import uuid

CLAUDE_HELP = '''Usage: claude [options] [command] [prompt]
  --input-format <format>               Input format (only works with --print):
                                        "text" (default), or "stream-json"
                                        (choices: "text", "stream-json")
  --permission-mode <mode>              Permission mode to use for the session
                                        (choices: "acceptEdits", "auto",
                                        "bypassPermissions", "manual",
                                        "dontAsk", "plan")
  --permission-prompts <target>         Who answers permission prompts with
                                        --print: "host" (the SDK host or
                                        --permission-prompt-tool) or "none"
  -p, --print                           Print response and exit
'''
CODEX_HELP = '''Run Codex non-interactively

Commands:
  resume  Resume a previous session by id
  fork    Fork a previous session by id into a new session
  help    Print this message
'''

_out_lock = threading.Lock()


def ctl():
    p = os.environ.get('FAKE_CHAT_CTL')
    try:
        with open(p) as fh:
            return json.load(fh)
    except Exception:
        return {}


def log_call(rec):
    p = os.environ.get('FAKE_CHAT_CTL')
    if not p:
        return
    with open(os.path.join(os.path.dirname(p), 'calls.jsonl'), 'a') as fh:
        fh.write(json.dumps(rec, ensure_ascii=False) + '\n')


def out(j):
    with _out_lock:
        sys.stdout.write(json.dumps(j, ensure_ascii=False) + '\n')
        sys.stdout.flush()


def opt(argv, name):
    return argv[argv.index(name) + 1] if name in argv else None


def now_iso():
    return time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())


# ---------------------------------------------------------------- claude

class Transcript:
    def __init__(self, root, cwd, sid):
        self.dir = os.path.join(root, re.sub(r'[^A-Za-z0-9]', '-', cwd))
        os.makedirs(self.dir, exist_ok=True)
        self.path = os.path.join(self.dir, sid + '.jsonl')
        self.sid = sid
        self.cwd = cwd

    def add(self, typ, content, **kw):
        line = {'type': typ, 'sessionId': self.sid, 'cwd': self.cwd, 'entrypoint': 'sdk-cli', 'uuid': str(uuid.uuid4()),
                'timestamp': now_iso(), 'message': {'role': typ, 'content': content}}
        line.update(kw)
        with open(self.path, 'a') as fh:
            fh.write(json.dumps(line, ensure_ascii=False) + '\n')


def claude(argv):
    if '--help' in argv:
        sys.stdout.write(CLAUDE_HELP)
        return 0
    root = os.environ.get('FAKE_CHAT_PROJECTS') or os.path.expanduser('~/.claude/projects')
    cwd = os.getcwd()
    resume = opt(argv, '--resume')
    if resume and '--fork-session' in argv:
        sid = str(uuid.uuid4())
        src = glob.glob(os.path.join(root, '*', resume + '.jsonl'))
        tr = Transcript(root, cwd, sid)
        if src:
            with open(src[0]) as fin, open(tr.path, 'a') as fout:
                for line in fin:
                    j = json.loads(line)
                    j['sessionId'] = sid
                    fout.write(json.dumps(j, ensure_ascii=False) + '\n')
    else:
        sid = resume or opt(argv, '--session-id') or str(uuid.uuid4())
        tr = Transcript(root, cwd, sid)
        if resume and not os.path.exists(tr.path):
            log_call({'argv': argv, 'cwd': cwd, 'session': sid, 'pid': os.getpid(), 'failed': True})
            sys.stderr.write(f'No conversation found with session ID: {sid}\n')
            return 1
    call = {'argv': argv, 'cwd': cwd, 'run_id': os.environ.get('AGENT_HUB_RUN_ID'),
            'claudecode': os.environ.get('CLAUDECODE'), 'session': sid, 'pid': os.getpid()}
    log_call(call)
    interrupted = threading.Event()
    base = 0.0
    src_total = glob.glob(os.path.join(root, '*', (resume or sid) + '.total'))
    if resume and src_total:
        with open(src_total[0]) as fh:
            base = float(fh.read() or 0)
    state = {'turns': 0, 'inited': False}

    def total():
        return round(base + 0.01 * state['turns'], 4)
    ignore = bool(ctl().get('ignore_interrupt'))

    def answer(msg):
        content = msg.get('message', {}).get('content')
        if isinstance(content, str):
            text, images = content, 0
        else:
            text = ' '.join(b.get('text') or '' for b in content if b.get('type') == 'text')
            images = sum(1 for b in content if b.get('type') == 'image' and b.get('source', {}).get('data'))
            for b in content:
                if b.get('type') == 'image':
                    base64.b64decode(b['source']['data'])          # must be valid base64
        if text.strip() == 'crash-early':
            sys.stdout.flush()
            os._exit(3)
        if not state['inited']:
            out({'type': 'system', 'subtype': 'init', 'session_id': sid, 'model': opt(argv, '--model'),
                 'permissionMode': opt(argv, '--permission-mode'), 'cwd': cwd})
            state['inited'] = True
        tr.add('user', content)
        interrupted.clear()
        started = time.time()
        if text.strip() == 'boom':
            out({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'index': 0,
                                                    'delta': {'type': 'text_delta', 'text': 'about to crash'}}, 'session_id': sid})
            sys.stdout.flush()
            os._exit(3)
        if text.strip() == 'tool':
            tid = 'toolu_' + uuid.uuid4().hex[:8]
            block = {'type': 'tool_use', 'id': tid, 'name': 'Bash', 'input': {'command': 'ls -la', 'description': 'list files'}}
            out({'type': 'assistant', 'message': {'role': 'assistant', 'content': [block]}, 'session_id': sid})
            tr.add('assistant', [block])
            res = {'type': 'tool_result', 'tool_use_id': tid, 'content': 'x' * 900, 'is_error': False}
            out({'type': 'user', 'message': {'role': 'user', 'content': [res]}, 'session_id': sid})
            tr.add('user', [res])
        if text.strip() == 'slow':
            out({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'index': 0,
                                                    'delta': {'type': 'text_delta', 'text': 'thinking slowly'}}, 'session_id': sid})
            end = time.time() + 30
            while not interrupted.is_set() and time.time() < end:
                time.sleep(0.02)
            state['turns'] += 1
            out({'type': 'result', 'subtype': 'error_during_execution', 'is_error': True, 'session_id': sid,
                 'total_cost_usd': total(), 'duration_ms': int((time.time() - started) * 1000),
                 'num_turns': 1})
            return
        if text.strip() == 'hook-deny':
            # what the CLI reports when a user PermissionRequest hook denies a headless session (2026-12-20)
            tid = 'toolu_' + uuid.uuid4().hex[:8]
            block = {'type': 'tool_use', 'id': tid, 'name': 'Bash', 'input': {'command': 'ls'}}
            out({'type': 'assistant', 'message': {'role': 'assistant', 'content': [block]}, 'session_id': sid})
            tr.add('assistant', [block])
            res = {'type': 'tool_result', 'tool_use_id': tid, 'content': 'Non-interactive session; auto-denied',
                   'is_error': True}
            out({'type': 'user', 'message': {'role': 'user', 'content': [res]}, 'session_id': sid})
            tr.add('user', [res])
        if text.strip() == 'two-answers':
            # one turn with two assistant messages (like a reply after a Stop hook)
            for words in (['first', ' part'], ['second', ' part']):
                out({'type': 'stream_event', 'event': {'type': 'message_start'}, 'session_id': sid})
                for chunk in words:
                    out({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'index': 0,
                                                            'delta': {'type': 'text_delta', 'text': chunk}},
                         'session_id': sid})
                blk = [{'type': 'text', 'text': ''.join(words)}]
                out({'type': 'assistant', 'message': {'role': 'assistant', 'content': blk}, 'session_id': sid})
                tr.add('assistant', blk)
            state['turns'] += 1
            out({'type': 'result', 'subtype': 'success', 'is_error': False, 'session_id': sid, 'result': 'second part',
                 'total_cost_usd': total(), 'duration_ms': 5, 'num_turns': 1})
            return
        reply = ['got it', ': ' + text + (f' ({images} image)' if images else '')]
        out({'type': 'stream_event', 'event': {'type': 'message_start'}, 'session_id': sid})
        for chunk in reply:
            out({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'index': 0,
                                                    'delta': {'type': 'text_delta', 'text': chunk}}, 'session_id': sid})
        full = [{'type': 'text', 'text': ''.join(reply)}]
        out({'type': 'assistant', 'message': {'role': 'assistant', 'content': full, 'stop_reason': 'end_turn'},
             'session_id': sid})
        tr.add('assistant', full)
        state['turns'] += 1
        out({'type': 'result', 'subtype': 'success', 'is_error': False, 'session_id': sid, 'result': ''.join(reply),
             'total_cost_usd': total(), 'duration_ms': int((time.time() - started) * 1000) + 5,
             'num_turns': 1})

    q = []
    cv = threading.Condition()
    done = {'eof': False}

    def reader():
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            j = json.loads(line)
            p = os.environ.get('FAKE_CHAT_CTL')
            if p:
                with open(os.path.join(os.path.dirname(p), 'stdin.jsonl'), 'a') as fh:
                    fh.write(json.dumps({'pid': os.getpid(), 'line': j}, ensure_ascii=False) + '\n')
            if j.get('type') == 'control_request':
                out({'type': 'control_response', 'response': {'subtype': 'success', 'request_id': j.get('request_id'),
                                                              'response': {'still_queued': []}}})
                if (j.get('request') or {}).get('subtype') == 'interrupt' and not ignore:
                    interrupted.set()
                continue
            with cv:
                q.append(j)
                cv.notify()
        with cv:
            done['eof'] = True
            cv.notify()

    for i in range(int(ctl().get('ticks_before_read') or 0)):
        out({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'index': 0,
                                                'delta': {'type': 'text_delta', 'text': f'tick{i} '}}, 'session_id': sid})
        time.sleep(0.05)
    threading.Thread(target=reader, daemon=True).start()
    while True:
        with cv:
            while not q and not done['eof']:
                cv.wait()
            if not q and done['eof']:
                with open(os.path.join(tr.dir, sid + '.total'), 'w') as fh:
                    fh.write(str(total()))
                return 0
            msg = q.pop(0)
        answer(msg)


# ---------------------------------------------------------------- codex

VALUE_OPTS = ('-m', '--model', '-C', '--cd', '-s', '--sandbox', '-o', '--output-last-message', '-c', '--config')


def parse_codex(rest):
    """Positionals and images the way `codex exec --help` defines them: -i/--image takes one or more values on
    `exec` (it swallows following non-option words, a lone `-` included), exactly one on `resume` / `fork`;
    --opt=value is one value."""
    sub = rest[0] if rest and rest[0] in ('resume', 'fork') else ''
    args = rest[1:] if sub else rest
    pos, images, i = ([sub] if sub else []), [], 0
    while i < len(args):
        a = args[i]
        if a.startswith('--image=') or a.startswith('-i='):
            images.append(a.split('=', 1)[1])
        elif a in ('-i', '--image'):
            i += 1
            images.append(args[i])
            if not sub:
                while i + 1 < len(args) and (args[i + 1] == '-' or not args[i + 1].startswith('-')):
                    i += 1
                    images.append(args[i])
        elif a in VALUE_OPTS:
            i += 1
        elif a == '-' or not a.startswith('-'):
            pos.append(a)
        i += 1
    return pos, images


def codex(argv):
    if '--help' in argv:
        sys.stdout.write(CODEX_HELP)
        return 0
    rest = argv[1:]
    prompt = sys.stdin.read()
    root = os.environ.get('FAKE_CODEX_SESSIONS') or os.path.expanduser('~/.codex/sessions')
    day = os.path.join(root, '2026', '12', '19')
    os.makedirs(day, exist_ok=True)
    positional, images = parse_codex(rest)
    sub = rest[0] if rest and rest[0] in ('resume', 'fork') else ''
    src = None
    if sub == 'resume':
        tid = positional[1]
    elif sub == 'fork':
        src = positional[1]
        tid = str(uuid.uuid4())
    else:
        tid = str(uuid.uuid4())
    path = os.path.join(day, f'rollout-2026-12-19T00-00-00-{tid}.jsonl')
    cwd = opt(rest, '-C') or os.getcwd()
    log_call({'argv': argv, 'cwd': os.getcwd(), 'run_id': os.environ.get('AGENT_HUB_RUN_ID'), 'stdin': prompt,
              'thread': tid, 'images': images, 'positional': positional})

    def roll(j):
        with open(path, 'a') as fh:
            fh.write(json.dumps(j, ensure_ascii=False) + '\n')

    if not os.path.exists(path):
        if src:
            s = glob.glob(os.path.join(root, '**', f'rollout-*-{src}.jsonl'), recursive=True)
            if s:
                shutil.copy(s[0], path)
        else:
            roll({'timestamp': now_iso(), 'type': 'session_meta', 'payload': {'id': tid, 'cwd': cwd, 'source': 'exec'}})
            roll({'timestamp': now_iso(), 'type': 'response_item', 'payload': {
                'type': 'message', 'role': 'user', 'content': [{'type': 'input_text', 'text': '<environment_context>x</environment_context>'}]}})
    out({'type': 'thread.started', 'thread_id': tid})
    out({'type': 'turn.started'})
    roll({'timestamp': now_iso(), 'type': 'response_item', 'payload': {
        'type': 'message', 'role': 'user', 'content': [{'type': 'input_text', 'text': prompt.strip()}]}})
    if prompt.strip() == 'spend-cap':
        # what the real CLI does when the workspace spend cap is hit (2026-12-20): warnings first, the reason last
        sys.stderr.write('2026-12-19T18:31:00Z  WARN codex_mcp_startup: MCP server unavailable server_name="x"\n')
        out({'type': 'item.completed', 'item': {'id': 'w0', 'type': 'error', 'severity': 'warning',
                                                 'message': 'clamping SessionEnd hook timeout to 3s'}})
        out({'type': 'error', 'message': 'You hit your spend cap set by the owner of your workspace.'})
        out({'type': 'turn.failed', 'error': {'message': 'You hit your spend cap set by the owner of your workspace.'}})
        return 1
    if prompt.strip() == 'slow':
        try:
            time.sleep(30)
        except KeyboardInterrupt:
            return 130
    out({'type': 'item.started', 'item': {'id': 'item_0', 'type': 'command_execution', 'command': 'git status',
                                           'status': 'in_progress'}})
    out({'type': 'item.completed', 'item': {'id': 'item_0', 'type': 'command_execution', 'command': 'git status',
                                             'aggregated_output': 'On branch main', 'exit_code': 0, 'status': 'completed'}})
    roll({'timestamp': now_iso(), 'type': 'response_item', 'payload': {
        'type': 'function_call', 'name': 'shell', 'arguments': json.dumps({'command': ['git', 'status']}), 'call_id': 'c1'}})
    roll({'timestamp': now_iso(), 'type': 'response_item', 'payload': {
        'type': 'function_call_output', 'call_id': 'c1', 'output': 'On branch main'}})
    text = 'codex got it: ' + prompt.strip()
    out({'type': 'item.completed', 'item': {'id': 'item_1', 'type': 'agent_message', 'text': text}})
    roll({'timestamp': now_iso(), 'type': 'response_item', 'payload': {
        'type': 'message', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': text}]}})
    out({'type': 'turn.completed', 'usage': {'input_tokens': 100, 'cached_input_tokens': 0, 'output_tokens': 7}})
    return 0


def main():
    argv = sys.argv[1:]
    signal.signal(signal.SIGINT, lambda *a: os._exit(130))
    if argv and argv[0] == 'exec':
        return codex(argv)
    return claude(argv)


if __name__ == '__main__':
    sys.exit(main())
