"""§ G routes (docs/api-v3.md): git status, diff, review comments, review/send, commit / push / rebase / target /
PR for any board workspace, plus image uploads.

A workspace id (`w_…`) resolves to a git checkout: the hub run's worktree, or the session's cwd when it is inside a
checkout (a directory outside any checkout is refused with 400). Push and PR calls happen only on these POSTs, i.e.
the user's click; merge is refused while `dispatch.never_merge` is true.
"""
from __future__ import annotations

import os
import threading
import time

from .. import board as B
from .. import gitops as G
from .. import review as RV
from .. import uploads as UP
from ..discover import _util as U
from ..i18n import N_, tr
from ..store import Missing
from . import writes as W
from .writes import WriteError

WS = r'(w_[^/]+)'
NEVER_MERGE_MSG = N_('By your rules, PRs are not merged')
TARGET_KEY = 'git_target:'
MAX_EXTRA = 5000
SEND_BUSY = N_('Still sending')


def _send_lock(wid):
    """Held across "send -> mark sent" so a double click cannot send the same comments twice."""
    return G.busy('send:' + wid, msg=tr(SEND_BUSY))
DISCOVER_TTL = 60.0


# ---------------------------------------------------------------- workspace -> git dir

def board():
    return W.get_board()


_disc = {'at': 0.0, 'map': {}}
_disc_lock = threading.Lock()


def discover_cwd(wid):
    """cwd of a discovered session (the board's workspace JSON carries worktree but not cwd). Cached briefly."""
    with _disc_lock:
        if time.time() - _disc['at'] > DISCOVER_TTL:
            from .. import grouping
            from ..discover import discover_all
            records, _ = discover_all(W.cfg())
            _disc['map'] = {'w_' + grouping.short_id(r): (r.cwd or r.worktree) for r in records}
            _disc['at'] = time.time()
        return _disc['map'].get(wid)


def _find(wid):
    b = board() or {}
    for issue in b.get('issues') or []:
        for w in issue.get('workspaces') or []:
            if w.get('id') == wid:
                return w, issue
    for w in b.get('workspaces') or []:
        if isinstance(w, dict) and w.get('id') == wid:
            return w, None
    raise WriteError(404, tr('No such workspace: {wid}', wid=wid))


def _ctx(wid):
    ws, issue = _find(wid)
    run = ws.get('run') if isinstance(ws.get('run'), dict) else None
    cands = [ws.get('worktree'), ws.get('cwd'), (run or {}).get('worktree')]
    cands = [c for c in cands if isinstance(c, str) and c]
    if not cands:
        c = discover_cwd(wid)
        if c:
            cands = [c]
    if not cands:
        raise WriteError(400, tr('This workspace has no recorded directory; git operations are not possible'))
    err = None
    for c in cands:
        try:
            return {'wid': wid, 'ws': ws, 'issue': issue, 'run': run, 'dir': G.repo_root(c)}
        except G.GitOpError as e:
            err = e
    raise WriteError(err.status, err.msg)


def _stored_target(ctx):
    v = W.get_store().kv_get(TARGET_KEY + ctx['wid'])
    if v:
        return v
    return (ctx['run'] or {}).get('base') or None


def _base(ctx):
    return G.resolve_base(ctx['dir'], _stored_target(ctx))


def _never_merge():
    return bool((W.cfg().get('dispatch') or {}).get('never_merge', True))


def handles(fn):
    """GitOpError / UploadError / Missing / ValueError -> WriteError with the same Chinese message."""
    def wrap(m, arg):
        try:
            return fn(m, arg)
        except (G.GitOpError, UP.UploadError) as e:
            raise WriteError(e.status, e.msg)
        except Missing as e:
            raise WriteError(404, str(e))
        except ValueError as e:
            raise WriteError(400, str(e))
    wrap.__name__ = fn.__name__
    return wrap


def _send_to_run(run_id, text):
    disp = B.dispatch_module()
    if disp is None or not hasattr(disp, 'message'):
        raise WriteError(501, tr("The dispatch module is not installed; can't message this run"))
    try:
        return disp.message(run_id, text)
    except WriteError:
        raise
    except Exception as e:
        st = getattr(e, 'status', None)
        msg = str(e) or type(e).__name__
        if isinstance(st, int) and 400 <= st < 600:
            raise WriteError(st, msg)
        if isinstance(e, ValueError):
            raise WriteError(400, msg)
        if isinstance(e, LookupError):
            raise WriteError(404, msg)
        raise WriteError(500, tr("Couldn't send to the run: {v0}", v0=msg))


def _deliver(ctx, text):
    """Hub run: dispatch.message; any other session: the text to paste into Claude / Codex."""
    rid = (ctx['run'] or {}).get('id')
    if rid:
        return {'via': 'run', 'run': _send_to_run(rid, text), 'text': text}
    return {'via': 'copy', 'text': text}


def _extra(body, key='extra'):
    v = body.get(key)
    if v is None:
        return None
    if not isinstance(v, str):
        raise WriteError(400, tr('{key} must be text', key=key))
    if len(v) > MAX_EXTRA:
        raise WriteError(400, tr('{key} is too long (at most {MAX_EXTRA} characters)', key=key, MAX_EXTRA=MAX_EXTRA))
    return v.strip() or None


# ---------------------------------------------------------------- reads

@handles
def get_git(m, q):
    ctx = _ctx(m.group(1))
    st = G.status(ctx['dir'], _stored_target(ctx))
    st['workspace'] = ctx['wid']
    if ctx['ws'].get('repo'):
        st['repo'] = ctx['ws']['repo']
    st['merge_blocked'] = tr(NEVER_MERGE_MSG) if _never_merge() else tr("The board doesn't merge. Merge on GitHub")
    return st


@handles
def get_diff(m, q):
    ctx = _ctx(m.group(1))
    base, ref = _base(ctx)
    f = (q.get('file') or [None])[0]
    if f is not None:
        try:
            context = int((q.get('context') or ['3'])[0])
        except ValueError:
            context = 3
        return G.diff_file(ctx['dir'], ref, f, context)
    return {'base': base, 'base_ref': ref, 'files': G.diff_files(ctx['dir'], ref)}


@handles
def get_comments(m, q):
    return {'comments': RV.list_comments(W.get_store(), m.group(1))}


@handles
def get_pr_comments(m, q):
    ctx = _ctx(m.group(1))
    branch = G.current_branch(ctx['dir'])
    pr = G.pr_for_branch(ctx['dir'], branch) if branch else None
    if not pr:
        raise WriteError(404, tr('This branch has no PR yet'))
    return {'pr': {'url': pr['url'], 'number': pr['number']}, 'comments': G.pr_comments(ctx['dir'], pr['number'])}


# ---------------------------------------------------------------- comments and review

@handles
def add_comment(m, body):
    ctx = _ctx(m.group(1))
    path, line, side, text = RV.validate(body)
    G.safe_rel(ctx['dir'], path)
    try:
        _, ref = _base(ctx)
    except G.GitOpError:
        ref = None
    quote = G.line_text(ctx['dir'], ref, path, line, side) if (ref or side == 'new') else ''
    return {'comment': RV.add(W.get_store(), ctx['wid'], path, line, side, text, quote=quote)}


@handles
def delete_comment(m, body):
    RV.delete(W.get_store(), m.group(1), m.group(2))
    return {'deleted': m.group(2)}


@handles
def review_send(m, body):
    ctx = _ctx(m.group(1))
    extra = _extra(body)
    st = W.get_store()
    with _send_lock(ctx['wid']):
        pending = RV.list_comments(st, ctx['wid'], unsent_only=True)
        if not pending and not extra:
            raise WriteError(400, tr('No unsent review comments'))
        text = RV.compose(pending, extra)
        out = _deliver(ctx, text)
        RV.mark_sent(st, [c['id'] for c in pending])
    return {**out, 'sent': len(pending)}


# ---------------------------------------------------------------- git actions

@handles
def git_commit(m, body):
    ctx = _ctx(m.group(1))
    return G.commit(ctx['dir'], body.get('message'))


@handles
def git_push(m, body):
    ctx = _ctx(m.group(1))
    base, _ = _base(ctx)
    res = G.push(ctx['dir'], base)
    G.forget_pr(ctx['dir'])
    return res


@handles
def git_rebase(m, body):
    ctx = _ctx(m.group(1))
    onto = body.get('onto')
    if onto is not None:
        if not isinstance(onto, str):
            raise WriteError(400, tr('onto must be a branch name'))
        name, ref = G.check_target(ctx['dir'], onto)
    else:
        name, ref = _base(ctx)
    return G.rebase(ctx['dir'], name, ref)


@handles
def git_rebase_abort(m, body):
    ctx = _ctx(m.group(1))
    return G.rebase_abort(ctx['dir'])


@handles
def git_resolve_with_agent(m, body):
    ctx = _ctx(m.group(1))
    d = ctx['dir']
    with _send_lock(ctx['wid']):
        if not G.rebase_in_progress(d):
            raise WriteError(409, tr('No rebase in progress'))
        cs = G.conflicts(d)
        try:
            base, _ = _base(ctx)
        except G.GitOpError:
            base = tr('the target branch')
        text = '\n'.join([tr('Resolve the rebase conflicts: the current branch is being rebased onto {base}, and these {n_cs} files conflict:', base=base, n_cs=len(cs)), '']
                         + [f'- {p}' for p in cs]
                         + ['', tr('Resolve the conflicts one by one, git add, then git rebase --continue until the rebase is done; do not push.')]) + '\n'
        return {**_deliver(ctx, text), 'conflicts': cs}


@handles
def git_target(m, body):
    ctx = _ctx(m.group(1))
    base = body.get('base')
    if not isinstance(base, str) or not base.strip():
        raise WriteError(400, tr('The target branch (base) is missing'))
    name, ref = G.check_target(ctx['dir'], base)
    W.get_store().kv_set(TARGET_KEY + ctx['wid'], name)
    G.forget_pr(ctx['dir'])
    return {'base': name, 'base_ref': ref}


def _pr_text(ctx, base_ref):
    issue_title = ((ctx['issue'] or {}).get('title') or '').strip()
    title = issue_title or (ctx['ws'].get('title') or '').strip() or (G.current_branch(ctx['dir']) or '')
    report = ((ctx['run'] or {}).get('last_text') or ctx['ws'].get('report') or '').strip()
    log = G.log_oneline(ctx['dir'], base_ref)
    parts = []
    if issue_title:
        parts += [tr('## Task'), issue_title, '']
    if report:
        parts += [tr('## Latest report'), report, '']
    parts += [tr('## Commits'), '```', log or tr('(no new commits)'), '```']
    return title[:200], '\n'.join(parts) + '\n'


def _str_field(body, key, max_len):
    v = body.get(key)
    if v is None:
        return None
    if not isinstance(v, str):
        raise WriteError(400, tr('{key} must be text', key=key))
    v = v.strip()
    if len(v) > max_len:
        raise WriteError(400, tr('{key} is too long (at most {max_len} characters)', key=key, max_len=max_len))
    return v or None


@handles
def git_pr_create(m, body):
    if body.get('draft', True) is not True:
        raise WriteError(400, tr('The board only creates draft PRs (draft: true)'))
    title = _str_field(body, 'title', 200)
    text = _str_field(body, 'body', 60000)
    ctx = _ctx(m.group(1))
    d = ctx['dir']
    if not G.gh_bin():
        raise WriteError(501, tr('GitHub CLI (gh) is not installed'))
    base, ref = _base(ctx)
    with G.busy(d):                 # check existing PR -> push -> gh pr create, one at a time per directory
        branch = G.current_branch(d)
        if not branch:
            raise WriteError(400, tr("Not on a branch (detached HEAD); can't create a PR"))
        existing = G.pr_for_branch(d, branch, ttl=0)
        if existing and existing.get('state') == 'OPEN':
            raise WriteError(409, tr('This branch already has a PR: {v0}', v0=existing.get('url')))
        G.push(d, base)
        auto_title, auto_body = _pr_text(ctx, ref)
        pr = G.pr_create(d, base, branch, title or auto_title or branch, text or auto_body)
    if ctx['run']:
        from .. import run_prs
        run_prs.add(W.get_store(), ctx['run']['id'], pr.get('url'))
    return {'pr': pr}


@handles
def git_pr_update(m, body):
    title = _str_field(body, 'title', 200)
    text = _str_field(body, 'body', 60000)
    ctx = _ctx(m.group(1))
    d = ctx['dir']
    base, _ = _base(ctx)
    with G.busy(d):
        branch = G.current_branch(d)
        pr = G.pr_for_branch(d, branch, ttl=0) if branch else None
        if not pr or pr.get('state') != 'OPEN':
            raise WriteError(404, tr('This branch has no open PR'))
        pushed = G.push(d, base)
        G.pr_edit(d, pr['number'], title, text)
        return {'pr': G.pr_for_branch(d, branch, ttl=0) or pr, 'head': pushed['head']}


def git_merge(m, body):
    if _never_merge():
        raise WriteError(403, tr(NEVER_MERGE_MSG))
    raise WriteError(501, tr("The board doesn't merge. Merge on GitHub"))


# ---------------------------------------------------------------- uploads

def _uploads_root():
    return os.path.join(U.data_dir(W.cfg()), 'uploads')


@handles
def upload(m, body):
    return UP.save(_uploads_root(), body.get('name'), body.get('mime'), body.get('data_base64'))


def serve_upload(h, m, q):
    try:
        data, mime = UP.load(_uploads_root(), m.group(1))
    except UP.UploadError as e:
        return h.send_json({'ok': False, 'error': e.msg}, e.status)
    h.send_response(200)
    h.send_header('Content-Type', mime)
    h.send_header('Content-Length', str(len(data)))
    h.send_header('X-Content-Type-Options', 'nosniff')
    h.send_header('Content-Security-Policy', "default-src 'none'; sandbox")
    h.send_header('Content-Disposition', 'inline')
    h.end_headers()
    h._body(data)


READ = [
    (rf'^/api/v2/workspaces/{WS}/git$', get_git),
    (rf'^/api/v2/workspaces/{WS}/diff$', get_diff),
    (rf'^/api/v2/workspaces/{WS}/comments$', get_comments),
    (rf'^/api/v2/workspaces/{WS}/git/pr/comments$', get_pr_comments),
]
WRITE = [
    ('POST', rf'^/api/v2/workspaces/{WS}/comments$', add_comment),
    ('DELETE', rf'^/api/v2/workspaces/{WS}/comments/([^/]+)$', delete_comment),
    ('POST', rf'^/api/v2/workspaces/{WS}/review/send$', review_send),
    ('POST', rf'^/api/v2/workspaces/{WS}/git/commit$', git_commit),
    ('POST', rf'^/api/v2/workspaces/{WS}/git/push$', git_push),
    ('POST', rf'^/api/v2/workspaces/{WS}/git/rebase$', git_rebase),
    ('POST', rf'^/api/v2/workspaces/{WS}/git/rebase/abort$', git_rebase_abort),
    ('POST', rf'^/api/v2/workspaces/{WS}/git/resolve-with-agent$', git_resolve_with_agent),
    ('POST', rf'^/api/v2/workspaces/{WS}/git/target$', git_target),
    ('POST', rf'^/api/v2/workspaces/{WS}/git/pr$', git_pr_create),
    ('POST', rf'^/api/v2/workspaces/{WS}/git/pr/update$', git_pr_update),
    ('POST', rf'^/api/v2/workspaces/{WS}/git/merge$', git_merge),
    ('POST', r'^/api/v2/uploads$', upload),
]
STREAM = [
    (r'^/api/v2/uploads/(up_[^/]+)$', serve_upload),
]
