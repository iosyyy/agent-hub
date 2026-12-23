"""Track I routes (docs/api-v3.md § I): repo settings, processes, dev server, open, workspace rename / pin / archive,
duplicate, delete, new session, settings and slash commands. Loaded by agent_hub.server.plugins.

DELETE /api/v2/workspaces/<wid> takes confirm / force from the JSON body or the query (?confirm=1&force=1; app.py copies a
DELETE query into missing body keys).
"""
from __future__ import annotations

from .. import dispatch as D
from .. import executors as E
from .. import handover as HO
from .. import rework as RW
from .. import settings as S
from .. import workspace_ops as WO
from ..i18n import tr
from .writes import WriteError, rework_flag

WID = r'(w_[A-Za-z0-9_.-]+)'
ID = r'([A-Za-z0-9_.-]+)'


def _call(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except WriteError:
        raise
    except (WO.WorkspaceError, S.SettingsError, D.DispatchError, E.ExecutorError) as e:
        raise WriteError(int(getattr(e, 'status', 400) or 400), e.message)


def _q(q, key, default=None):
    v = (q or {}).get(key)
    return v[0] if isinstance(v, list) and v else (v if isinstance(v, str) else default)


def _flag(v):
    return v in (True, 1, '1', 'true', 'yes')


def _text(body, key='text', required=True, max_len=20000):
    v = body.get(key)
    if v is None and not required:
        return None
    if not isinstance(v, str) or not v.strip():
        raise WriteError(400, tr('The message cannot be empty'))
    if len(v) > max_len:
        raise WriteError(400, tr('The message is too long (at most {max_len} characters)', max_len=max_len))
    return v


# ---------------------------------------------------------------- reads

def get_repo(m, q):
    return _call(S.repo_get, m.group(1))


def get_processes(m, q):
    return {'processes': _call(WO.run_processes, m.group(1), tail=int(_q(q, 'tail', 20) or 20))}


def get_process_log(m, q):
    try:
        tail = int(_q(q, 'tail', 200) or 200)
    except ValueError:
        raise WriteError(400, tr('tail must be a number'))
    return _call(WO.process_log, m.group(1), tail=tail)


def get_dev(m, q):
    def go():
        cfg = WO._cfg()
        ws = WO.resolve(m.group(1), cfg)
        return {'dev': WO.dev_state(WO._store(cfg), ws['wid'])}
    return _call(go)


def get_settings(m, q):
    out = _call(S.get)
    from .writes import get_store
    checks = E.last_checks(get_store())
    target = out.get('settings', out) if isinstance(out, dict) else {}
    for e in target.get('executors') or []:
        if e.get('name') in checks:
            e['last_check'] = checks[e['name']]
    return out


def check_executor(m, body):
    from .writes import cfg, get_store, invalidate
    res = _call(E.check, cfg(), get_store(), m.group(1))
    invalidate()                                   # the tier's Unavailable mark may have changed
    return {'check': res}


def get_slash_commands(m, q):
    def go():
        cfg = WO._cfg()
        dirs = []
        repo = _q(q, 'repo')
        if repo:
            r = S.repo_get(repo, cfg)
            if r.get('path'):
                dirs.append(r['path'])
        wid = _q(q, 'wid')
        if wid:
            ws = WO.resolve(wid, cfg)
            if ws.get('dir'):
                dirs.append(ws['dir'])
        return {'executor': m.group(1), 'commands': E.slash_commands(m.group(1), repo_dirs=dirs)}
    return _call(go)


# ---------------------------------------------------------------- writes

def patch_repo(m, body):
    return {'repo': _call(S.repo_patch, m.group(1), body)}


def patch_settings(m, body):
    return {'settings': _call(S.patch, body)}


def dev_start(m, body):
    return _call(WO.dev_start, m.group(1))


def dev_stop(m, body):
    return _call(WO.dev_stop, m.group(1))


def open_workspace(m, body):
    app = body.get('app')
    if app not in ('editor', 'terminal', 'finder'):
        raise WriteError(400, tr('app can only be editor / terminal / finder'))
    return _call(WO.open_in, m.group(1), app)


def patch_workspace(m, body):
    return _call(WO.patch_workspace, m.group(1), body)


def duplicate_workspace(m, body):
    return _call(WO.duplicate, m.group(1))


def get_handover(m, q):
    from .writes import get_board
    return _call(HO.preview, m.group(1), board=get_board)


def post_handover(m, body):
    from .writes import get_board
    budget = body.get('budget_usd')
    if not isinstance(body.get('profile'), str) or not body['profile']:
        raise WriteError(400, tr('Choose the agent that takes over'))
    return _call(HO.hand_over, m.group(1), body['profile'], budget_usd=budget, board=get_board,
                 permission_mode=body.get('permission_mode') or None, note=_text(body, 'note', required=False),
                 rework=rework_flag(body))


def post_rework(m, body):
    return {'run': _call(RW.set_on, m.group(1), rework_flag(body, 'on', required=True))}


def post_rework_send(m, body):
    return {'run': _call(RW.send_now, m.group(1))}


def delete_workspace(m, body):
    return _call(WO.delete_workspace, m.group(1), confirm=_flag(body.get('confirm')), force=_flag(body.get('force')))


def new_session(m, body):
    text = _text(body)
    images = body.get('images')
    if images is not None and not isinstance(images, list):
        raise WriteError(400, tr('images must be a list of image paths'))
    return {'run': _call(D.new_session, m.group(1), text, images=images)}


READ = [
    (r'^/api/v2/repos/' + ID + r'$', get_repo),
    (r'^/api/v2/runs/' + ID + r'/processes$', get_processes),
    (r'^/api/v2/processes/' + ID + r'/log$', get_process_log),
    (r'^/api/v2/workspaces/' + WID + r'/dev$', get_dev),
    (r'^/api/v2/workspaces/' + WID + r'/handover$', get_handover),
    (r'^/api/v2/settings$', get_settings),
    (r'^/api/v2/agents/' + ID + r'/slash-commands$', get_slash_commands),
]

WRITE = [
    ('PATCH', r'^/api/v2/repos/' + ID + r'$', patch_repo),
    ('PATCH', r'^/api/v2/settings$', patch_settings),
    ('POST', r'^/api/v2/workspaces/' + WID + r'/dev/start$', dev_start),
    ('POST', r'^/api/v2/workspaces/' + WID + r'/dev/stop$', dev_stop),
    ('POST', r'^/api/v2/workspaces/' + WID + r'/open$', open_workspace),
    ('PATCH', r'^/api/v2/workspaces/' + WID + r'$', patch_workspace),
    ('DELETE', r'^/api/v2/workspaces/' + WID + r'$', delete_workspace),
    ('POST', r'^/api/v2/workspaces/' + WID + r'/duplicate$', duplicate_workspace),
    ('POST', r'^/api/v2/workspaces/' + WID + r'/handover$', post_handover),
    ('POST', r'^/api/v2/runs/' + ID + r'/new-session$', new_session),
    ('POST', r'^/api/v2/runs/' + ID + r'/rework$', post_rework),
    ('POST', r'^/api/v2/runs/' + ID + r'/rework/send$', post_rework_send),
    ('POST', r'^/api/v2/executors/' + ID + r'/check$', check_executor),
]
