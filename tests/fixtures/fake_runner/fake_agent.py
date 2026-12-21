#!/usr/bin/env python3
"""Fake `claude` / `codex` for the dispatch tests. Never calls a model.

Behaviour comes from the JSON file named by env FAKE_RUNNER_CTL (read at start):
  mode: ok | fail | crash | needs | budget        (default ok)
  sleep: seconds to sleep before the result       (default 0)
  wait_file: path; wait until it exists (max 30 s) before the result
  child: true -> start a `sleep 60` child in the same process group and write its pid to <ctl dir>/child.pid
  cost: total_cost_usd in the result              (default 0.42)
  no_prompts_flag: true -> --help does not list --permission-prompts
  no_resume: true -> `codex exec --help` does not list resume
Every invocation appends {argv, cwd, stdin, run_id, turn, env_claudecode} to <ctl dir>/calls.jsonl.
Output: realistic stream-json (claude) or codex exec --json lines on stdout.
"""
import json
import os
import subprocess
import sys
import time

CLAUDE_HELP = '''Usage: claude [options] [command] [prompt]
  --output-format <format>              Output format (only works with --print):
                                        "text" (default), "json" (single
                                        result), or "stream-json" (realtime
                                        streaming) (choices: "text", "json",
                                        "stream-json")
  --permission-mode <mode>              Permission mode to use for the session
                                        (choices: "acceptEdits", "auto",
                                        "bypassPermissions", "manual",
                                        "dontAsk", "plan")
%s  -p, --print                           Print response and exit
  --session-id <uuid>                   Use a specific session ID
'''
PROMPTS = '''  --permission-prompts <target>         Who answers permission prompts with
                                        --print: "host" (the SDK host or
                                        --permission-prompt-tool) or "none"
                                        (choices: "host", "none", default:
                                        "host")
'''
CODEX_HELP = '''Run Codex non-interactively

Usage: codex exec [OPTIONS] [PROMPT]

Commands:
%s  review  Run a code review against the current repository
  help    Print this message
'''


def out(j):
    sys.stdout.write(json.dumps(j, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def opt(argv, name):
    return argv[argv.index(name) + 1] if name in argv else None


def main():
    argv = sys.argv[1:]
    ctl_path = os.environ.get('FAKE_RUNNER_CTL') or ''
    try:
        ctl = json.load(open(ctl_path)) if ctl_path else {}
    except Exception:
        ctl = {}
    ctl_dir = os.path.dirname(ctl_path) or '.'
    is_codex = bool(argv) and argv[0] == 'exec'
    if '--help' in argv:
        if is_codex:
            print(CODEX_HELP % ('' if ctl.get('no_resume') else '  resume  Resume a previous session by id\n'))
        else:
            print(CLAUDE_HELP % ('' if ctl.get('no_prompts_flag') else PROMPTS))
        return 0
    stdin = sys.stdin.read()
    with open(os.path.join(ctl_dir, 'calls.jsonl'), 'a') as fh:
        fh.write(json.dumps({'argv': argv, 'cwd': os.getcwd(), 'stdin': stdin, 'pid': os.getpid(),
                             'run_id': os.environ.get('AGENT_HUB_RUN_ID'), 'turn': os.environ.get('AGENT_HUB_RUN_TURN'),
                             'env_claudecode': os.environ.get('CLAUDECODE')}, ensure_ascii=False) + '\n')
    if ctl.get('child'):
        c = subprocess.Popen(['sleep', '60'])
        with open(os.path.join(ctl_dir, 'child.pid'), 'w') as fh:
            fh.write(str(c.pid))
    mode = ctl.get('mode') or 'ok'
    final = 'Needs you: Please confirm whether to change the public API' if mode == 'needs' else 'Fixed; tests 3/3 pass'
    if is_codex:
        resume = len(argv) > 1 and argv[1] == 'resume'
        tid = argv[-2] if resume else '019b0000-0000-7000-8000-00000000c0de'
        out({'type': 'thread.started', 'thread_id': tid})
        out({'type': 'turn.started'})
        out({'type': 'item.completed', 'item': {'id': 'item_0', 'type': 'reasoning', 'text': 'thinking'}})
        out({'type': 'item.completed', 'item': {'id': 'item_1', 'type': 'command_execution', 'command': 'git status',
                                                'aggregated_output': 'x' * 2000, 'exit_code': 0, 'status': 'completed'}})
        wait(ctl)
        if mode == 'fail':
            out({'type': 'turn.failed', 'error': {'message': 'model refused'}})
            return 1
        if mode == 'spend-cap':
            out({'type': 'turn.failed', 'error': {'message': 'You hit your spend cap set by the owner of your workspace.'}})
            return 1
        out({'type': 'item.completed', 'item': {'id': 'item_2', 'type': 'agent_message', 'text': final}})
        out({'type': 'turn.completed', 'usage': {'input_tokens': 1200, 'cached_input_tokens': 800, 'output_tokens': 90}})
        last = opt(argv, '-o')
        if last:
            open(last, 'w').write(final)
        return 0
    sid = opt(argv, '--session-id') or opt(argv, '--resume')
    model = opt(argv, '--model') or ''
    out({'type': 'system', 'subtype': 'init', 'session_id': sid, 'model': model, 'cwd': os.getcwd(),
         'tools': ['Bash', 'Edit', 'Read'], 'permissionMode': opt(argv, '--permission-mode')})
    out({'type': 'assistant', 'session_id': sid, 'message': {'role': 'assistant', 'model': model, 'content': [
        {'type': 'text', 'text': 'Reading AGENTS.md first'}]}})
    out({'type': 'assistant', 'session_id': sid, 'message': {'role': 'assistant', 'model': model, 'content': [
        {'type': 'tool_use', 'id': 'toolu_1', 'name': 'Bash', 'input': {'command': 'git status && ' + 'y' * 600}}]}})
    out({'type': 'user', 'session_id': sid, 'message': {'role': 'user', 'content': [
        {'type': 'tool_result', 'tool_use_id': 'toolu_1', 'content': 'secret tool output ' * 50}]}})
    wait(ctl)
    if mode == 'crash':
        sys.stderr.write('panic: something broke\n')
        return 2
    if mode == 'fail':
        sys.stderr.write('boom\n')
        out({'type': 'result', 'subtype': 'error_during_execution', 'is_error': True, 'session_id': sid,
             'total_cost_usd': float(ctl.get('cost', 0.1)), 'num_turns': 2, 'duration_ms': 800})
        return 1
    if mode == 'budget':
        out({'type': 'result', 'subtype': 'error_max_budget_usd', 'is_error': True, 'session_id': sid,
             'total_cost_usd': float(ctl.get('cost', 3.01)), 'num_turns': 9, 'duration_ms': 5000})
        return 1
    out({'type': 'assistant', 'session_id': sid, 'message': {'role': 'assistant', 'model': model, 'content': [
        {'type': 'text', 'text': final}]}})
    out({'type': 'result', 'subtype': 'success', 'is_error': False, 'session_id': sid, 'result': final,
         'total_cost_usd': float(ctl.get('cost', 0.42)), 'num_turns': 3, 'duration_ms': 1234})
    return 0


def wait(ctl):
    if ctl.get('sleep'):
        time.sleep(float(ctl['sleep']))
    wf = ctl.get('wait_file')
    if wf:
        end = time.time() + 30
        while not os.path.exists(wf) and time.time() < end:
            time.sleep(0.05)


if __name__ == '__main__':
    sys.exit(main())
