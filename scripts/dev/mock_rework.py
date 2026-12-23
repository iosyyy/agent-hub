"""Mock data and routes of auto rework (docs/api-v3.md § Auto rework): one task per state of the PR card."""
import copy
import time

STATES = ('off', 'fix', 'rev', 'ok', 'stop', 'desk')
TITLE = 'Enter a coupon in the cart and show the discount'
URL = 'https://github.com/example/shop-web/pull/43'
EMPTY = {'on': False, 'max': 3, 'stopped': False, 'why': '', 'rounds': []}


def _iso(ts):
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(ts))


def _round(n, now, since, at, ended=None, state='fixed', kind='ci', text='', checks=(), comments=0):
    return {'n': n, 'since': now - since * 60, 'at': now - at * 60, 'ended_at': now - ended * 60 if ended is not None else None,
            'kind': kind, 'text': text, 'state': state, 'checks': list(checks), 'comments': comments, 'conflict': False}


def task(tmpl, run_ws, iid, state, now, words):
    """A copy of `tmpl` whose only conversation is in one of STATES. `words` replaces the sample texts: title, note, said, why."""
    ci = _round(1, now, 48, 47, 41, checks=['e2e', 'lint'])
    ok, bad = {'pass': 9, 'fail': 0, 'pending': 0, 'at': _iso(now - 60)}, {'pass': 7, 'fail': 2, 'pending': 0, 'failed': ['e2e', 'lint'], 'at': _iso(now - 48 * 60)}
    title = words.get('title') or TITLE
    note = words.get('note') or 'e2e: no message when the coupon has expired; lint: 1 unused variable'
    said = words.get('said') or 'The discount is not rounded per currency; hide the field in an empty cart'
    why = words.get('why') or 'Stuck on the same check each time: e2e'
    checks, review, merge, rework, run_state = {
        'off': (bad, '', 'BLOCKED', EMPTY, 'done'),
        'desk': (bad, '', 'BLOCKED', None, None),
        'fix': ({'pass': 3, 'fail': 0, 'pending': 4}, '', 'BLOCKED',
                {**EMPTY, 'on': True, 'rounds': [_round(1, now, 5, 4, state='fixing', text=note, checks=['e2e', 'lint'])]}, 'running'),
        'rev': (ok, 'CHANGES_REQUESTED', 'BLOCKED',
                {**EMPTY, 'on': True, 'rounds': [ci, _round(2, now, 6, 5, state='fixing', kind='review', text=said, comments=2)]}, 'running'),
        'ok': (ok, 'APPROVED', 'CLEAN', {**EMPTY, 'on': True, 'rounds': [ci, _round(2, now, 30, 29, 12, kind='review', text=said, comments=2)]}, 'done'),
        'stop': ({**bad, 'fail': 1, 'failed': ['e2e']}, '', 'BLOCKED',
                 {**EMPTY, 'on': True, 'stopped': True, 'why': why, 'rounds': [
                     _round(1, now, 48, 47, 41, checks=['lint']), _round(2, now, 40, 39, 28, state='failed', checks=['e2e']),
                     _round(3, now, 27, 26, 10, state='failed', checks=['e2e'])]}, 'done'),
    }[state]
    w = copy.deepcopy(run_ws)
    pr = {'url': URL, 'repo': 'example/shop-web', 'number': 43, 'title': title, 'state': 'OPEN', 'draft': False, 'ci': dict(checks),
          'review': review, 'merge_state': merge, 'branch': 'hub/coupon', 'updated_at': _iso(now - 60)}
    w.update(id='w_' + iid, native_id=iid, model='Sonnet 5.5', vendor='claude', live=run_state == 'running', state=run_state or 'idle', branch='hub/coupon',
             worktree='shop-web/.claude/worktrees/hub-coupon', progress=None, report='', prs=[pr], last_at=now - 60)
    if state == 'desk':
        w.update(source='desktop', run=None, model='Opus 5.6')
    else:
        w['run'] = {**w['run'], 'id': 'r_' + iid, 'state': run_state, 'cost_usd': 1.3, 'budget_usd': 2, 'permission_mode': 'auto', 'started_at': now - 3600,
                    'ended_at': None if run_state == 'running' else now - 600, 'error': '', 'branch': 'hub/coupon', 'worktree': w['worktree'],
                    'rework': copy.deepcopy(rework)}
    red = state in ('off', 'stop', 'desk')
    return {**copy.deepcopy({k: v for k, v in tmpl.items() if k not in ('workspaces', 'docs', 'runs')}), 'id': iid, 'title': title,
            'workspaces': [w], 'docs': [], 'runs': [], 'children': [], 'relations': [], 'parent_id': None, 'claims': [], 'needs': None, 'last_step': '',
            'approvals': [], 'run_requests': [], 'context': None, 'column_source': 'derived', 'archived': False, 'ci_red': red,
            'column': 'attention' if red else 'review' if state == 'ok' else 'running', 'last_at': now - 60}


def column(i):
    """The column auto rework puts a task in, or None when it does not decide."""
    for w in i['workspaces']:
        rw = (w.get('run') or {}).get('rework') or {}
        if rw.get('rounds') and rw['rounds'][-1]['state'] == 'fixing':
            return 'running'
        if rw.get('stopped'):
            return 'attention'
    return None


def handle(mock, seg, body, run_seconds):
    """POST runs/<id>/rework[/send]; returns the run, or None when the route is another one."""
    if len(seg) not in (3, 4) or seg[0] != 'runs' or seg[2] != 'rework':
        return None
    r = mock.find_run(seg[1])
    i, w = next((i, w) for i in mock.b['issues'] for w in i['workspaces'] if w.get('run') is r)
    rw = r.setdefault('rework', copy.deepcopy(EMPTY))
    if len(seg) == 3:
        rw['on'] = bool(body.get('on'))
        if r['state'] == 'stopped' and rw['rounds'] and rw['rounds'][-1]['state'] == 'fixing':
            rw['rounds'][-1].update(state='failed', ended_at=time.time())
        if len(rw['rounds']) < rw['max']:
            rw.update(stopped=False, why='')
        return r
    failed = next((p['ci'].get('failed') for p in w['prs'] if (p.get('ci') or {}).get('fail')), None)
    if not failed:
        raise mock.err(409, 'Nothing to fix on this PR')
    now = time.time()
    rw['rounds'].append(_round(len(rw['rounds']) + 1, now, 0, 0, state='fixing', checks=failed))
    rw.update(stopped=False, why='', max=max(rw['max'], len(rw['rounds'])))
    r.update(state='running', ended_at=None, _until=now + run_seconds)
    w.update(live=True, state='running')
    i['ci_red'] = False
    return r
