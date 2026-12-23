"""Development-only mock of "Split into tasks" (docs/api-v3.md § R), for scripts/dev/mock_api.py.

Splitting takes SPLIT_S and always answers with the same made-up plan. Starting it creates the tasks on the mock board and
shows them half done; nothing moves on by itself. POST /api/v2/_mock/plan {project_id, state} puts a requirement straight
into one state: splitting | failed | ready | run | stopped | asks. All data is fictional.
"""

import itertools
import time

UNHANDLED = object()
SPLIT_S = 2.5
MAX_PAR = 2
REPOS = ('backend', 'h5')
TASKS = (
    ('t1', 'backend', 'Coupon table and check endpoint', 'opus', 3, (), 'backend',
     'Add the coupon table. The endpoint says whether a coupon applies, how much it takes off, and why not.',
     'The endpoint tests cover expired, used up and below the minimum'),
    ('t2', 'backend', 'Take the coupon off when the order is placed, and never twice', 'opus', 3, ('t1',), 'backend',
     'Order and coupon change in one transaction; cancelling the order gives the coupon back.', 'Of two requests with one coupon only one succeeds'),
    ('t3', 'frontend', 'Enter a coupon in the cart and show what it saves', 'sonnet', 2, ('t1',), 'h5',
     'The field, its error messages and the savings line, as drawn in the design.', 'All three errors show; nothing overflows on a phone'),
    ('t4', 'docs', 'Update the API docs', 'sonnet', 1, ('t1',), 'backend', 'Request, answer and error codes of the coupon endpoints.', 'The examples in the docs run as they are'),
    ('t5', 'qa', 'End to end: get a coupon, use it, refund it', 'codex', 2, ('t2', 't3'), 'h5', 'Walk the three paths on the real pages.', 'All three paths pass'),
)
PR = 'https://github.com/acme/acme-h5/pull/'
AT = {
    'run': {'t1': ('done', '', 41, 1.9), 't2': ('running', '', 0, 1.2), 't3': ('merge', '', 43, 1.1), 't4': ('running', '', 0, 0.4)},
    'stopped': {'t1': ('done', '', 41, 1.9), 't2': ('stopped', 'Its budget is used up', 0, 3.0), 't3': ('done', '', 43, 1.6), 't4': ('done', '', 42, 0.7)},
    'asks': {'t1': ('done', '', 41, 1.9), 't2': ('asks', 'May the order table get a new column?', 0, 0.8), 't3': ('merge', '', 43, 1.1), 't4': ('done', '', 42, 0.7)},
}


class Err(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code, self.msg = code, msg


class PlansMock:
    def __init__(self, mock):
        self.mock, self.plans, self.ids = mock, {}, itertools.count(1)

    def new(self, pid, body, state='splitting'):
        now = time.time()
        p = {'id': f'pl_{next(self.ids)}', 'project_id': pid, 'state': state, 'goal': body.get('goal') or 'Pay with a coupon in the cart',
             'repos': body.get('repos') or list(REPOS), 'profile': body.get('profile') or 'opus', 'par': 2, 'max_par': MAX_PAR, 'start_when': 'merged',
             'rework': False, 'tasks': [], 'split_usd': 0.0, 'spent_usd': 0.0, 'error': None, 'files': {}, 'reading': '', 'created_at': now, 'started_at': None}
        self.plans[pid] = p
        return p

    def ready(self, p):
        p.update(state='ready', split_usd=0.34, tasks=[
            {'id': i, 'category': c, 'title': t, 'body': b, 'accept': a, 'repo': r, 'profile': w, 'budget_usd': u, 'deps': list(d), 'issue_id': '',
             'status': 'waiting', 'text': '', 'run_id': '', 'wid': '', 'pr': None, 'cost_usd': 0.0} for i, c, t, w, u, d, r, b, a in TASKS])

    def create(self, p):
        for t in p['tasks']:
            out = self.mock.handle('POST', '/api/v2/issues', {}, {'title': t['title'], 'body': t['body'], 'project_id': p['project_id'],
                                                                  'repo': t['repo'], 'category': t['category']})
            t['issue_id'] = out['issue_id']

    def at(self, p, where):
        p.update(state='running', started_at=time.time())
        for t in p['tasks']:
            status, text, pr, cost = AT[where].get(t['id'], ('waiting', '', 0, 0.0))
            wid = f'w_plan_{t["id"]}' if status not in ('waiting', 'done') else ''
            t.update(status=status, text=text, cost_usd=cost, run_id='r_plan' if wid else '', wid=wid,
                     pr={'url': f'{PR}{pr}', 'number': pr, 'state': 'MERGED' if status == 'done' else 'OPEN', 'fail': 0, 'pending': 0} if pr else None)
            if status == 'running':
                i = self.mock.issue(t['issue_id'])
                i['column'] = 'running'
                i['claims'] = [{'session': 's', 'agent': 'claude', 'issue_id': i['id'], 'issue_key': '', 'requirement_id': None, 'requirement': '',
                                'theme': None, 'text': 'Writing the tests' if t['id'] == 't2' else 'Filling in the error codes',
                                'progress': '64' if t['id'] == 't2' else '38', 'updated_at': time.time()}]

    def view(self, p):
        if p['state'] == 'splitting':
            took = time.time() - p['created_at']
            if took > SPLIT_S and not p.get('held'):
                self.ready(p)
            else:
                done = {r: n for r, n, after in zip(p['repos'], (9, 4, 2), (0, 1, 1.5), strict=False) if took > after or p.get('held')}
                p.update(files=done, reading=list(done)[-1] if done else '')
        capped = [t for t in p['tasks'] if t['profile'] != 'codex']
        return {**{k: v for k, v in p.items() if k != 'held'}, 'spent_usd': round(sum(t['cost_usd'] for t in p['tasks']), 2),
                'cap_usd': sum(t['budget_usd'] for t in capped), 'uncapped': ['Codex gpt-6.3'] if len(capped) < len(p['tasks']) else []}

    def by_id(self, plan_id):
        p = next((p for p in self.plans.values() if p['id'] == plan_id and p['state'] != 'dropped'), None)
        if not p:
            raise Err(404, 'No such plan')
        return p

    def handle(self, method, seg, q, body):
        if len(seg) == 3 and seg[0] == 'projects' and seg[2] == 'plan':
            if method == 'GET':
                p = self.plans.get(seg[1])
                return {'plan': self.view(p) if p and p['state'] != 'dropped' else None}
            if not body.get('repos'):
                raise Err(400, 'Choose at least one repo')
            return {'plan': self.view(self.new(seg[1], body))}
        if method == 'POST' and seg == ['_mock', 'plan']:
            p, state = self.new(body['project_id'], {}), body['state']
            if state == 'splitting':
                p['held'] = True
            elif state == 'failed':
                p.update(state='failed', error='The split used up its $1')
            else:
                self.ready(p)
                if state in AT:
                    self.create(p)
                    self.at(p, state)
            return {'plan': self.view(p)}
        if len(seg) < 2 or seg[0] != 'plans':
            return UNHANDLED
        p = self.by_id(seg[1])
        if method == 'PATCH':
            for k in ('par', 'start_when', 'rework'):
                if k in body:
                    p[k] = body[k]
            if 'tasks' in body:
                p['tasks'] = [{**next((t for t in p['tasks'] if t['id'] == n['id']), p['tasks'][0]), **n} for n in body['tasks']]
        elif seg[2:] == ['start']:
            self.create(p)
            self.at(p, 'run')
        elif seg[2:] == ['save']:
            self.create(p)
            p['state'] = 'saved'
        elif seg[2:] == ['drop']:
            p['state'] = 'dropped'
        elif seg[2:] == ['pause']:
            p['state'] = 'paused' if body.get('on') else 'running'
        elif len(seg) == 5 and seg[4] in ('skip', 'resume'):
            t = next(t for t in p['tasks'] if t['id'] == seg[3])
            t.update(status='skipped' if seg[4] == 'skip' else 'running', text='')
        else:
            return UNHANDLED
        return {'plan': self.view(p)}
