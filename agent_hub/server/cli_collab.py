"""Agent collaboration verbs (docs/api-v3.md § M). They write to the store directly (no running hub needed); a
running hub sees the change at its next board request.

  hub hook <claude|codex|antigravity|gemini> <event>          hook entry point: reads the hook JSON on stdin (agent_hub.hooks)
  hub claim [--session ID] (--issue HUB-1 | --requirement "<title or key>" | --new-requirement "<title>")
            [--theme "<broad theme>"] [--force]
  hub status [--session ID] --text "<one sentence>" [--state running|waiting|done]
  hub meta [--session ID | --task HUB-1] [--title T] [--requirement-title R] [--category C] [--priority P]
           [--tags "tag1,tag2"]
                                           the agent picks its task's title / category / priority / tags (the
                                           user's own choices, a typed title included, are kept)
  hub release --session ID                 (also `hub unclaim`) drop this session's claim
  hub claims                               list every claim
  hub agents install [--claude] [--codex] [--antigravity [--replace-migrated]] [--gemini] [--dry-run]
  hub agents uninstall [--claude] [--codex] [--antigravity] [--gemini] [--dry-run] | check

--session defaults to the conversation running the command: CLAUDE_CODE_HOST_SESSION_ID (Claude Desktop, local_…),
else CLAUDE_CODE_SESSION_ID (Claude Code), else CODEX_THREAD_ID (Codex).
"""
from __future__ import annotations

import argparse
import json
import sys

from .. import collab as CL
from ..i18n import tr
from ..store import Missing

CMDS = ('hook', 'claim', 'status', 'unclaim', 'claims', 'agents', 'meta')


def _store():
    from . import writes as W
    return W.get_store()


def _die(msg, code=1):
    print(msg, file=sys.stderr)
    sys.exit(code)


def _session(a):
    s = CL.norm_session(a.session or CL.env_session())
    if not s:
        _die(tr('Which conversation is this? Give --session (added automatically when run inside Claude Code / Codex)'))
    return s


def _show(c):
    print(json.dumps(c, ensure_ascii=False, indent=1))


def cmd_claim(argv):
    ap = argparse.ArgumentParser(prog='hub claim')
    ap.add_argument('--session', default='')
    g = ap.add_mutually_exclusive_group()
    g.add_argument('--requirement')
    g.add_argument('--new-requirement', dest='new_requirement')
    ap.add_argument('--issue')
    ap.add_argument('--theme')
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args(argv)
    st = _store()
    try:
        c = CL.claim(st, _session(a), issue=a.issue, requirement=a.requirement, new_requirement=a.new_requirement,
                     theme=a.theme, agent=CL.env_agent(), force=a.force)
    except CL.ClaimConflict as e:
        _die(e.msg, 3)
    except (Missing, ValueError) as e:
        _die(str(e))
    _show(c)
    return 0


def cmd_status(argv):
    ap = argparse.ArgumentParser(prog='hub status')
    ap.add_argument('--session', default='')
    ap.add_argument('--text', default='')
    ap.add_argument('--state', choices=('running', 'waiting', 'done'))
    ap.add_argument('--progress', default=None, help=tr('progress: a percentage 60 or steps 3/5'))
    a = ap.parse_args(argv)
    try:
        _show(CL.set_status(_store(), _session(a), a.text, a.state, agent=CL.env_agent(), progress=a.progress))
    except ValueError as e:
        _die(str(e))
    return 0


def cmd_meta(argv):
    from .. import categories as K
    ap = argparse.ArgumentParser(prog='hub meta')
    ap.add_argument('--session', default='')
    ap.add_argument('--task')
    ap.add_argument('--category', help=K.menu())
    ap.add_argument('--priority', choices=('urgent', 'high', 'medium', 'low'))
    ap.add_argument('--tags', help=tr('tag names, comma-separated'))
    ap.add_argument('--title', help=tr('a short title for a task that has none yet'))
    ap.add_argument('--requirement-title', help=tr("a short name for the task's requirement while it has none"))
    a = ap.parse_args(argv)
    sid = CL.norm_session(a.session or CL.env_session())
    if not sid and not a.task:
        _die(tr('Which conversation is this? Give --session or --task'))
    try:
        _show(CL.set_meta(_store(), sid, task=a.task, category=a.category, priority=a.priority, tags=a.tags,
                          title=a.title, requirement_title=a.requirement_title))
    except (Missing, ValueError) as e:
        _die(str(e))
    return 0


def cmd_release(argv):
    ap = argparse.ArgumentParser(prog='hub release')
    ap.add_argument('--session', default='')
    a = ap.parse_args(argv)
    r = CL.release(_store(), _session(a))
    print(tr('Released') if r['released'] else tr('This conversation has not declared a task or requirement'))
    return 0


def cmd_claims(argv):
    st = _store()
    _show([CL.claim_json(st, c) for c in CL.claims(st).values()])
    return 0


def main(argv):
    cmd, rest = argv[0], argv[1:]
    if cmd == 'hook':
        from .. import hooks
        return hooks.main(rest)
    if cmd == 'claim':
        return cmd_claim(rest)
    if cmd == 'status':
        return cmd_status(rest)
    if cmd == 'unclaim':
        return cmd_release(rest)
    if cmd == 'claims':
        return cmd_claims(rest)
    if cmd == 'meta':
        return cmd_meta(rest)
    if cmd == 'agents':
        from .. import agents_install
        return agents_install.main(rest)
    _die(__doc__)
