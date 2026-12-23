"""Split a requirement into tasks (agent_hub.plans; docs/api-v3.md)."""
from __future__ import annotations

from .. import plans as P
from ..i18n import tr
from . import writes as W
from .writes import WriteError

PLAN = r'(pl_[0-9A-Za-z_]+)'


def _call(fn, *a, **kw):
    return W._call(fn, *a, **kw)


def _reply(p):
    return {'plan': P.view(W.cfg(), W.get_store(), p)}


def get_plan(m, q):
    c, st = W.cfg(), W.get_store()
    p = P.of_project(st, m.group(1))
    return {'plan': P.view(c, st, p) if p else None}


def split(m, body):
    repos, goal, profile = body.get('repos'), body.get('goal'), body.get('profile')
    if not isinstance(repos, list) or not all(isinstance(r, str) for r in repos):
        raise WriteError(400, tr('repos must be a list of repo names'))
    if not isinstance(goal, str) or not isinstance(profile, str):
        raise WriteError(400, tr('goal and profile must be text'))
    return _reply(_call(P.split, W.cfg(), W.get_store(), W.get_board(), m.group(1), goal[:20000], repos, profile))


def act(fn):
    return lambda m, body: _reply(_call(fn, W.cfg(), W.get_store(), *m.groups()))


def patch(m, body):
    return _reply(_call(P.patch, W.cfg(), W.get_store(), m.group(1), body))


def pause(m, body):
    return _reply(_call(P.pause, W.cfg(), W.get_store(), m.group(1), body.get('on') is not False, stop=body.get('stop') is True))


def resume(m, body):
    usd = body.get('add_usd') or 0
    if isinstance(usd, bool) or not isinstance(usd, (int, float)) or usd < 0:
        raise WriteError(400, tr('add_usd must be a number'))
    return _reply(_call(P.resume, W.cfg(), W.get_store(), *m.groups(), add_usd=usd))


READ = [(r'^/api/v2/projects/([^/]+)/plan$', get_plan)]
WRITE = [
    ('POST', r'^/api/v2/projects/([^/]+)/plan$', split),
    ('PATCH', rf'^/api/v2/plans/{PLAN}$', patch),
    ('POST', rf'^/api/v2/plans/{PLAN}/start$', act(P.start)),
    ('POST', rf'^/api/v2/plans/{PLAN}/save$', act(P.save)),
    ('POST', rf'^/api/v2/plans/{PLAN}/drop$', act(P.drop)),
    ('POST', rf'^/api/v2/plans/{PLAN}/pause$', pause),
    ('POST', rf'^/api/v2/plans/{PLAN}/tasks/([^/]+)/skip$', act(P.skip)),
    ('POST', rf'^/api/v2/plans/{PLAN}/tasks/([^/]+)/resume$', resume),
]
