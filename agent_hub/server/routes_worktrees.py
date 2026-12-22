"""Worktrees page routes (docs/api-v3.md § I, agent_hub.worktrees): the list of every linked worktree, open one, and
the clean-up with its dry run. Loaded by agent_hub.server.plugins.
"""
from __future__ import annotations

from .. import worktrees as WT
from ..i18n import tr
from .writes import WriteError


def _call(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except WT.WorktreeError as e:
        raise WriteError(int(e.status or 400), e.message)


def _flag(q, key):
    v = (q or {}).get(key)
    v = v[0] if isinstance(v, list) and v else v
    return v in ('1', 'true', 'yes')


def get_worktrees(m, q):
    return _call(WT.listing, refresh=_flag(q, 'refresh'))


def open_worktree(m, body):
    if body.get('app') not in ('editor', 'terminal', 'finder'):
        raise WriteError(400, tr('app can only be editor / terminal / finder'))
    return _call(WT.open_in, body.get('path'), body['app'])


def cleanup_worktrees(m, body):
    dry = body.get('dry_run', True)
    confirm = body.get('confirm', False)
    if not isinstance(dry, bool) or not isinstance(confirm, bool):
        raise WriteError(400, tr('dry_run and confirm can only be true / false'))
    return _call(WT.cleanup, body.get('paths'), dry_run=dry, confirm=confirm)


READ = [
    (r'^/api/v2/worktrees$', get_worktrees),
]

WRITE = [
    ('POST', r'^/api/v2/worktrees/open$', open_worktree),
    ('POST', r'^/api/v2/worktrees/cleanup$', cleanup_worktrees),
]
