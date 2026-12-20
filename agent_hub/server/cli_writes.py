"""Phase-2 CLI verbs. They write to the store directly (no server needed); a running hub sees the change on its next
board request (the store's write_gen moves).

  hub issue new --title T [--body B] [--project ID] [--repo R]
  hub issue list [--all]
  hub move --session SKEY --to issue:ID|project:ID|inbox|release
  hub doc add --title T --kind design|spec|report|note (--file PATH [--with-dir] | --stdin [--format html|md])
              [--issue ID | --project ID | --session SKEY | --session-id ID]
  hub doc link --id DOC (--issue ID | --project ID | --session SKEY | --session-id ID) [--unlink]
  hub doc list
  hub dispatch | runs | stop | message …   handed to agent_hub.dispatch_cli (track E)
  hub mcp [--print-config]                 the Agent Hub MCP server on stdio (agent_hub.mcp_server, wave 3 track H)

SKEY is "<source>:<native id>", e.g. desktop:local_…; a bare local_… id means a Desktop conversation.
`doc add` without a target links the doc to the conversation running the command: CLAUDE_CODE_HOST_SESSION_ID (the
Claude Desktop session, local_…) when set, else CLAUDE_CODE_SESSION_ID (the Claude Code session uuid). The link is
resolved to that conversation's issue at the next board build.
"""
from __future__ import annotations

import argparse
import os
import sys

from .. import config
from . import writes as W

DISPATCH_CMDS = ('dispatch', 'runs', 'stop', 'message')
CMDS = ('issue', 'move', 'doc', 'mcp') + DISPATCH_CMDS


def _die(msg, code=1):
    print(msg, file=sys.stderr)
    sys.exit(code)


def _run(fn, *a):
    try:
        return fn(*a)
    except W.WriteError as e:
        _die(e.msg)


def _board_url(frag):
    return config.get().app_url + frag


def env_session():
    """The conversation running this command, as a doc target value, or None."""
    sid = (os.environ.get('CLAUDE_CODE_SESSION_ID') or '').strip()   # own session first; a host id is inherited
    if sid:
        return sid
    host = (os.environ.get('CLAUDE_CODE_HOST_SESSION_ID') or '').strip()
    if host.startswith('local_'):
        return 'desktop:' + host
    return None


def _target_body(a, default_env=False):
    body = {}
    if a.issue:
        body['issue_id'] = a.issue
    if a.project:
        body['project_id'] = a.project
    sess = a.session or a.session_id
    if sess:
        body['session'] = sess
    if not body and default_env:
        e = env_session()
        if e:
            body['session'] = e
    return body


def _targets(ap):
    ap.add_argument('--issue')
    ap.add_argument('--project')
    ap.add_argument('--session', help='<source>:<native id> or a bare local_… id')
    ap.add_argument('--session-id', dest='session_id')


# ---------------------------------------------------------------- issue

def cmd_issue(argv):
    ap = argparse.ArgumentParser(prog='hub issue')
    ap.add_argument('action', choices=('new', 'list'))
    ap.add_argument('--title')
    ap.add_argument('--body')
    ap.add_argument('--project')
    ap.add_argument('--repo')
    ap.add_argument('--all', action='store_true', help='list every issue the store knows, not only hand-made ones')
    a = ap.parse_args(argv)
    if a.action == 'new':
        if not a.title:
            _die('issue new: 需要 --title')
        res = _run(W.create_issue, {'title': a.title, 'body': a.body, 'project_id': a.project, 'repo': a.repo})
        print(res['issue_id'])
        print(_board_url('#/i/' + res['issue_id']))
        return 0
    st = W.get_store()
    q = ('SELECT id, title, title_manual, created_by, column_manual, column_derived, project_id, project_manual, '
         'archived_manual, last_at, created_at FROM issue')
    if not a.all:
        q += " WHERE created_by='user'"
    rows = st.db.execute(q + ' ORDER BY COALESCE(last_at, created_at) DESC LIMIT 200').fetchall()
    if not rows:
        print('还没有手动新建的任务（hub issue new --title …）' if not a.all else '还没有任务')
        return 0
    for r in rows:
        col = r['column_manual'] or r['column_derived'] or ''
        proj = r['project_manual'] if r['project_manual'] is not None else r['project_id']
        flags = ('手动' if r['created_by'] == 'user' else '自动') + (' 已归档' if r['archived_manual'] else '')
        print(f"{r['id']:<22} {col + ('*' if r['column_manual'] else ''):<10} {(proj or '未归类'):<18} "
              f"{flags:<8} {r['title_manual'] or r['title'] or ''}")
    return 0


# ---------------------------------------------------------------- move

def cmd_move(argv):
    ap = argparse.ArgumentParser(prog='hub move')
    ap.add_argument('--session', required=True, help='<source>:<native id> (a bare local_… means desktop)')
    ap.add_argument('--to', required=True, help='issue:ID | project:ID | inbox | release')
    a = ap.parse_args(argv)
    key = W.session_ref(a.session) if a.session else a.session
    if ':' not in key:
        _die('move: --session 要写成 <来源>:<对话 id>，例如 desktop:local_… 或 claude-cli:<uuid>')
    target = None if a.to == 'release' else a.to
    _run(W.move_session, {'session': key, 'target': target})
    print('已放回自动归类' if target is None else f'已移到 {target}')
    return 0


# ---------------------------------------------------------------- doc

def cmd_doc(argv):
    ap = argparse.ArgumentParser(prog='hub doc')
    ap.add_argument('action', choices=('add', 'link', 'list'))
    ap.add_argument('--id')
    ap.add_argument('--title')
    ap.add_argument('--kind', choices=('design', 'spec', 'report', 'note'))
    ap.add_argument('--file')
    ap.add_argument('--with-dir', dest='with_dir', action='store_true')
    ap.add_argument('--stdin', action='store_true')
    ap.add_argument('--format', choices=('html', 'md'))
    ap.add_argument('--unlink', action='store_true')
    _targets(ap)
    a = ap.parse_args(argv)
    if a.action == 'add':
        if not a.title or not a.kind:
            _die('doc add: 需要 --title 和 --kind')
        if bool(a.file) == bool(a.stdin):
            _die('doc add: --file 和 --stdin 要给且只给一个')
        body = {'title': a.title, 'kind': a.kind, **_target_body(a, default_env=True)}
        if a.file:
            body['path'] = os.path.abspath(os.path.expanduser(a.file))
            body['with_dir'] = a.with_dir
        else:
            body['content'] = sys.stdin.read()
            if a.format:
                body['format'] = a.format
        res = _run(W.add_doc, body)
        print(res['doc_id'])
        print(res['url'])
        how = {'hardlink': '存的是原文件的硬链接（没有复制）', 'symlink': '存的是指向原文件的软链接（没有复制）',
               'mixed': '存的是原文件的链接（硬链接和软链接都有，没有复制）'}.get(res.get('storage'))
        if how:
            print(how)
        if res.get('note'):
            print(res['note'])
        if res.get('linked'):
            print(f"已挂到 {res['linked']}")
        else:
            print('没有挂到任务（用 --issue / --project / --session 挂上，或之后 hub doc link）')
        return 0
    if a.action == 'link':
        if not a.id:
            _die('doc link: 需要 --id')
        res = _run(W.link_doc, a.id, {**_target_body(a), 'unlink': a.unlink})
        print(('已取下 ' if res['unlinked'] else '已挂到 ') + res['target'])
        return 0
    st = W.get_store()
    docs = st.docs()
    if not docs:
        print('还没有文档（hub doc add …）')
        return 0
    from ..docs import doc_url
    links = {}
    for ln in st.doc_links():
        links.setdefault(ln['doc_id'], []).append(ln['target'])
    for d in docs:
        print(f"{d['id']:<12} {d['kind']:<7} {d['title']}")
        print(f"{'':12} {doc_url(d['id'], W.cfg())}  {'、'.join(links.get(d['id'], [])) or '未挂到任务'}")
    return 0


# ---------------------------------------------------------------- dispatch (track E)

VERB_MAP = {'dispatch': 'start', 'stop': 'stop', 'message': 'message'}


def cmd_dispatch(argv):
    """hub dispatch <issue> --profile … | hub runs [<run id>] | hub stop <run> | hub message <run> <text>."""
    try:
        from .. import dispatch_cli    # type: ignore
    except ImportError:
        _die('派发模块还没装上', 2)
    verb, rest = argv[0], argv[1:]
    if verb == 'runs':
        return dispatch_cli.main(['get'] + rest if rest and not rest[0].startswith('-') else ['list'] + rest)
    return dispatch_cli.main([VERB_MAP.get(verb, verb)] + rest)


def main(argv):
    cmd, rest = argv[0], argv[1:]
    if cmd == 'issue':
        return cmd_issue(rest)
    if cmd == 'move':
        return cmd_move(rest)
    if cmd == 'doc':
        return cmd_doc(rest)
    if cmd in DISPATCH_CMDS:
        return cmd_dispatch(argv)
    if cmd == 'mcp':
        from .. import mcp_server
        return mcp_server.main(rest)
    _die(__doc__)
