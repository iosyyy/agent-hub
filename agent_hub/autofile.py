"""The hub files a task itself when its agent did not.

At the end of a turn an agent whose task is still Unsorted is asked once to file it (the Stop nudge,
agent_hub.server.routes_collab.stop_nudge; hook_beat.nudged_at records when). Some agents ignore that ask. When the
task is still Unsorted WAIT_S after the ask, or the conversation has ended, the hub files it from the inbox AI's
suggestion (agent_hub.inbox_ai): "put it in requirement X" or "new requirement <name>" with confidence high. Nothing
else is applied: no suggestion, a lower confidence, archive or keep leave the task where it is.

  never overrides  a requirement or category the user set by hand (a manual lock, a hand-set project), a requirement
                   the agent declared itself (a claim), a task the user archived, a task whose filing was undone
  undo             from the panel (POST /api/v2/inbox/autofile/undo): the task goes back to Unsorted and is never
                   filed by the hub again
  marking          membership {source: 'ai', evidence: "Filed by AI: <reason>", filed_at}; an 'ai_filed' event in
                   the task's activity
  AI pass          a due task without any suggestion starts one inbox AI pass in the background, at most once per
                   CLASSIFY_EVERY_S (the same capped `claude -p` call as the inbox's "AI sort" button)

State: config_kv 'inbox.autofile' = {filed: {issue id: {project_id, reason, at, new}}, undone: {issue id: at},
classify_at}. The board applies `filed` at every build (apply), after the agents' own claims.
"""
from __future__ import annotations

import time

from .i18n import N_, punct, tr

KEY = 'inbox.autofile'
WAIT_S = 600
CLASSIFY_EVERY_S = 3600
GOOD = ('high',)
EVIDENCE = N_('Filed by AI')


def state(store):
    s = store.kv_get(KEY, {}) or {}
    if not isinstance(s, dict):
        s = {}
    s.setdefault('filed', {})
    s.setdefault('undone', {})
    return s


def evidence(reason):
    return tr(EVIDENCE) + (punct('colon') + reason if reason else '')


def apply(g, store):
    """Put the tasks the hub filed into their requirement (in place on the grouping result), unless the user or the
    agent placed them since."""
    try:
        s = state(store)
    except Exception:
        return
    for iid, f in (s.get('filed') or {}).items():
        it = g['issues'].get(iid)
        pid = (f or {}).get('project_id')
        if it is None or not pid or iid in s['undone']:
            continue
        m = it.get('membership') or {}
        if it.get('project_id') or m.get('locked') or m.get('source') in ('manual', 'agent'):
            continue
        it['project_id'] = pid
        it['membership'] = {'source': 'ai', 'evidence': evidence(f.get('reason') or ''), 'locked': False,
                            'filed_at': float(f.get('at') or 0)}


def _beats(store):
    from . import collab as CL
    try:
        return CL.beats(store)
    except Exception:
        return {}


def due(store, board, now=None):
    """Unsorted tasks whose agent was asked to file them WAIT_S ago (or whose conversation has ended since)."""
    now = now or time.time()
    s = state(store)
    bs = _beats(store)
    out = []
    for i in board.get('issues') or []:
        m = i.get('membership') or {}
        if (i.get('project_id') or i.get('archived') or m.get('locked') or m.get('source') in ('manual', 'agent')
                or i['id'] in s['undone'] or i['id'] in s['filed']):
            continue
        for w in i.get('workspaces') or []:
            b = bs.get(w.get('native_id') or '')
            at = float((b or {}).get('nudged_at') or 0)
            if not at:
                continue
            ended = (b or {}).get('state') == 'done' or w.get('state') in ('done', 'archived')
            if ended or now - at >= WAIT_S:
                out.append(i)
                break
    return out


def suggestion(store, iid):
    """The inbox AI's answer for the task when it may be applied: (action, project id or '', new title or '',
    reason), else None."""
    from . import inbox_ai
    a = (inbox_ai.state(store).get('items') or {}).get(iid)
    if not isinstance(a, dict) or a.get('confidence') not in GOOD:
        return None
    if a.get('action') == 'project' and a.get('project_id'):
        return 'project', a['project_id'], '', a.get('reason') or ''
    if a.get('action') == 'new' and (a.get('new_title') or '').strip():
        return 'new', '', a['new_title'].strip(), a.get('reason') or ''
    return None


def _project_for(store, action, pid, title, space):
    from . import collab as CL
    from .store import Missing
    if action == 'project':
        r = store.db.execute('SELECT id, archived FROM project WHERE id=?', (pid,)).fetchone()
        return (pid, False) if r and not r['archived'] else (None, False)
    try:
        return CL.resolve_project(store, title, space), False     # the same title already exists: reuse it
    except Missing:
        pid = store.create_project(title)
        store.db.execute('UPDATE project SET evidence=? WHERE id=?', (tr('created by AI'), pid))
        return pid, True


def tick(store, board, cfg=None, binary=None, now=None, start=None):
    """File every due task that has a good suggestion; start an AI pass for due tasks that have none (rate-limited).
    Returns the ids filed."""
    now = now or time.time()
    items = due(store, board, now)
    if not items:
        return []
    s = state(store)
    filed, missing = [], []
    for i in items:
        sg = suggestion(store, i['id'])
        if sg is None:
            from . import inbox_ai
            if i['id'] not in (inbox_ai.state(store).get('items') or {}):
                missing.append(i['id'])
            continue
        action, pid, title, reason = sg
        pid, new = _project_for(store, action, pid, title, i.get('space') or '')
        if not pid:
            continue
        s['filed'][i['id']] = {'project_id': pid, 'reason': reason[:60], 'at': now, 'new': new}
        label = f"{i['space']}-{i['seq']}" if i.get('space') and i.get('seq') is not None else i['id']
        store.add_event('ai_filed', 'issue:' + i['id'],
                        tr('{lab} filed by AI under "{name}"', lab=label, name=_project_title(store, pid)),
                        dedupe=f"ai_filed|{i['id']}", ts=now, data={'detail': _project_title(store, pid)})
        filed.append(i['id'])
    if missing and now - float(s.get('classify_at') or 0) >= CLASSIFY_EVERY_S and binary:
        s['classify_at'] = now
        from . import inbox_ai
        try:
            (start or inbox_ai.start)(store, board, cfg or {}, binary)
        except Exception:
            pass
    store.kv_set(KEY, s)
    if filed:
        store._bump()
    return filed


def _project_title(store, pid):
    r = store.db.execute('SELECT title, title_manual FROM project WHERE id=?', (pid,)).fetchone()
    return ((r['title_manual'] or r['title']) if r else '') or pid


def undo(store, iid, now=None):
    """Back to Unsorted, and never filed by the hub again. Returns True when there was something to undo."""
    s = state(store)
    had = s['filed'].pop(iid, None) is not None
    s['undone'][iid] = now or time.time()
    store.kv_set(KEY, s)
    store._bump()
    return had
