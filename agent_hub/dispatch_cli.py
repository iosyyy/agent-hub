"""Command line for dispatch (track E): `python3 -m agent_hub.dispatch_cli <command>`.

  caps                          print capabilities (JSON)
  start <issue> --profile P [--budget N] [--mode M] [--repo R] [--note TEXT]
  stop <run>
  message <run> <text>
  get <run> [--tail N]          run + summarised log
  list [--issue ID]
  tick                          one scheduler pass (reap finished runs, start queued ones)
  watch                         run the scheduler in the foreground until no run is queued or running

A run started here keeps running after this process exits; the server's scheduler (or `watch`) reaps it.
Errors print the Chinese message and exit 2.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

from . import dispatch as D
from . import runs as R


def _print(obj):
    print(json.dumps(obj, ensure_ascii=False, indent=1))


def main(argv=None):
    ap = argparse.ArgumentParser(prog='python3 -m agent_hub.dispatch_cli')
    ap.add_argument('--data', help='data dir (default AGENT_HUB_DATA or ~/.claude/live-hub)')
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('caps')
    s = sub.add_parser('start')
    s.add_argument('issue')
    s.add_argument('--profile', required=True)
    s.add_argument('--budget', type=float)
    s.add_argument('--mode', dest='permission_mode')
    s.add_argument('--repo')
    s.add_argument('--note')
    s = sub.add_parser('stop')
    s.add_argument('run')
    s = sub.add_parser('message')
    s.add_argument('run')
    s.add_argument('text')
    s = sub.add_parser('get')
    s.add_argument('run')
    s.add_argument('--tail', type=int, default=200)
    s = sub.add_parser('list')
    s.add_argument('--issue')
    sub.add_parser('tick')
    sub.add_parser('watch')
    a = ap.parse_args(argv)
    if a.data:
        os.environ['AGENT_HUB_DATA'] = os.path.abspath(os.path.expanduser(a.data))
    try:
        if a.cmd == 'caps':
            _print(D.capabilities())
        elif a.cmd == 'start':
            _print(D.start(a.issue, a.profile, budget_usd=a.budget, permission_mode=a.permission_mode, repo=a.repo,
                           note=a.note))
        elif a.cmd == 'stop':
            _print(D.stop(a.run))
        elif a.cmd == 'message':
            _print(D.message(a.run, a.text))
        elif a.cmd == 'get':
            _print(D.get(a.run, tail=a.tail))
        elif a.cmd == 'list':
            _print(D.runs_for_issue(a.issue) if a.issue else D.list_runs())
        elif a.cmd == 'tick':
            D.tick()
            _print([r for r in D.list_runs() if r['state'] in R.ACTIVE])
        elif a.cmd == 'watch':
            while True:
                D.tick()
                active = [r for r in D.list_runs() if r['state'] in R.ACTIVE]
                if not active:
                    break
                time.sleep(2)
            _print(D.list_runs()[-5:])
    except D.DispatchError as e:
        print(e.message, file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
