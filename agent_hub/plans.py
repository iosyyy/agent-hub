"""Split a requirement into tasks and work them off in order.

1. split(): one read-only agent call looks at the code and answers with tasks: what to do, in which repo, by which agent,
   for how much, after which others. Nothing on the board changes.
2. The user edits that plan (patch) and starts it once (start), or keeps the tasks as ordinary To dos (save).
3. tick(), in the server's background loop, dispatches a task when the ones before it are finished, opens the pull
   request of a task that ended with commits, and stops at a task that needs the user: whatever depends on it waits.

A pull request is never merged here. With start_when 'merged' (the default) the next tasks wait until the user merged the
ones before, so every branch starts from the default branch; with 'done' they start from the finished branch at once.

One row per plan (table `plan`); a requirement shows its newest one that was not dropped. `rev` makes every change a
compare-and-set, so two hub processes on one database cannot send the same task twice.
"""
from __future__ import annotations

import json
import os
import signal
import subprocess
import tempfile
import threading
import time

from . import categories as K
from . import dispatch as D
from . import executors as E
from . import gitops as G
from . import issue_meta as M
from . import run_prs as RP
from . import runs as R
from .i18n import N_, lang, tr
from .store import close_thread, new_id

STATES = ('splitting', 'failed', 'ready', 'running', 'paused', 'done', 'saved', 'dropped')
MAX_TASKS = 12
SPLIT_BUDGET_USD = 1.0
SPLIT_TIMEOUT_S = 15 * 60
SPLITTERS = ('claude', 'codex')           # executors with a read-only mode and a structured answer
SENT_STALE_S = 120                        # a claimed dispatch that left no run is tried again after this
PR_TTL = 45
DOC_CHARS = 12000
SETTLED = ('done', 'skipped')
GO_ON = N_('Go on where you stopped and finish the task.')

COLS = ('id', 'project_id', 'state', 'goal', 'repos', 'profile', 'par', 'start_when', 'rework', 'tasks', 'cost_usd', 'progress',
        'error', 'pid', 'rev', 'created_at', 'started_at', 'updated_at')
JSON_COLS = ('repos', 'tasks', 'progress')

_ready, _procs, _lock = set(), {}, threading.RLock()


class PlanError(Exception):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


# ---------------------------------------------------------------- storage

def _db(store):
    if store.path not in _ready:
        store.db.execute('CREATE TABLE IF NOT EXISTS plan (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, state TEXT NOT NULL, '
                         'goal TEXT, repos TEXT, profile TEXT, par INTEGER, start_when TEXT, rework INTEGER, tasks TEXT, '
                         'cost_usd REAL, progress TEXT, error TEXT, pid INTEGER, rev INTEGER NOT NULL DEFAULT 0, '
                         'created_at REAL, started_at REAL, updated_at REAL)')
        store.db.execute('CREATE INDEX IF NOT EXISTS plan_project ON plan(project_id)')
        _ready.add(store.path)
    return store.db


def _row(r):
    p = dict(r)
    for k in JSON_COLS:
        p[k] = json.loads(p[k]) if p[k] else ({} if k == 'progress' else [])
    return p


def get(store, plan_id):
    r = _db(store).execute('SELECT * FROM plan WHERE id=?', (plan_id,)).fetchone()
    if not r:
        raise PlanError(tr('No such plan'), 404)
    return _row(r)


def of_project(store, project_id):
    r = _db(store).execute("SELECT * FROM plan WHERE project_id=? AND state!='dropped' ORDER BY created_at DESC LIMIT 1",
                           (project_id,)).fetchone()
    return _row(r) if r else None


def _save(store, p, **fields):
    """Writes the fields when nobody changed the plan since it was read. True when written; `p` is then up to date."""
    fields['updated_at'] = time.time()
    enc = {k: json.dumps(v, ensure_ascii=False) if k in JSON_COLS else v for k, v in fields.items()}
    n = _db(store).execute(f"UPDATE plan SET {', '.join(k + '=?' for k in enc)}, rev=rev+1 WHERE id=? AND rev=?",
                           [*enc.values(), p['id'], p['rev']]).rowcount
    if n:
        p.update(fields, rev=p['rev'] + 1)
        store._bump()
    return bool(n)


def _must_save(store, p, **fields):
    if not _save(store, p, **fields):
        raise PlanError(tr('The plan changed meanwhile. Look at it again'), 409)


# ---------------------------------------------------------------- the split

PROMPT = """You split one requirement into tasks for coding agents. Read the code first (you have read-only access); change nothing.

Requirement: {title}
What it should become:
{goal}
{docs}{have}
Repos (use these names):
{repos}

Agents (use these names):
{agents}

Rules:
- 2 to 8 tasks. Each one is a change that can be reviewed and merged on its own, in one repo. Fewer, larger tasks beat many small ones.
- depends_on: only tasks whose merged result this one really needs. Tasks that can go on side by side must not depend on each other and must not change the same files.
- body: what to change and where (name the files or modules you found), in 1 to 4 sentences. done_when: how one can tell it works (tests, a case to try).
- budget_usd: an upper limit in dollars, usually 1 to 5. Give simple work to the cheaper agent.
- Do not repeat work that is already there or already a task.
- Write title, body and done_when in {language}. A title has at most 12 words and no prefix.
"""


def schema(repos, profiles):
    text = {'type': 'string'}
    props = {'id': text, 'category': {'type': 'string', 'enum': list(K.CATEGORIES)}, 'title': text, 'body': text, 'done_when': text,
             'repo': {'type': 'string', 'enum': repos}, 'agent': {'type': 'string', 'enum': profiles},
             'budget_usd': {'type': 'number'}, 'depends_on': {'type': 'array', 'items': text}}
    task = {'type': 'object', 'properties': props, 'required': list(props), 'additionalProperties': False}
    return {'type': 'object', 'properties': {'tasks': {'type': 'array', 'items': task}}, 'required': ['tasks'], 'additionalProperties': False}


def _profiles(cfg):
    return {k: v for k, v in (D._disp(cfg).get('profiles') or {}).items() if isinstance(v, dict) and v}


def _max_usd(cfg):
    return float(D._max_budget(cfg))


def _short(cfg, name):
    return ((cfg.get('repos') or {}).get(name) or {}).get('short') or name


def _docs(cfg, store, board, project_id):
    from . import doc_api as A
    from . import doc_scan as S
    out, left = [], DOC_CHARS
    try:
        groups = A.tree(cfg, store, board)['groups']
    except Exception:
        return ''
    docs = next((g['docs'] for g in groups if g['project_id'] == project_id), [])
    for d in sorted(docs, key=lambda d: d['type'] not in ('prd', 'spec', 'plan', 'design')):
        if left < 400 or not d.get('path') or d.get('format') not in ('md', 'html'):
            continue
        try:
            text = S.found_text(d['path'], d['format'])
        except Exception:
            continue
        text = (text or '')[:left]
        left -= len(text)
        out.append(f"### {d['title']}\n{text}")
    return ('\nIts documents:\n' + '\n\n'.join(out) + '\n') if out else ''


def _prompt(cfg, store, board, project, goal, repos, profiles):
    have = [f"- {i['title']} ({i['column']})" for i in board.get('issues') or []
            if i.get('project_id') == project['id'] and not i.get('archived') and i.get('title')]
    return PROMPT.format(
        title=project.get('title') or project['id'], goal=goal, docs=_docs(cfg, store, board, project['id']),
        have='\nTasks it already has:\n' + '\n'.join(have) + '\n' if have else '',
        repos='\n'.join(f"- {_short(cfg, k)}: {path}" for k, path in repos),
        agents='\n'.join(f"- {k}: {v.get('label') or k}{', ' + v['use_for'] if v.get('use_for') else ''}" for k, v in profiles.items()),
        language='Chinese' if lang() == 'zh' else 'English')


def split(cfg, store, board, project_id, goal, repos, profile):
    """Starts the read-only agent and returns the new plan at once (state `splitting`)."""
    project = next((x for x in board.get('projects') or [] if x['id'] == project_id), None)
    if not project:
        raise PlanError(tr('No such requirement: {pid}', pid=project_id), 404)
    goal = (goal or '').strip()
    if not goal:
        raise PlanError(tr('Say what it should become'))
    if not repos:
        raise PlanError(tr('Choose at least one repo'))
    prof, executor, runner, _, _ = D.check_profile(cfg, profile)
    if executor not in SPLITTERS:
        raise PlanError(tr('{v0} cannot split a requirement; choose a Claude or Codex agent', v0=prof.get('label') or profile))
    places = [(e['repo'], e['path']) for e in (D._repo_entry(cfg, store, r) for r in dict.fromkeys(repos))]
    profiles = _profiles(cfg)
    now = time.time()
    with _lock:
        old = of_project(store, project_id)
        if old and old['state'] in ('splitting', 'running', 'paused'):
            raise PlanError(tr('This requirement already has a plan under way'), 409)
        if old and old['state'] in ('ready', 'failed'):
            _must_save(store, old, state='dropped')
        pid = new_id('pl_')
        _db(store).execute('INSERT INTO plan(id, project_id, state, goal, repos, profile, par, start_when, rework, created_at, updated_at) '
                           "VALUES (?,?,'splitting',?,?,?,?,'merged',0,?,?)",
                           (pid, project_id, goal, json.dumps([_short(cfg, k) for k, _ in places]), profile, D._caps(cfg)[0], now, now))
        store._bump()
    prompt = _prompt(cfg, store, board, project, goal, places, profiles)
    form = schema([_short(cfg, k) for k, _ in places], list(profiles))
    threading.Thread(target=_split_thread, args=(cfg, store, pid, prompt, form, places, prof, runner), daemon=True, name='plan-' + pid).start()
    return get(store, pid)


def _argv(cfg, runner, model, form, places, tmp):
    binary = D.runner_bin(cfg, runner)
    more = [x for _, p in places[1:] for x in ('--add-dir', p)]
    if runner == 'codex-exec':
        f = os.path.join(tmp, 'schema.json')
        with open(f, 'w', encoding='utf-8') as fh:
            json.dump(form, fh)
        return [binary, 'exec', '--json', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', *(['-m', model] if model else []),
                '-C', places[0][1], *more, '--output-schema', f, '-o', os.path.join(tmp, 'answer.json'), '-']
    return [binary, '-p', '--output-format', 'stream-json', '--verbose', *(['--model', model] if model else []), '--tools', 'Read,Grep,Glob',
            '--strict-mcp-config', '--no-session-persistence', '--max-budget-usd', f'{SPLIT_BUDGET_USD:.2f}', *more, '--json-schema', json.dumps(form)]


def _split_thread(cfg, store, plan_id, prompt, form, places, prof, runner):
    try:
        with tempfile.TemporaryDirectory(prefix='hub-plan-') as tmp:
            answer, cost, error = _ask(cfg, store, plan_id, prompt, form, places, prof, runner, tmp)
        tasks = clean(answer, cfg, [_short(cfg, k) for k, _ in places]) if not error else []
        if not error and not tasks:
            error = tr('The agent found nothing to split')
    except Exception as e:
        tasks, cost, error = [], 0, f'{type(e).__name__}: {e}'
    try:
        with _lock:
            _procs.pop(plan_id, None)
            p = get(store, plan_id)
            if p['state'] == 'splitting':          # not cancelled meanwhile
                _save(store, p, state='failed' if error else 'ready', tasks=tasks, cost_usd=cost, error=(error or '')[:300] or None, pid=None)
    finally:
        close_thread()


def _ask(cfg, store, plan_id, prompt, form, places, prof, runner, tmp):
    """(answer, cost, error) of the agent call; keeps the plan's progress up to date while it reads."""
    env = {**D._child_env(), 'AGENT_HUB_QUIET_RUN': '1'}
    err = open(os.path.join(tmp, 'stderr'), 'w+', encoding='utf-8', errors='replace')
    with err:
        proc = subprocess.Popen(_argv(cfg, runner, prof.get('model') or '', form, places, tmp), cwd=places[0][1], env=env, text=True,
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err, start_new_session=True)
        with _lock:
            _procs[plan_id] = proc
            p = get(store, plan_id)
            if p['state'] != 'splitting' or not _save(store, p, pid=proc.pid):
                _kill(proc)
        timer = threading.Timer(SPLIT_TIMEOUT_S, _kill, (proc,))
        timer.daemon = True
        timer.start()
        res = {'answer': None, 'cost': 0.0, 'error': ''}
        try:
            try:
                proc.stdin.write(prompt)
                proc.stdin.close()
            except OSError:
                pass
            files, saved = {}, 0.0
            for line in proc.stdout:
                try:
                    j = json.loads(line)
                except ValueError:
                    continue
                now_in = _scan(j, places, files, res)
                if now_in and time.time() - saved > 1:
                    saved = time.time()
                    _progress(store, plan_id, {'files': {_short(cfg, k): n for k, n in files.items()}, 'now': _short(cfg, now_in)})
            rc = proc.wait()
        finally:
            timer.cancel()
            proc.stdout.close()
        err.seek(0)
        tail = err.read()[-600:].strip().splitlines()[-1:] or ['']
    if runner == 'codex-exec' and not res['error']:
        try:
            with open(os.path.join(tmp, 'answer.json'), encoding='utf-8') as fh:
                res['answer'] = json.load(fh)
        except (OSError, ValueError):
            pass
    if not isinstance(res['answer'], dict) and not res['error']:
        res['error'] = tail[0] or tr('The agent gave no usable answer (exit code {rc})', rc=rc)
    return res['answer'], res['cost'], res['error'] if not isinstance(res['answer'], dict) else ''


def _scan(j, places, files, res):
    """Reads one line of the agent's stream. Returns the repo it is looking at when the line is a tool call."""
    text = ''
    if j.get('type') == 'assistant':
        for c in (j.get('message') or {}).get('content') or []:
            if isinstance(c, dict) and c.get('type') == 'tool_use' and c.get('name') in ('Read', 'Grep', 'Glob'):
                inp = c.get('input') or {}
                text = str(inp.get('file_path') or inp.get('path') or places[0][1])
    elif j.get('type') == 'item.completed' and (j.get('item') or {}).get('type') == 'command_execution':
        text = str(j['item'].get('command') or '')
    elif j.get('type') == 'result':
        res['cost'] = float(j.get('total_cost_usd') or 0)
        res['answer'] = j.get('structured_output')
        if not isinstance(res['answer'], dict):
            res['error'] = (tr('The split used up its ${v0:g}', v0=SPLIT_BUDGET_USD) if 'budget' in str(j.get('subtype') or '')
                            else str(j.get('result') or '')[:300])
    elif j.get('type') in ('turn.failed', 'error'):
        e = j.get('error')
        res['error'] = str((e.get('message') if isinstance(e, dict) else e) or j.get('message') or '')[:300]
    if not text:
        return None
    repo = next((k for k, p in sorted(places, key=lambda x: -len(x[1])) if p in text), places[0][0])
    files[repo] = files.get(repo, 0) + 1
    return repo


def _progress(store, plan_id, progress):
    with _lock:
        p = get(store, plan_id)
        if p['state'] == 'splitting':
            _save(store, p, progress=progress)


def _kill(proc):
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except OSError:
        pass


def clean(answer, cfg, repos):
    """The agent's tasks in the plan's own shape: known repos and agents only, ids t1…, no dependency that is unknown or
    closes a circle, earlier tasks first."""
    profs, out, ids = _profiles(cfg), [], {}
    default = next((k for k in ('sonnet', D._disp(cfg).get('default_profile')) if k in profs), next(iter(profs), ''))
    raw = [t for t in (answer or {}).get('tasks') or [] if isinstance(t, dict) and str(t.get('title') or '').strip()][:MAX_TASKS]
    for n, t in enumerate(raw, 1):
        ids.setdefault(str(t.get('id')), f't{n}')
        try:
            usd = min(max(round(float(t.get('budget_usd') or 2), 2), 0.5), _max_usd(cfg))
        except (TypeError, ValueError):
            usd = 2.0
        out.append({'id': f't{n}', 'category': t.get('category') if t.get('category') in K.CATEGORIES else 'misc',
                    'title': str(t['title']).strip()[:120], 'body': str(t.get('body') or '').strip()[:4000],
                    'accept': str(t.get('done_when') or '').strip()[:2000], 'repo': t.get('repo') if t.get('repo') in repos else repos[0],
                    'profile': t.get('agent') if t.get('agent') in profs else default, 'budget_usd': usd,
                    'deps': [str(x) for x in t.get('depends_on') or [] if isinstance(x, (str, int))]})
    for t in out:
        t['deps'] = list(dict.fromkeys(ids[x] for x in t['deps'] if x in ids and ids[x] != t['id']))
    for t in out:
        t['deps'] = [d for d in t['deps'] if t['id'] not in _before(out, d)]
    return _ordered(out)


def _before(tasks, tid):
    """Every task `tid` waits for, directly or not."""
    by, seen, todo = {t['id']: t for t in tasks}, set(), [tid]
    while todo:
        for d in (by.get(todo.pop()) or {'deps': []})['deps']:
            if d not in seen:
                seen.add(d)
                todo.append(d)
    return seen


def _ordered(tasks):
    depth = {t['id']: len(_before(tasks, t['id'])) for t in tasks}
    return sorted(tasks, key=lambda t: depth[t['id']])


# ---------------------------------------------------------------- the user's changes

def check_tasks(cfg, store, tasks):
    """The edited tasks, checked; PlanError says what is wrong."""
    if not isinstance(tasks, list) or not 1 <= len(tasks) <= MAX_TASKS or not all(isinstance(t, dict) for t in tasks):
        raise PlanError(tr('A plan has 1 to {n} tasks', n=MAX_TASKS))
    ids, out = [t.get('id') for t in tasks], []
    if not all(isinstance(i, str) and 0 < len(i) <= 12 for i in ids) or len(set(ids)) != len(ids):
        raise PlanError(tr('Every task needs its own id'))
    for t in tasks:
        title = str(t.get('title') or '').strip()
        if not title:
            raise PlanError(tr('Every task needs a title'))
        deps = t.get('deps') or []
        if not isinstance(deps, list) or not all(d in ids and d != t['id'] for d in deps):
            raise PlanError(tr('“{title}” waits for a task that is not in the plan', title=title[:40]))
        key = D.repo_key(cfg, str(t.get('repo') or ''))
        if not key:
            raise PlanError(tr('Unknown repo: {v}', v=t.get('repo')))
        _, _, _, _, usd = D.check_profile(cfg, t.get('profile'), None, t.get('budget_usd'))
        if usd is None:
            raise PlanError(tr('“{title}” needs a budget', title=title[:40]))
        try:
            cat = K.parse(t.get('category') or 'misc')
        except ValueError as e:
            raise PlanError(str(e))
        out.append({'id': t['id'], 'category': cat, 'title': title[:120], 'body': str(t.get('body') or '').strip()[:4000],
                    'accept': str(t.get('accept') or '').strip()[:2000], 'repo': _short(cfg, key), 'profile': t['profile'],
                    'budget_usd': usd, 'deps': list(dict.fromkeys(deps))})
    if any(t['id'] in _before(out, t['id']) for t in out):
        raise PlanError(tr('Some tasks wait for each other'))
    return _ordered(out)


def patch(cfg, store, plan_id, body):
    p = get(store, plan_id)
    if p['state'] != 'ready':
        raise PlanError(tr('This plan can no longer be changed'), 409)
    f = {}
    if 'tasks' in body:
        f['tasks'] = check_tasks(cfg, store, body['tasks'])
    if 'par' in body:
        if body['par'] not in range(1, D._caps(cfg)[0] + 1):
            raise PlanError(tr('At most {n} at the same time (dispatch.caps.global)', n=D._caps(cfg)[0]))
        f['par'] = body['par']
    if 'start_when' in body:
        if body['start_when'] not in ('merged', 'done'):
            raise PlanError(tr('start_when can only be merged or done'))
        f['start_when'] = body['start_when']
    if 'rework' in body:
        f['rework'] = int(bool(body['rework']))
    if f:
        with _lock:
            _must_save(store, p, **f)
    return p


def _create_issues(store, p):
    """The plan's tasks as ordinary tasks of the requirement, linked by what waits for what."""
    for t in p['tasks']:
        if not t.get('issue_id'):
            text = t['body'] + (('\n\n' if t['body'] else '') + tr('**Done when:** ') + t['accept'] if t['accept'] else '')
            t['issue_id'] = store.create_issue(t['title'], body=text, project_id=p['project_id'], repo=t['repo'])
            M.set_category(store, t['issue_id'], t['category'], by='user')
            _must_save(store, p, tasks=p['tasks'])
    by = {t['id']: t['issue_id'] for t in p['tasks']}
    for t in p['tasks']:
        for d in t['deps']:
            M.create_relation(store, t['issue_id'], 'blocked_by', by[d])


def save(cfg, store, plan_id):
    """Keeps the tasks as To dos; nothing starts."""
    with _lock:
        p = _claim(store, plan_id, 'saved')
        _create_issues(store, p)
    return p


def start(cfg, store, plan_id):
    with _lock:
        p = get(store, plan_id)
        check_tasks(cfg, store, p['tasks'])            # repos and agents may have changed since the split
        p = _claim(store, plan_id, 'running')
        _create_issues(store, p)
    _kick(cfg, store, plan_id)
    return get(store, plan_id)


def _kick(cfg, store, plan_id):
    """Sends what may start now, off the request: cutting a worktree fetches from origin first."""
    def go():
        try:
            tick(cfg, store, only=plan_id, look=False)
        finally:
            close_thread()
    threading.Thread(target=go, daemon=True, name='plan-kick').start()


def _claim(store, plan_id, state):
    p = get(store, plan_id)
    if p['state'] != 'ready':
        raise PlanError(tr('This plan was already started or dropped'), 409)
    _must_save(store, p, state=state, started_at=time.time())
    return p


def drop(cfg, store, plan_id):
    """Cancels a split, or throws away a plan that was not started."""
    with _lock:
        p = get(store, plan_id)
        if p['state'] not in ('splitting', 'failed', 'ready'):
            raise PlanError(tr('A plan that was started cannot be dropped; pause it'), 409)
        _must_save(store, p, state='dropped')
        proc = _procs.pop(plan_id, None)
    if proc:
        _kill(proc)
    return p


def pause(cfg, store, plan_id, on, stop=False):
    """Paused: nothing new starts. With `stop` the agents at work are stopped too."""
    with _lock:
        p = get(store, plan_id)
        if p['state'] not in ('running', 'paused'):
            raise PlanError(tr('This plan is not under way'), 409)
        _must_save(store, p, state='paused' if on else 'running')
    if on and stop:
        for t in p['tasks']:
            run = _last_run(store, t)
            if run and run['state'] in R.ACTIVE:
                try:
                    D.stop(run['id'], cfg)
                    t['halted'] = True
                except D.DispatchError:
                    pass                        # it ended meanwhile
        with _lock:
            _save(store, p, tasks=p['tasks'])
    if not on:
        for t in [t for t in p['tasks'] if t.pop('halted', None)]:
            run = _last_run(store, t)
            if run and run['state'] == 'stopped':
                D.message(run['id'], tr(GO_ON), cfg)
        with _lock:
            _save(store, p, tasks=p['tasks'])
        _kick(cfg, store, plan_id)
    return get(store, plan_id)


def _task(p, tid):
    t = next((t for t in p['tasks'] if t['id'] == tid), None)
    if not t or p['state'] not in ('running', 'paused'):
        raise PlanError(tr('No such task in a plan under way'), 404)
    return t


def skip(cfg, store, plan_id, tid):
    """Goes on without this task: the ones that wait for it may start."""
    with _lock:
        p = get(store, plan_id)
        t = _task(p, tid)
        run = _last_run(store, t)
        if run and run['state'] in R.ACTIVE:
            raise PlanError(tr('It is still working. Stop it first'), 409)
        t['skipped'] = True
        _must_save(store, p, tasks=p['tasks'])
    _kick(cfg, store, plan_id)
    return get(store, plan_id)


def resume(cfg, store, plan_id, tid, add_usd=0):
    """A task that stopped goes on where it was, with `add_usd` more to spend."""
    with _lock:
        p = get(store, plan_id)
        t = _task(p, tid)
        run = _last_run(store, t)
        if run and run['state'] in R.ACTIVE:
            raise PlanError(tr('It is still working'), 409)
        failed_pr = t.pop('pr_error', None)
        t.pop('error', None)
        _must_save(store, p, tasks=p['tasks'])
    if run and not failed_pr:
        if add_usd:
            usd = D._budget(cfg, float(run.get('budget_usd') or 0) + float(add_usd))
            R.update(store, run['id'], budget_usd=usd)
        D.message(run['id'], tr(GO_ON), cfg)
    else:
        _kick(cfg, store, plan_id)
    return get(store, plan_id)


# ---------------------------------------------------------------- where each task stands

def _last_run(store, t):
    if not t.get('issue_id'):
        return None
    runs = [r for r in R.all_runs(store, issue_id=t['issue_id']) if not r.get('deleted_at')]
    return runs[-1] if runs else None


def _issue(store, t):
    r = store.db.execute('SELECT column_manual, archived_manual FROM issue WHERE id=?', (t.get('issue_id') or '',)).fetchone()
    return dict(r) if r else {}


def _prs(store, t):
    """[(url, info)] of the task's pull requests, from the board's cache."""
    urls = [u for r in R.all_runs(store, issue_id=t['issue_id']) for u in r.get('prs') or []] if t.get('issue_id') else []
    return [(u, store.pr_get(u)[0] or {}) for u in dict.fromkeys(urls)]


def where(store, t):
    """(status, text, run, pr) of one task of a plan under way:
    waiting | queued | running | merge (its PR waits for the user) | done | skipped | stopped | asks (it needs an answer)."""
    run, issue, prs = _last_run(store, t), _issue(store, t), _prs(store, t)
    pr = next(((u, i) for u, i in reversed(prs) if i.get('state') in (None, '', 'OPEN')), prs[-1] if prs else None)
    if t.get('finished') or issue.get('column_manual') == 'done':
        return 'done', '', run, pr
    if t.get('skipped') or issue.get('archived_manual'):
        return 'skipped', '', run, pr
    if not run:
        return ('stopped', t['error'], None, pr) if t.get('error') else ('waiting', '', None, pr)
    if run['state'] in ('queued', 'starting'):
        return 'queued', '', run, pr
    if run['state'] == 'running':
        return ('asks', run['needs'], run, pr) if run.get('needs') else ('running', '', run, pr)
    if prs and all(i.get('state') == 'MERGED' for _, i in prs):
        return 'done', '', run, pr
    if run['state'] != 'done':
        usd, cost = run.get('budget_usd'), float(run.get('cost_usd') or 0)
        spent = run['state'] == 'failed' and usd and cost >= float(usd) * .98
        return 'stopped', tr('Its budget is used up') if spent else run.get('error') or tr('Stopped by you'), run, pr
    if run.get('needs'):
        return 'asks', run['needs'], run, pr
    if t.get('pr_error'):
        return 'stopped', t['pr_error'], run, pr
    if any(i.get('state') in (None, '', 'OPEN') for _, i in prs):
        rw = run.get('rework') or {}
        if R.fixing(rw):
            return 'running', '', run, pr             # its last fix is being checked
        return ('stopped', rw.get('why') or '', run, pr) if rw.get('stopped') else ('merge', '', run, pr)
    if prs:
        return 'stopped', tr('Its pull request was closed without merging'), run, pr
    return 'ended', '', run, None                # tick() looks at the worktree and opens the PR


def view(cfg, store, p):
    """The plan as GET /api/v2/projects/<id>/plan returns it."""
    out = {k: p[k] for k in ('id', 'project_id', 'state', 'goal', 'repos', 'profile', 'par', 'start_when', 'error', 'created_at', 'started_at')}
    profs = _profiles(cfg)
    tasks, spent = [], 0.0
    for t in p['tasks']:
        x = {k: t.get(k) for k in ('id', 'category', 'title', 'body', 'accept', 'repo', 'profile', 'budget_usd', 'deps')}
        x.update(issue_id=t.get('issue_id') or '', status='waiting', text='', run_id='', wid='', pr=None, cost_usd=0.0)
        if p['state'] in ('running', 'paused', 'done'):
            status, text, run, pr = where(store, t)
            x.update(status='running' if status == 'ended' else 'queued' if status == 'waiting' and _claimed(t) else status, text=text or '')
            if run:
                x.update(run_id=run['id'], wid=R.workspace_id(run['id']))
            x['cost_usd'] = round(sum(float(r.get('cost_usd') or 0) for r in R.all_runs(store, issue_id=t['issue_id'])) if t.get('issue_id') else 0, 2)
            spent += x['cost_usd']
            if pr:
                ci = pr[1].get('ci') or {}
                x['pr'] = {'url': pr[0], 'number': int(pr[1].get('number') or pr[0].rstrip('/').rsplit('/', 1)[-1] or 0),
                           'state': pr[1].get('state') or 'OPEN', 'fail': int(ci.get('fail') or 0), 'pending': int(ci.get('pending') or 0)}
        tasks.append(x)
    capped = {k for k, v in profs.items() if E.executor_of(v) == 'claude'}
    out.update(tasks=tasks, rework=bool(p['rework']), split_usd=round(float(p['cost_usd'] or 0), 2), spent_usd=round(spent, 2),
               cap_usd=round(sum(float(t['budget_usd']) for t in p['tasks'] if t['profile'] in capped), 2),
               uncapped=sorted({profs[t['profile']].get('label') or t['profile'] for t in p['tasks'] if t['profile'] in profs and t['profile'] not in capped}),
               max_par=D._caps(cfg)[0], files=(p['progress'] or {}).get('files') or {}, reading=(p['progress'] or {}).get('now') or '')
    return out


# ---------------------------------------------------------------- the background loop

NOTE = N_('This task is one of several the user approved together as a plan for “{goal}”.\n'
          'Commit your work on this branch. Do not push and do not open a pull request: Agent Hub does both once you are finished, '
          'so rule 6 needs no waiting here.\nThe other tasks (someone else does them, leave them alone):\n{others}')


def _note(p, t, base):
    others = '\n'.join(f"- {x['title']} ({x['repo']})" for x in p['tasks'] if x is not t)
    text = tr(NOTE).format(goal=p['goal'][:300], others=others or '-')
    if base:
        text += '\n' + tr('Your branch starts from {base}, the finished but not yet merged work of the task before.', base=base)
    return text


def tick(cfg, store, only=None, look=True):
    """One pass over the plans under way. look=False: skip the calls to GitHub (a click must answer at once)."""
    n = 0
    for r in _db(store).execute("SELECT id, state, pid FROM plan WHERE state IN ('splitting', 'running', 'paused')").fetchall():
        if only and r['id'] != only:
            continue
        if r['state'] == 'splitting':
            _reap(store, r['id'])
            continue
        n += _step(cfg, store, r['id'], look)
    return n


def _reap(store, plan_id):
    """A split whose agent is gone (the hub was restarted) does not stay `splitting` for ever."""
    with _lock:
        p = get(store, plan_id)
        if p['state'] != 'splitting' or plan_id in _procs or time.time() - p['updated_at'] < 30:
            return
        try:
            os.kill(p['pid'] or 0, 0) if p['pid'] else None
            if p['pid'] and time.time() - p['created_at'] < SPLIT_TIMEOUT_S:
                return
        except OSError:
            pass
        _save(store, p, state='failed', error=tr('Interrupted: Agent Hub was restarted'), pid=None)


def _pr_states(urls, store):
    from .board import pr_states
    pr_states(urls, store, PR_TTL, block=True)


def _step(cfg, store, plan_id, look):
    p = get(store, plan_id)
    if look:
        _pr_states([u for t in p['tasks'] for u, _ in _prs(store, t)], store)
        for t in p['tasks']:
            if where(store, t)[0] == 'ended':
                _wrap_up(store, p, t)
    sent = 0
    with _lock:
        p = get(store, plan_id)
        now = {t['id']: where(store, t) for t in p['tasks']}
        news = [t for t in p['tasks'] if now[t['id']][0] == 'done' and not t.get('finished')]
        for t in news:
            t['finished'] = True                    # stays done when the board archives the task later
        if news and not _save(store, p, tasks=p['tasks']):
            return 0
        if all(now[t['id']][0] in SETTLED for t in p['tasks']):
            if p['state'] == 'running' and _save(store, p, state='done'):
                store.add_event('major', 'issue:' + p['tasks'][-1]['issue_id'], tr('Plan finished · {n} tasks', n=len(p['tasks'])), major=True,
                                dedupe='plan|' + p['id'])
            return 0
        if p['state'] != 'running':
            return 0
        ok = SETTLED + (('merge',) if p['start_when'] == 'done' else ())
        busy = sum(now[t['id']][0] in ('queued', 'running', 'ended') for t in p['tasks'])
        busy += sum(1 for t in p['tasks'] if _sending(t, now))
        for t in p['tasks']:
            if busy >= p['par']:
                break
            if now[t['id']][0] != 'waiting' or _sending(t, now) or not all(now[d][0] in ok for d in t['deps']):
                continue
            t['sent_at'] = time.time()
            if not _save(store, p, tasks=p['tasks']):
                break                               # another process took the plan further
            busy += 1
            sent += _send(cfg, store, p, t, now)
    return sent


def _claimed(t):
    return time.time() - float(t.get('sent_at') or 0) < SENT_STALE_S


def _sending(t, now):
    return now[t['id']][0] == 'waiting' and _claimed(t)


def _send(cfg, store, p, t, now):
    base = ''
    if p['start_when'] == 'done':                   # start from the open branch of a task before it in the same repo
        base = next((now[d][2]['branch'] for d in t['deps'] if now[d][0] == 'merge' and now[d][2] and now[d][2]['repo'] == D.repo_key(cfg, t['repo'])), '')
    try:
        D.start(t['issue_id'], t['profile'], budget_usd=t['budget_usd'], repo=t['repo'], note=_note(p, t, base), cfg=cfg, base_from=base or None,
                rework=bool(p['rework']))
        return 1
    except Exception as e:
        t['error'] = (str(e) or type(e).__name__)[:300]
        t.pop('sent_at', None)
        _save(store, p, tasks=p['tasks'])
        store.add_event('needs_attention', 'issue:' + t['issue_id'], tr('Could not start · {v0}: {error}', v0=t['title'][:40], error=t['error'])[:200],
                        dedupe=f"plan|{p['id']}|{t['id']}|{int(time.time())}")
        return 0


def _wrap_up(store, p, t):
    """A run that ended well: its commits become a draft pull request; without any the task is finished as it is."""
    run = _last_run(store, t)
    done, error = False, ''
    for d, branch in RP.branches(run) if run else []:
        try:
            base, ref = G.resolve_base(d)
            if not G.log_oneline(d, ref):
                if G.dirty(d):
                    error = tr('It ended without committing its changes')
                continue
            if not G.has_remote(d) or not G.gh_bin():
                error = tr('No pull request: ') + (tr('This repo has no origin remote') if not G.has_remote(d) else tr('GitHub CLI (gh) is not installed'))
                continue
            with G.busy(d):
                pr = G.pr_for_branch(d, branch, ttl=0)
                if not pr:
                    G.push(d, base)
                    pr = G.pr_create(d, base, branch, t['title'], _pr_body(t, run))
            RP.add(store, run['id'], pr.get('url'))
            store.pr_put(pr['url'], {**(store.pr_get(pr['url'])[0] or {}), 'url': pr['url'], 'number': pr.get('number') or 0,
                                     'state': pr.get('state') or 'OPEN', 'title': t['title'], 'branch': branch})
            done = True
        except G.GitOpError as e:
            error = tr('No pull request: ') + e.msg
    with _lock:
        cur = get(store, p['id'])
        x = next((x for x in cur['tasks'] if x['id'] == t['id']), None)
        if x is not None and not done:
            x.update({'pr_error': error[:300]} if error else {'finished': True})
            _save(store, cur, tasks=cur['tasks'])
            if error:
                store.add_event('needs_attention', 'issue:' + t['issue_id'], tr('Needs you · {v0}: {v1}', v0=t['title'][:40], v1=error)[:200],
                                dedupe=f"plan|{p['id']}|{t['id']}|pr|{run.get('turn') or 1}")


def _pr_body(t, run):
    parts = [t['body']] if t['body'] else []
    if t['accept']:
        parts.append(tr('**Done when:** ') + t['accept'])
    if (run.get('last_text') or '').strip():
        parts += [tr('## Latest report'), run['last_text'].strip()]
    return '\n\n'.join(parts) + '\n'
