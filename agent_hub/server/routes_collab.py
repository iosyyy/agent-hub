"""Agent collaboration routes (docs/api-v3.md § M): hook heartbeats, claims, self-reported status.

  POST /api/v2/hooks            heartbeat from `hub hook` (X-Agent-Hub-Caller: hook) -> {ok, context}
  GET  /api/v2/claims           {claims: [claim]}
  POST /api/v2/claims           {session, issue? | requirement? | new_requirement?, theme?, agent?, force?} -> {ok, claim}
  POST /api/v2/claims/status    {session, text?, state?: running|waiting|done, progress?: "60"|"3/5", agent?}
                                -> {ok, claim}
  POST /api/v2/claims/release   {session} -> {ok, released}
  POST /api/v2/claims/meta      {session, task?, title?, category?, priority?, tags?} -> {ok, meta}   the agent
                                picks its task's title / category / priority / tags (design H1); the user's own
                                choices are kept (a title the user typed is never replaced)

Claim writes need X-Agent-Hub-Caller (mcp / cli / hook): a marker against a browser tab or a stray curl, not a
security boundary. A conflict (another live session holds the task) answers 409 naming the holder.
"""
from __future__ import annotations

import os
import threading
import time

from .. import board as B
from .. import collab as CL
from .. import config as C
from ..store import Missing
from . import writes as W
from .routes_issues import CALLER_HEADER, request_headers

CALLERS = ('mcp', 'cli', 'hook')
CONTEXT_EVENTS = ('SessionStart', 'UserPromptSubmit')
WAIT_BUILD_S = 1.0
FORCE_EVERY_S = 10.0                          # hooks force at most one board rebuild per this many seconds
_last_force = 0.0


def _need_caller(*allowed):
    if (request_headers().get(CALLER_HEADER) or '').strip().lower() not in allowed:
        raise W.WriteError(403, f'这个接口只给 Agent Hub 的 hook / MCP / 命令行用（缺少请求头 {CALLER_HEADER}）')


def _session(body):
    s = CL.norm_session(str(body.get('session') or ''))
    if not s:
        raise W.WriteError(400, '缺少 session（哪个对话）')
    return s


def _wrap(fn):
    try:
        return fn()
    except CL.ClaimConflict as e:
        raise W.WriteError(409, e.msg)
    except Missing as e:
        raise W.WriteError(404, str(e))
    except ValueError as e:
        raise W.WriteError(400, str(e))


# ---------------------------------------------------------------- hooks

def _knows(board, st, sid):
    """The caller-index entry for sid when the board also shows its task (a finished Codex one-off is folded away
    until its fresh beat makes it live again), else None."""
    e = B.caller_index_for(st.path)['by_id'].get(sid)
    if board is None or not e:
        return None
    return e if any(i['id'] == e.get('issue_id') for i in board.get('issues') or []) else None


def _board_with(st, sid):
    """(board, entry): the cached board when it already shows this session's task; else a rebuild (the beat just
    recorded can change the board), waited for up to WAIT_BUILD_S (the hook has a 2 s budget). (None, None) when
    nothing usable is ready in time."""
    data = W._cache.get('data')
    e = _knows(data, st, sid)
    if e:
        return data, e
    global _last_force
    if time.time() - _last_force < FORCE_EVERY_S:
        return data, None                     # a hook-forced rebuild ran just now: the next prompt gets it
    _last_force = time.time()
    box = {}

    def build():
        try:
            box['b'] = W.get_board(force=True)
        except Exception:
            pass
        finally:
            from ..store import close_thread
            close_thread()
    t = threading.Thread(target=build, daemon=True)
    t.start()
    t.join(WAIT_BUILD_S)
    b = box.get('b')
    return b, _knows(b, st, sid)


def meta_ask(st, sid, missing, hub_bin):
    """One or two lines asking for the missing title / category / priority / tags ('' when none is missing)."""
    from .. import categories as K
    from .. import hierarchy as H
    want = [k for k in missing if k in ('title', 'requirement_title', 'category', 'priority', 'tags')]
    if not want:
        return ''
    parts = []
    if 'title' in want:
        parts.append('title=<这个任务还没有标题：读完说明后先起一个简短中文标题，不超过 20 字>')
    if 'requirement_title' in want:
        parts.append('requirement_title=<你的任务所在的需求还没有名字：起一个简短中文名称，说清这件事要做什么>')
    if 'category' in want:
        parts.append(f'category=<类别：{K.menu()}>')
    if 'priority' in want:
        parts.append('priority=<urgent / high / medium / low>')
    if 'tags' in want:
        have = H.top_tags(st, 8)
        parts.append('tags=<1–3 个标签' + ('，优先用已有的：' + '、'.join(have) if have else '') + '；都不合适就起简短中文标签>')
    flags = ' '.join(f'--{k.replace("_", "-")} "…"' for k in want)
    return (f'还缺{"、".join(H.MISSING_LABEL[k] for k in want)}：请用 MCP 工具 set_meta（session={sid}）自己定：'
            + '；'.join(parts) + f'。没有 MCP 时：{hub_bin} meta --session {sid} {flags}。用户手动设过的不会被改。')


def _told_parts(told):
    """told 'has:iid:pid|m:category,tags#stop' -> ('has:iid:pid', {'category', 'tags'})."""
    base = (told or '').split('#')[0]
    key, _, m = base.partition('|m:')
    return key, set(x for x in m.split(',') if x)


def context_text(board, entry, st, hub_bin, sid=''):
    """(key, text) for the agent: key identifies what was said (told), text is '' when there is nothing to do."""
    from .. import hierarchy as H
    iid = entry.get('issue_id')
    i = next((x for x in board.get('issues') or [] if x['id'] == iid), None)
    if i is None:
        return '', ''
    from ..collab_views import label
    lab, space, title = label(i), i.get('space') or '', (i.get('title') or '')[:40] or '未命名'
    pid = i.get('project_id')
    miss = [k for k in H.missing(st, iid, pid) if k != 'requirement']
    mkey = ('|m:' + ','.join(miss)) if miss else ''
    ask = meta_ask(st, sid, miss, hub_bin)
    if pid:
        p = next((x for x in board.get('projects') or [] if x['id'] == pid), {})
        pname = p.get('title') or '未命名需求'
        text = (f'[Agent Hub] 你的任务 {lab}「{title}」现在归在需求「{pname}」'
                f'（{(i.get("membership") or {}).get("evidence") or "看板"}）。每轮结束前用 MCP 工具'
                f' set_status 写一句中文进度和 progress（如 "60" 或 "3/5"）（session={sid}）。')
        return f'has:{iid}:{pid}{mkey}', text + ('\n' + ask if ask else '')
    reqs = [t for _, t, _ in CL.requirements_in_space(st, space, 6)] if space else []
    have = '本空间已有需求：' + '；'.join(f'「{t}」' for t in reqs) + '。' if reqs else '本空间还没有需求。'
    lines = [
        f'[Agent Hub] 你在看板上的任务是 {lab}「{title}」（空间 {space or "其他"}），还没有归到需求。',
        f'请你自己归类：调用 MCP 工具 link_requirement（服务 agent-hub），带上 session={sid}。{have}',
        '和你的工作对得上就传 requirement=<标题>；都不合适就传 new_requirement=<简短中文标题>，可加 theme=<大主题，如 前端>。',
        f'没有 MCP 时用命令：{hub_bin} claim --session {sid} --requirement "<标题>"（或 --new-requirement "<标题>" --theme "<大主题>"）。']
    if ask:
        lines.append(ask)
    lines.append(f'每轮结束前用 set_status 写一句中文进度，并带 progress = 当前完成进度（百分比如 "60"，或步数如 "3/5"）'
                 f'（命令：{hub_bin} status --session {sid} --text "…" --progress 60）。')
    return f'need:{iid}{mkey}', '\n'.join(lines)


def hook_context(st, row):
    sid = row['session']
    board, e = _board_with(st, sid)
    if not e:
        return _unknown_note(st, row, stop=False)
    key, text = context_text(board, e, st, os.path.join(C.REPO_DIR, 'bin', 'hub'), sid)
    told_raw = row.get('told') or ''
    told = told_raw.split('#')[0]
    if not key or key == told:
        return ''
    k_base, k_miss = _told_parts(key)
    t_base, t_miss = _told_parts(told)
    stop = '#stop' if '#stop' in told_raw else ''
    if k_base == t_base and k_miss <= t_miss:
        CL.set_told(st, sid, key + stop)        # something got filled in: nothing new to ask
        return ''
    CL.set_told(st, sid, key + stop)
    if k_base.startswith('has:') and not k_miss and not told.startswith(('has:', 'need:')):
        return ''                              # filed from the start and nothing missing: nothing to do
    return text


def hooks_post(m, body):
    _need_caller('hook')
    st = W.get_store()
    try:
        row = CL.record_beat(st, body)
    except ValueError as e:
        raise W.WriteError(400, str(e))
    ctx = ''
    if row.get('event') in CONTEXT_EVENTS and time.time() - float(row.get('ts') or 0) < 60:
        try:
            ctx = hook_context(st, row)
        except Exception as ex:
            from ..hooks import log
            log(f'context failed: {type(ex).__name__}: {ex}')
    block = ''
    if row.get('event') == 'Stop' and row.get('agent') in ('claude', 'codex') and not body.get('stop_active'):
        try:
            block = stop_nudge(st, row)
        except Exception as ex:
            from ..hooks import log
            log(f'stop nudge failed: {type(ex).__name__}: {ex}')
    return {'context': ctx, 'state': row.get('state'), **({'block': block} if block else {})}


def _unknown_note(st, row, stop):
    """A session the board has not shown yet (a brand-new Codex / headless run) is unfiled by definition unless it
    already claimed a requirement: ask it once to file itself; claims are kept per session and the board applies them
    when it picks the session up (found in the real Codex run, 2026-12-20)."""
    sid = row['session']
    c = CL.claims(st).get(CL.norm_session(sid)) or {}
    if c.get('project_id'):
        return ''
    told = row.get('told') or ''
    mark = '#stop' if stop else 'new'
    if mark in told:
        return ''
    CL.set_told(st, sid, (told + '#stop') if stop else ('new' + ('#stop' if '#stop' in told else '')))
    hub_bin = os.path.join(C.REPO_DIR, 'bin', 'hub')
    text = (f'[Agent Hub] 这个对话还没有归到需求（session={sid}）。请用 MCP 工具 link_requirement 自己归类'
            f'（传 new_requirement=<简短中文标题>，可加 theme=<大主题>；或命令 {hub_bin} claim --session {sid} '
            '--new-requirement "<标题>" --theme "<大主题>"），再用 set_status 写一句进度。')
    return text + ('做完后最后一条消息仍是你给用户的回答（原样重复），不要提这些。' if stop else '')


def stop_nudge(st, row):
    """Once per session (the '#stop' mark in told): a Claude Code session about to finish whose task still lacks a
    requirement, category, priority or tags is asked, in one short message, to fill in exactly those first (Stop hook
    'block' = one more step; stop_hook_active stops any loop). '' when nothing is missing."""
    from .. import hierarchy as H
    told = row.get('told') or ''
    if '#stop' in told:
        return ''
    sid = row['session']
    board, e = _board_with(st, sid)
    i = next((x for x in (board or {}).get('issues') or [] if x['id'] == e.get('issue_id')), None) if e else None
    if not i:
        return _unknown_note(st, row, stop=True)
    c = CL.claims(st).get(CL.norm_session(sid)) or {}
    pid = i.get('project_id') or c.get('project_id')   # filed itself already (the board may not show it yet)
    miss = H.missing(st, i['id'], pid)
    if not miss:
        return ''
    CL.set_told(st, sid, told + '#stop')
    hub_bin = os.path.join(C.REPO_DIR, 'bin', 'hub')
    asks = []
    if 'requirement' in miss:
        asks.append(f'用 link_requirement 归到需求（或 {hub_bin} claim --session {sid} --new-requirement "<简短中文标题>"'
                    ' --theme "<大主题>"，有合适的已有需求就用 --requirement "<标题>"）')
    rest = [k for k in miss if k != 'requirement']
    if rest:
        asks.append(f'用 set_meta 定{"、".join(H.MISSING_LABEL[k] for k in rest)}（或 {hub_bin} meta --session {sid} '
                    + ' '.join(f'--{k.replace("_", "-")} "…"' for k in rest) + '；标签优先用已有的）')
    return (f'[Agent Hub] 结束前请补上这个任务还缺的{"、".join(H.MISSING_LABEL[k] for k in miss)}（session={sid}）：'
            + '；'.join(asks) + '。做完后最后一条消息仍是你给用户的回答（原样重复），不要提这些。')


# ---------------------------------------------------------------- claims

def claims_get(m, q):
    st = W.get_store()
    return {'claims': [CL.claim_json(st, c) for c in CL.claims(st).values()]}


def claims_post(m, body):
    _need_caller(*CALLERS)
    st = W.get_store()
    sid = _session(body)
    c = _wrap(lambda: CL.claim(st, sid, issue=body.get('issue'), requirement=body.get('requirement'),
                               new_requirement=body.get('new_requirement'), theme=body.get('theme'),
                               agent=body.get('agent') or '', force=bool(body.get('force'))))
    return {'claim': c}


def status_post(m, body):
    _need_caller(*CALLERS)
    st = W.get_store()
    sid = _session(body)
    return {'claim': _wrap(lambda: CL.set_status(st, sid, body.get('text') or '', body.get('state') or None,
                                                 agent=body.get('agent') or '', progress=body.get('progress')))}


def meta_post(m, body):
    _need_caller(*CALLERS)
    st = W.get_store()
    sid = CL.norm_session(str(body.get('session') or ''))
    if not sid and not body.get('task'):
        raise W.WriteError(400, '缺少 session（哪个对话）或 task')
    return {'meta': _wrap(lambda: CL.set_meta(st, sid, task=body.get('task'), category=body.get('category'),
                                              priority=body.get('priority'), tags=body.get('tags'),
                                              title=body.get('title'),
                                              requirement_title=body.get('requirement_title')))}


def release_post(m, body):
    _need_caller(*CALLERS)
    return CL.release(W.get_store(), _session(body))


READ = [(r'^/api/v2/claims$', claims_get)]
WRITE = [('POST', r'^/api/v2/hooks$', hooks_post),
         ('POST', r'^/api/v2/claims$', claims_post),
         ('POST', r'^/api/v2/claims/status$', status_post),
         ('POST', r'^/api/v2/claims/release$', release_post),
         ('POST', r'^/api/v2/claims/meta$', meta_post)]
