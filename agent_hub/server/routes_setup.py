"""Setup check routes (agent_hub.setup_check; docs/api-v3.md § Setup check). Loaded by agent_hub.server.plugins.

  GET  /api/v2/setup[?fresh=1]         every agent's hooks / MCP / CLI rows and the hub's own; fresh=1 = "Check again"
  POST /api/v2/setup/install           {agent, dry_run?: true} the installer's dry run (files it would change);
                                       {agent, dry_run: false} runs it. Nothing is written without dry_run false.
"""
from __future__ import annotations

from .. import setup_check as SC
from ..i18n import tr
from .writes import WriteError


def get_setup(m, q):
    from .writes import cfg, get_store
    fresh = ((q or {}).get('fresh') or [''])[0] in ('1', 'true')
    return SC.status(cfg(), get_store(), fresh=fresh)


def install(m, body):
    agent = body.get('agent')
    dry = body.get('dry_run', True)
    if not isinstance(dry, bool):
        raise WriteError(400, tr('dry_run can only be true / false'))
    try:
        if dry:
            return SC.plan(agent)
        from .writes import cfg
        return SC.apply(agent, cfg=cfg())
    except SC.SetupError as e:
        raise WriteError(e.status, e.message)


READ = [(r'^/api/v2/setup$', get_setup)]
WRITE = [('POST', r'^/api/v2/setup/install$', install)]
