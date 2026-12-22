"""Agents report and declare their own work (docs/api-v3.md § M): hook heartbeats and claims.

  heartbeat   the latest Claude Code / Codex hook event of a session (table hook_beat, written by agent_hub.hooks
              through POST /api/v2/hooks or the spool). A fresh beat (< LIVE_S) decides the session's state on the
              board (running / waiting / idle) over what discovery infers; SessionEnd (done) holds until the
              transcript shows newer activity. The workspace then carries state_source "hook".
  claim       what a session says it works on (table agent_claim): a task (`issue_id`, given as HUB-1 or i_…), a
              requirement (`project_id`, an existing one or a new one), and its own one-line status (`text`,
              `state`). A claim beats inference; the user's own manual moves still beat a claim. Two live sessions
              cannot claim the same task (the second is refused, naming the holder) unless `force`.

Sessions are named by their native id: a Claude Code session uuid, a Claude Desktop local_… id, or a Codex thread
id ("desktop:" / "claude-cli:" / "codex:" prefixes are dropped). Store-only (no running hub needed); the board
applies both at build time (apply_beats before grouping, apply_claims after it, attach after the issues exist).
"""
from __future__ import annotations

import hashlib
import os
import re
import time

from .i18n import N_, tr
from .store import Missing

LIVE_S = 600                       # a beat or a self-reported state counts for 10 minutes
AGENTS = ('claude', 'codex', 'antigravity', 'gemini')
STOP_AGENTS = ('claude', 'codex', 'antigravity', 'gemini')   # agents whose end-of-turn hook can take one more step
STATES = ('running', 'waiting', 'idle', 'done')
MAX_TEXT = 300
MAX_TITLE = 120
PREFIXES = ('desktop:', 'claude-cli:', 'codex:', 'hub-run:', 'session:')
CLAIM_EVIDENCE = N_('declared by the agent')


class ClaimConflict(Exception):
    """The task is held by another live session. str(e) is Chinese and names the holder."""

    def __init__(self, msg, holder):
        super().__init__(msg)
        self.msg, self.holder = msg, holder


def norm_session(s):
    s = (s or '').strip()
    for p in PREFIXES:
        if s.startswith(p):
            return s[len(p):]
    return s


def env_session(env=None):
    """The session running this process: Claude Desktop (local_…), else Claude Code, else Codex. '' when none."""
    env = os.environ if env is None else env
    # The process's own Claude Code session first: a Desktop host id (local_…) is inherited by every `claude` started
    # from that conversation, so preferring it filed a child session's claim on its parent (found 2026-12-20). The
    # board maps a Desktop conversation's Claude Code id back to it (cli_ids).
    sid = (env.get('CLAUDE_CODE_SESSION_ID') or '').strip()
    if sid:
        return sid
    host = (env.get('CLAUDE_CODE_HOST_SESSION_ID') or '').strip()
    if host.startswith('local_'):
        return host
    return (env.get('CODEX_THREAD_ID') or '').strip()


def env_agent(env=None):
    env = os.environ if env is None else env
    if env.get('CODEX_THREAD_ID') and not env.get('CLAUDE_CODE_SESSION_ID'):
        return 'codex'
    return 'claude' if (env.get('CLAUDE_CODE_SESSION_ID') or env.get('CLAUDE_CODE_HOST_SESSION_ID')) else ''


def prompt_hash(text):
    return hashlib.sha256((text or '').encode('utf-8', 'replace')).hexdigest()[:16]


# ---------------------------------------------------------------- heartbeats

def record_beat(st, b, now=None):
    """Upsert one heartbeat. b: {session, agent, event, state?, needs?, cwd?, transcript?, model?, ts?, prompt_hash?,
    prompt_excerpt?, tool?}. The first prompt excerpt a session sent is kept (first_excerpt). A state of None keeps the previous one (events that say nothing about it)."""
    sid = norm_session(b.get('session'))
    if not sid:
        raise ValueError(tr('The heartbeat has no session'))
    agent = b.get('agent') if b.get('agent') in AGENTS else 'claude'
    ts = float(b.get('ts') or now or time.time())
    state = b.get('state') if b.get('state') in STATES else None
    with st.tx() as db:
        old = db.execute('SELECT * FROM hook_beat WHERE session=?', (sid,)).fetchone()
        if old and float(old['ts'] or 0) > ts:          # an older beat arriving late (the spool) never wins
            return dict(old)
        o = dict(old) if old else {}
        row = {'session': sid, 'agent': agent, 'event': str(b.get('event') or '')[:40],
               'state': state or o.get('state'), 'needs': (b.get('needs') or '')[:200] if state == 'waiting' else
               ('' if state else o.get('needs') or ''),
               'cwd': b.get('cwd') or o.get('cwd') or '', 'transcript': b.get('transcript') or o.get('transcript') or '',
               'model': b.get('model') or o.get('model') or '', 'ts': ts, 'first_ts': o.get('first_ts') or ts,
               'n': int(o.get('n') or 0) + 1,
               'prompt_hash': b.get('prompt_hash') or o.get('prompt_hash'),
               'prompt_excerpt': (b.get('prompt_excerpt') or o.get('prompt_excerpt') or '')[:200] or None,
               'first_excerpt': (o.get('first_excerpt') or b.get('prompt_excerpt') or '')[:200] or None,
               'tool': (str(b.get('tool') or '')[:60] or o.get('tool')) or None,
               'told': o.get('told'), 'nudged_at': o.get('nudged_at')}
        db.execute('INSERT OR REPLACE INTO hook_beat(session, agent, event, state, needs, cwd, transcript, model, ts, '
                   'first_ts, n, prompt_hash, prompt_excerpt, first_excerpt, tool, told, nudged_at) VALUES (:session,'
                   ':agent,:event,:state,:needs,:cwd,:transcript,:model,:ts,:first_ts,:n,:prompt_hash,:prompt_excerpt,'
                   ':first_excerpt,:tool,:told,:nudged_at)', row)
    return row


def beats(st):
    return {r['session']: dict(r) for r in st.db.execute('SELECT * FROM hook_beat')}


def set_told(st, session, told):
    st.db.execute('UPDATE hook_beat SET told=? WHERE session=?', (told, norm_session(session)))


def set_nudged(st, session, now=None):
    """The end-of-turn nudge went out now (agent_hub.autofile files the task itself if it stays unfiled)."""
    st.db.execute('UPDATE hook_beat SET nudged_at=? WHERE session=?', (now or time.time(), norm_session(session)))


def recent_beats(st, now=None, window_s=86400):
    """Per agent: {agent: {'count': n sessions with a beat in the window, 'last': ts, 'events': {event: n}}}."""
    now = now or time.time()
    out = {a: {'count': 0, 'last': None, 'events': {}} for a in AGENTS[:2]}   # the others once they report
    for r in st.db.execute('SELECT agent, event, ts FROM hook_beat WHERE ts>=?', (now - window_s,)):
        a = out.setdefault(r['agent'], {'count': 0, 'last': None, 'events': {}})
        a['count'] += 1
        a['last'] = max(a['last'] or 0, r['ts'])
        a['events'][r['event']] = a['events'].get(r['event'], 0) + 1
    return out


# ---------------------------------------------------------------- resolution

def resolve_issue(st, ref):
    """'HUB-1' (current or older number of a task), or an issue id -> issue id. Raises Missing."""
    ref = (ref or '').strip()
    if not ref:
        raise Missing(tr('No task given'))
    if '-' in ref and not ref.startswith('i_'):
        space, _, seq = ref.rpartition('-')
        if seq.isdigit():
            r = st.db.execute('SELECT issue_id FROM issue_seq WHERE space=? AND seq=?', (space.upper(), int(seq))).fetchone()
            if r:
                return r['issue_id']
    if st.has_issue(ref):
        return ref
    raise Missing(tr('No such task on the board: {ref}', ref=ref))


def issue_label(st, iid):
    """'HUB-1' for the task's current space, else ''."""
    r = st.db.execute('SELECT s.space, q.seq FROM issue_space s JOIN issue_seq q ON q.issue_id=s.issue_id AND '
                      'q.space=s.space WHERE s.issue_id=?', (iid,)).fetchone()
    return f"{r['space']}-{r['seq']}" if r else ''


def issue_space(st, iid):
    r = st.db.execute('SELECT space FROM issue_space WHERE issue_id=?', (iid,)).fetchone() if iid else None
    return r['space'] if r else ''


def session_issue(st, session):
    """The task a session sat in at the last board build (workspace snapshot), or ''."""
    sid = norm_session(session)
    if not sid:
        return ''
    r = st.db.execute('SELECT issue_id FROM workspace WHERE native_id=? AND issue_id IS NOT NULL '
                      'ORDER BY last_seen DESC LIMIT 1', (sid,)).fetchone()
    if r and r['issue_id']:
        return r['issue_id']
    # a Desktop conversation's own Claude Code id (what its hooks and env carry) maps to the conversation's task
    try:
        from . import board as B
        e = B.caller_index_for(st.path)['by_id'].get(sid) or {}
        if e.get('issue_id'):
            return e['issue_id']
        # outside the server (the `hub` command) there is no caller index: read the Desktop records directly
        from .discover import desktop
        recs, _ = desktop.discover(B.load_config())
        owner = next((r.native_id for r in recs if sid in (r.extra.get('cli_ids') or [])), '')
        if owner:
            r = st.db.execute('SELECT issue_id FROM workspace WHERE native_id=? AND issue_id IS NOT NULL '
                              'ORDER BY last_seen DESC LIMIT 1', (owner,)).fetchone()
            return (r['issue_id'] or '') if r else ''
        return ''
    except Exception:
        return ''


def _projects(st):
    return [dict(r) for r in st.db.execute('SELECT id, key, title, title_manual, key_manual, archived, theme FROM project')]


def project_title(p):
    return p.get('title_manual') or p.get('title') or tr('Untitled requirement')


def project_space(st, pid):
    """The space most of the requirement's tasks are in (issue.project_id at the last build), or ''."""
    r = st.db.execute('SELECT s.space, COUNT(*) n FROM issue i JOIN issue_space s ON s.issue_id=i.id WHERE '
                      'i.project_id=? GROUP BY s.space ORDER BY n DESC LIMIT 1', (pid,)).fetchone()
    return r['space'] if r else ''


def resolve_project(st, ref, space=''):
    """A requirement by id, key (ACME-1924) or title (exact, case-insensitive; when several match, the one in
    `space` first, then a non-archived one). Raises Missing."""
    ref = ' '.join((ref or '').split())
    if not ref:
        raise Missing(tr('No requirement given'))
    ps = _projects(st)
    for p in ps:
        if p['id'] == ref:
            return p['id']
    from .hierarchy import resolve_rid
    rid = resolve_rid(st, ref)
    if rid:
        return rid
    low = ref.lower()
    hits = [p for p in ps if (p.get('key_manual') or p.get('key') or '').lower() == low]
    if not hits:
        hits = [p for p in ps if project_title(p).strip().lower() == low]
    if not hits:
        raise Missing(tr('No such requirement: {ref} (new_requirement creates one)', ref=ref))
    hits.sort(key=lambda p: (bool(space) and project_space(st, p['id']) != space, bool(p.get('archived'))))
    return hits[0]['id']


def requirements_in_space(st, space, limit=8):
    """[(id, title, theme)] of requirements whose tasks are in `space` (most tasks first), not archived."""
    rows = st.db.execute('SELECT p.id, p.title, p.title_manual, p.theme, COUNT(*) n FROM project p JOIN issue i ON '
                         'i.project_id=p.id JOIN issue_space s ON s.issue_id=i.id WHERE s.space=? AND '
                         'COALESCE(p.archived, 0)=0 GROUP BY p.id ORDER BY n DESC, p.last_seen_at DESC LIMIT ?',
                         (space, limit)).fetchall()
    return [(r['id'], r['title_manual'] or r['title'] or r['id'], r['theme']) for r in rows]


# ---------------------------------------------------------------- claims

def claims(st):
    return {r['session']: dict(r) for r in st.db.execute('SELECT * FROM agent_claim')}


def is_live(st, session, now=None):
    """A live session: a fresh beat that is not SessionEnd, a fresh self-reported state that is not done, or a
    running / waiting state at the last board build."""
    now = now or time.time()
    sid = norm_session(session)
    b = st.db.execute('SELECT state, ts FROM hook_beat WHERE session=?', (sid,)).fetchone()
    if b and now - float(b['ts'] or 0) < LIVE_S:
        return b['state'] != 'done'
    c = st.db.execute('SELECT state, updated_at FROM agent_claim WHERE session=?', (sid,)).fetchone()
    if c and c['state'] and now - float(c['updated_at'] or 0) < LIVE_S:
        return c['state'] != 'done'
    if b and b['state'] == 'done':
        return False
    for r in st.db.execute('SELECT snapshot FROM workspace WHERE native_id=?', (sid,)):
        try:
            import json
            if json.loads(r['snapshot'] or '{}').get('state') in ('running', 'waiting'):
                return True
        except ValueError:
            pass
    return False


def holder_of(st, iid, session, now=None):
    """Another live session claiming task iid, or None."""
    sid = norm_session(session)
    for r in st.db.execute('SELECT session, agent, claimed_at FROM agent_claim WHERE issue_id=? AND session!=?',
                           (iid, sid)):
        if is_live(st, r['session'], now):
            return dict(r)
    return None


def _upsert(st, sid, agent, now, **fields):
    old = st.db.execute('SELECT * FROM agent_claim WHERE session=?', (sid,)).fetchone()
    row = dict(old) if old else {'session': sid, 'agent': agent or '', 'issue_id': None, 'project_id': None,
                                 'text': None, 'state': None, 'claimed_at': None, 'updated_at': now, 'forced': 0}
    row.update(fields)
    row['updated_at'] = now
    beat = st.db.execute('SELECT agent FROM hook_beat WHERE session=?', (sid,)).fetchone()
    if beat and beat[0]:
        agent = beat[0]       # the session's own hooks know what it is (env vars can be inherited from a parent agent)
    if agent:
        row['agent'] = agent
    row.setdefault('progress', None)
    st.db.execute('INSERT OR REPLACE INTO agent_claim(session, agent, issue_id, project_id, text, state, claimed_at, '
                  'updated_at, forced, progress) VALUES (:session,:agent,:issue_id,:project_id,:text,:state,:claimed_at,'
                  ':updated_at,:forced,:progress)', row)
    return row


def claim(st, session, issue=None, requirement=None, new_requirement=None, theme=None, agent='', force=False,
          now=None):
    """Declare the task and / or requirement this session works on. Returns the claim as JSON (claim_json).
    Raises ValueError (bad input), Missing (unknown task / requirement), ClaimConflict."""
    now = now or time.time()
    sid = norm_session(session)
    if not sid:
        raise ValueError(tr('Which conversation is this? Give --session (or run it inside Claude Code / Codex)'))
    if not (issue or requirement or new_requirement):
        raise ValueError(tr('Declare a task (issue) or a requirement (requirement / new_requirement)'))
    if requirement and new_requirement:
        raise ValueError(tr('Give only one of requirement and new_requirement'))
    fields = {}
    iid = ''
    if issue:
        iid = resolve_issue(st, issue)
        h = holder_of(st, iid, sid, now)
        if h and not force:
            lab = issue_label(st, iid) or iid
            raise ClaimConflict(tr('{lab} is claimed by another running conversation: {v1} {v2} ({v3}). To take it over anyway, add --force / force', lab=lab, v1=h["agent"] or "agent", v2=h["session"], v3=_ago(now - (h["claimed_at"] or now))), h)
        fields.update(issue_id=iid, claimed_at=now, forced=int(bool(h and force)))
    space = issue_space(st, iid or session_issue(st, sid))
    theme = ' '.join((theme or '').split())[:40] or None
    if new_requirement:
        title = ' '.join(new_requirement.split())[:MAX_TITLE]
        if not title:
            raise ValueError(tr("The new requirement's title cannot be empty"))
        try:
            pid = resolve_project(st, title, space)       # the same title in this space: reuse, do not duplicate
        except Missing:
            pid = st.create_project(title, now=now)
            st.db.execute('UPDATE project SET evidence=? WHERE id=?', (tr('created by an agent'), pid))
        fields['project_id'] = pid
    elif requirement:
        fields['project_id'] = resolve_project(st, requirement, space)
    if fields.get('project_id'):
        fields.setdefault('claimed_at', now)
        if theme:                                  # a theme the user set by hand stays
            st.db.execute('UPDATE project SET theme=? WHERE id=? AND COALESCE(theme_manual, 0)=0',
                          (theme, fields['project_id']))
    with st.tx() as db:
        if fields.get('forced'):          # a forced takeover: the previous holders no longer claim the task
            db.execute('UPDATE agent_claim SET issue_id=NULL, updated_at=? WHERE issue_id=? AND session!=?',
                       (now, iid, sid))
        row = _upsert(st, sid, agent, now, **fields)
    st._bump()
    out = claim_json(st, row)
    notes = []
    if iid and untitled(st, iid):
        notes.append(tr(TITLE_ASK).format(task=out['issue_key'] or iid))
    from . import hierarchy as H
    pid = out.get('requirement_id') or (task_project(st, sid, iid) if iid else None)
    if pid and H.requirement_untitled(st, pid):
        notes.append(tr(REQ_TITLE_ASK).format(task=out['issue_key'] or iid or ''))
    if notes:
        out['note'] = ''.join(notes)
    return out


TITLE_ASK = (N_('This task has no title yet: after reading the description, first give it a short title with set_meta (task={task}, title=<at most 20 characters>; or hub meta --task {task} --title "<title>"), then start the work.'))


REQ_TITLE_ASK = (N_('The requirement this task belongs to has no name yet: once you understand what it is about, give it a short name with set_meta\'s requirement_title (or hub meta --task {task} --requirement-title "<name>"); a name the user gave is never changed.'))


def untitled(st, iid):
    """A task created without a title that nobody (user or agent) has named yet."""
    r = st.db.execute('SELECT title, title_manual FROM issue WHERE id=?', (iid,)).fetchone()
    return r is not None and not (r['title_manual'] or r['title'] or '').strip()


PROGRESS_RX = re.compile(r'^\s*(?:(\d{1,3})\s*%?|(\d{1,3})\s*/\s*(\d{1,3}))\s*$')


def parse_progress(v):
    """'60' / '60%' -> '60'; '3/5' -> '3/5'; None / '' -> None. Raises ValueError."""
    if v is None or str(v).strip() == '':
        return None
    m = PROGRESS_RX.match(str(v))
    if not m:
        raise ValueError(tr('progress is a percentage (like 60) or steps (like 3/5)'))
    if m.group(1) is not None:
        n = int(m.group(1))
        if n > 100:
            raise ValueError(tr('The percentage is between 0 and 100'))
        return str(n)
    a, b = int(m.group(2)), int(m.group(3))
    if b == 0 or a > b:
        raise ValueError(tr('Write steps as done/total, like 3/5'))
    return f'{a}/{b}'


def set_status(st, session, text, state=None, agent='', now=None, progress=None):
    now = now or time.time()
    sid = norm_session(session)
    if not sid:
        raise ValueError(tr('Which conversation is this? Give --session'))
    text = ' '.join((text or '').split())[:MAX_TEXT]
    prog = parse_progress(progress)
    if not text and not state and prog is None:
        raise ValueError(tr('Give text (one sentence), state or progress'))
    if state and state not in ('running', 'waiting', 'done'):
        raise ValueError(tr('state can only be running / waiting / done'))
    f = {}
    if prog is not None:
        f['progress'] = prog
    if text:
        f['text'] = text
    if state:
        f['state'] = state
    with st.tx():
        row = _upsert(st, sid, agent, now, **f)
    st._bump()
    return claim_json(st, row)


def my_issue(st, session, task=None):
    """The task a session means: `task` (HUB-1 or an id) when given, else the task it claimed, else the task it sat
    in at the last board build. Raises Missing."""
    if task:
        return resolve_issue(st, task)
    sid = norm_session(session)
    c = st.db.execute('SELECT issue_id FROM agent_claim WHERE session=?', (sid,)).fetchone() if sid else None
    iid = (c['issue_id'] if c else '') or session_issue(st, sid)
    if not iid:
        raise Missing(tr('The board has no task for this conversation yet (wait for the next board refresh, or give task=HUB-1)'))
    return iid


def set_meta(st, session, task=None, category=None, priority=None, tags=None, title=None, requirement_title=None):
    """The agent picks its task's title / category / priority / tags and names the requirement the task is in
    (agent_hub.hierarchy.agent_meta: the user's own choices are kept). Returns that reply plus issue_key."""
    from . import hierarchy as H
    if not norm_session(session) and not task:
        raise ValueError(tr('Which conversation is this? Give --session (or task)'))
    iid = my_issue(st, session, task)
    pid = task_project(st, session, iid) if requirement_title is not None else None
    out = H.agent_meta(st, iid, category=category, priority=priority, tags=tags, title=title,
                       requirement_title=requirement_title, project_id=pid)
    out['issue_key'] = issue_label(st, iid)
    return out


def task_project(st, session, iid):
    """The requirement a task is in: the session's claim when it filed itself, else the task's (manual first)."""
    sid = norm_session(session)
    c = st.db.execute('SELECT project_id FROM agent_claim WHERE session=? AND issue_id=?', (sid, iid)).fetchone() \
        if sid else None
    if c and c['project_id']:
        return c['project_id']
    r = st.db.execute('SELECT project_id, project_manual FROM issue WHERE id=?', (iid,)).fetchone()
    return (r['project_manual'] or r['project_id']) if r else None


def release(st, session):
    sid = norm_session(session)
    n = st.db.execute('DELETE FROM agent_claim WHERE session=?', (sid,)).rowcount
    st._bump()
    return {'released': bool(n), 'session': sid}


def claim_json(st, row):
    if not row:
        return None
    pid = row.get('project_id')
    p = next((x for x in _projects(st) if x['id'] == pid), None) if pid else None
    return {'session': row['session'], 'agent': row.get('agent') or '', 'issue_id': row.get('issue_id') or None,
            'issue_key': issue_label(st, row['issue_id']) if row.get('issue_id') else '',
            'requirement_id': pid or None, 'requirement': project_title(p) if p else '',
            'theme': (p or {}).get('theme') or None, 'text': row.get('text') or '', 'state': row.get('state') or None,
            'claimed_at': row.get('claimed_at'), 'updated_at': row.get('updated_at'), 'forced': bool(row.get('forced')),
            'progress': row.get('progress') or None}


def _ago(s):
    s = max(0, int(s))
    return tr('just now') if s < 60 else tr('{v0} min ago', v0=s // 60) if s < 3600 else tr('{v0} h ago', v0=s // 3600)


# ---------------------------------------------------------------- board

def _index(records):
    """native id or Claude CLI id -> record."""
    by = {}
    for r in records:
        by.setdefault(r.native_id, r)
        for c in r.extra.get('cli_ids') or []:
            by.setdefault(c, r)
    return by


def apply_beats(records, st, now=None):
    """Hook beats and self-reported states decide the state of the sessions they name (before grouping)."""
    now = now or time.time()
    try:
        bs, cs = beats(st), claims(st)
    except Exception:
        return
    by = _index(records)
    for r in records:
        r.extra.setdefault('state_source', 'inferred' if r.state_guessed else 'record')
    best = {}                                     # record id -> (ts, state, needs, source, info)
    for sid, b in bs.items():
        r = by.get(sid)
        if r is None:
            continue
        if b['model'] and not r.model:
            from .discover import _util as U
            r.model = U.model_name(b['model'])
        if r.extra.get('title_placeholder') and b.get('first_excerpt'):
            # a conversation its app has not named yet ("Antigravity · folder"): the first thing the user asked
            from .discover import _util as U
            r.title = U.excerpt(b['first_excerpt'])
            r.extra['title_placeholder'] = False
        ts = float(b['ts'] or 0)
        fresh = now - ts < LIVE_S
        ended = b['state'] == 'done' and ts >= (r.last_at or 0) - 5
        if not b['state'] or not (fresh or ended):
            continue
        info = {'agent': b['agent'], 'event': b['event'], 'at': ts, **({'tool': b['tool']} if b.get('tool') else {})}
        if ts > best.get(id(r), (0,))[0]:
            best[id(r)] = (ts, b['state'], b.get('needs') or '', 'hook', info, r)
    for sid, c in cs.items():
        r = by.get(sid)
        ts = float(c['updated_at'] or 0)
        if r is None or not c.get('state') or now - ts >= LIVE_S:
            continue
        if ts > best.get(id(r), (0,))[0]:
            best[id(r)] = (ts, c['state'], c.get('text') or '', 'agent', {'agent': c.get('agent'), 'at': ts}, r)
    for ts, state, needs, src, info, r in best.values():
        if r.state == 'archived':
            continue
        r.state = state
        r.state_guessed = False
        r.needs = needs if state == 'waiting' else ''
        r.last_at = max(r.last_at or 0, ts)
        r.extra['state_source'] = src
        r.extra['state_report'] = info


def apply_claims(g, records, st, user_manual=None):
    """Move claimed sessions into their claimed task, and claimed tasks into their claimed requirement (after
    grouping). The user's own manual locks win: a session or task placed by hand is left alone."""
    from . import grouping as G
    try:
        cs = claims(st)
    except Exception:
        return
    if not cs:
        return
    user_manual = user_manual or {}
    by = _index(records)
    issues, place = g['issues'], g['placement']
    seeds = None
    for sid, c in sorted(cs.items(), key=lambda kv: kv[1].get('updated_at') or 0):
        r = by.get(sid)
        if r is None:
            continue
        k = G.skey(r)
        if k in user_manual or k not in place:
            continue
        cur = place[k]['issue']
        tid = c.get('issue_id')
        if tid and tid != cur:
            if tid not in issues:
                if seeds is None:
                    seeds = st.issue_seeds()
                seed = seeds.get(tid)
                if seed is None:
                    continue                          # the task is gone: the claim stays, shown as stale
                issues[tid] = {'id': tid, 'key': '', 'title': seed.get('title') or tid,
                               'project_id': seed.get('project_id'), 'anchor': k, 'members': [],
                               'membership': {'source': 'agent', 'evidence': tr(CLAIM_EVIDENCE), 'locked': False}}
            # an Antigravity sub-agent follows its parent conversation (grouping.helpers_of)
            for hk in [k] + [x for x, pl in place.items() if pl.get('helper_of') == k and pl.get('issue') == cur]:
                old = issues.get(cur)
                if old is not None and hk in old['members']:
                    old['members'].remove(hk)
                    if not old['members']:
                        del issues[cur]
                    elif old['anchor'] == hk:
                        old['anchor'] = old['members'][0]
                issues[tid]['members'].append(hk)
                if hk == k:
                    place[k] = {'issue': tid, 'source': 'agent', 'evidence': CLAIM_EVIDENCE, 'locked': False}
                else:
                    place[hk] = {**place[hk], 'issue': tid}
            cur = tid
        pid = c.get('project_id')
        it = issues.get(cur)
        if pid and it is not None and (it.get('membership') or {}).get('source') != 'manual':
            it['project_id'] = pid
            it['membership'] = {'source': 'agent', 'evidence': CLAIM_EVIDENCE + tr(': filed under requirement'), 'locked': False}
        elif tid and it is not None and (it.get('membership') or {}).get('source') not in ('manual', 'ticket'):
            it['membership'] = {**it['membership'], 'evidence': CLAIM_EVIDENCE + tr(': claimed task')}


def attach(issues, records, st, now=None):
    """issue['claims'] (claims of its sessions, and claims naming it) and issue['state_source'] (hook / agent when
    a member's state came from a hook or the agent itself, else record / inferred)."""
    now = now or time.time()
    try:
        cs = claims(st)
    except Exception:
        cs = {}
    by = _index(records)
    rank = {'hook': 0, 'agent': 1, 'record': 2, 'inferred': 3}
    for i in issues:
        srcs = [w.get('state_source') or 'inferred' for w in i.get('workspaces') or []]
        live = [w.get('state_source') or 'inferred' for w in i.get('workspaces') or [] if w.get('live')]
        pool = live or srcs
        i['state_source'] = min(pool, key=lambda s: rank.get(s, 9)) if pool else None
        i['claims'] = []
    by_issue = {i['id']: i for i in issues}
    member = {}
    for i in issues:
        for w in i.get('workspaces') or []:
            member[w.get('native_id')] = i['id']
    for sid, c in cs.items():
        r = by.get(sid)
        iid = (member.get(r.native_id) if r is not None else None) or c.get('issue_id')
        if not iid or iid not in by_issue:
            continue
        j = claim_json(st, c)
        j['title'] = r.title if r is not None else ''
        j['live'] = is_live(st, sid, now)
        j['stale'] = bool(c.get('issue_id') and c['issue_id'] != iid)
        by_issue[iid]['claims'].append(j)
    for i in issues:
        i['claims'].sort(key=lambda c: -(c.get('updated_at') or 0))
