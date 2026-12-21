"""Spaces setting (agent_hub.spaces): which repos make which project (e.g. SHOP / HUB …).

  GET /api/v2/settings/spaces  -> {spaces: [{key, name, color, repos}], auto: [{key, name, repo, color}],
                                   misc: {key, name, color}, defaults: [...], is_default}
  PUT /api/v2/settings/spaces  {spaces: [{key, name, color?, repos: [globs]}]} -> {ok, spaces}
       written to <data>/config.json; the next board build moves tasks (a moved task keeps its old number as an alias).
"""
from __future__ import annotations

from .. import spaces as SP
from . import writes as W
from ..i18n import tr


def spaces_get(m, q):
    c = W.cfg()
    return SP.settings_json(c, W.get_store(c))


def spaces_put(m, body):
    if 'spaces' not in body:
        raise W.WriteError(400, tr('spaces (the project list) is missing'))
    try:
        clean = SP.write_settings(W.cfg(), body['spaces'])
    except ValueError as e:
        raise W.WriteError(400, str(e)) from None
    c = W.cfg()
    st = W.get_store(c)
    st._bump()                       # the board's cache and the search index rebuild with the new mapping
    W.invalidate()
    return {'spaces': clean}


READ = [(r'^/api/v2/settings/spaces$', spaces_get)]
WRITE = [('PUT', r'^/api/v2/settings/spaces$', spaces_put)]
