"""Development-only mock of the Today page and the PRs page data (docs/api-v3.md § N), for scripts/dev/mock_api.py.

Board additions on every GET /api/v2/board: one task marked Maybe stuck, the failed checks' names on the fixture's
red PR, a diff size on a PR that waits for review, three more open PRs (CI running, draft, approved) and six merged
ones. GET /api/v2/today is composed by the real agent_hub.today from that board, a made-up done log and a made-up
spend (with hours, which the real server does not have yet); POST /api/v2/today/seen moves seen_at and
POST /api/v2/_mock/today-reset (e2e only) puts it back. All data is fictional.
"""

import copy
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
from agent_hub import today as T  # noqa: E402  (pure: the same rows as the real page)

UNHANDLED = object()
STUCK_TASK = 'i_assistant_fx'
STUCK_MIN = 42
RED_PR = 3150
SIZED_PR = 3145
# percent of the busiest hour, per local hour of day
HOUR_SHAPE = (5, 3, 0, 0, 0, 0, 8, 22, 40, 65, 50, 30, 70, 90, 60, 45, 35, 20, 25, 30, 20, 10, 5, 0)
SPEND_SHARE = (('claude', 'Opus', 0.64), ('openai', 'Codex', 0.27), ('gemini', 'Gemini', 0.09))
# kind, task, hours ago, PR url of a merge
DONE_LOG = (
    ('merged', 'i_ip_dash', 2, 'https://github.com/example/agent-hub/pull/12'),
    ('done', 'i_be_release', 3, None),
    ('review', 'i_shop033', 5, None),
    ('done', 'i_codex_cli', 6, None),
    ('review', 'i_acme1924', 7, None),
)
# repo, number, title, task, owner model, extra fields, minutes since the last update
OPEN_EXTRA = (
    ('example/agent-hub', 8, 'Listen right after binding', 'i_ip_dash', 'Fable 5.2',
     {'ci': {'pass': 7, 'fail': 0, 'pending': 2}, 'merge_state': 'BLOCKED'}, 12),
    ('acme/acme-h5', 31, 'Welcome page fixes', 'i_acme1924', 'Sonnet 5.5',
     {'draft': True, 'ci': {}, 'merge_state': 'DRAFT'}, 60),
    ('acme/acme-data', 4, 'Cache the catalog index', 'i_codex_ckb', '',
     {'ci': {'pass': 6, 'fail': 0}, 'review': 'APPROVED', 'merge_state': 'CLEAN'}, 95),
)
# repo, number, title, task, hours since the merge
MERGED = (
    ('example/agent-hub', 12, 'Local agent dashboard', 'i_ip_dash', 2),
    ('example/agent-hub', 11, 'Card footer shows the PR', 'i_ip_fe', 5),
    ('acme/acme-h5', 3123, 'Welcome banner fits narrow screens', 'i_local_0f0f0f0f', 26),
    ('acme/acme-backend', 3046, 'Release notes for the orders API', 'i_be_release', 50),
    ('example/agent-hub', 9, 'Hook reports group by task', 'i_ip_be', 74),
    ('acme/acme-h5', 3101, 'Hover card reads the catalog', 'i_acme1924', 120),
)


def _iso(ts):
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(ts))


def _pr(repo, number, title, issue_id, model, now, ago_min, **kw):
    return {'url': f'https://github.com/{repo}/pull/{number}', 'repo': repo, 'number': number, 'title': title,
            'state': 'OPEN', 'draft': False, 'ci': {}, 'review': '', 'merge_state': '',
            'branch': f'hub/pr-{number}', 'updated_at': _iso(now - ago_min * 60), 'issue_id': issue_id,
            'owner': {'title': title, 'model': model, 'native_id': f'mock-pr-{number}', 'vendor': ''}, **kw}


class TodayMock:
    def __init__(self, mock, board):
        self.mock = mock
        self.board = board              # () -> the board as GET /api/v2/board answers it
        self.start = time.time()
        self.seen_at = self.start - 20 * 3600
        self.unseen = {e['id'] for e in mock.b['events'] if not e.get('seen')}

    def decorate_board(self, out):
        now = out['now']
        for i in out['issues']:
            if i['id'] == STUCK_TASK and i['column'] == 'running' and not i.get('archived'):
                i['stuck'], i['stuck_min'] = True, STUCK_MIN
        red = {'failed': ['lint', 'unit'], 'log_url': 'https://github.com/acme/acme-backend/actions/runs/1'}
        for p in out['prs'] + [p for i in out['issues'] for w in i['workspaces'] for p in w.get('prs', [])]:
            if p.get('number') == RED_PR:
                p['ci'] = {**p.get('ci', {}), **red}
            if p.get('number') == SIZED_PR:
                p['additions'], p['deletions'] = 412, 88
        ids = {i['id'] for i in out['issues']}
        out['prs'] = out['prs'] + [_pr(repo, n, title, iid, model, now, ago, **kw)
                                   for repo, n, title, iid, model, kw, ago in OPEN_EXTRA if iid in ids]
        out['merged_prs'] = [_pr(repo, n, title, iid, '', now, h * 60, state='MERGED',
                                 merged_at=_iso(self.start - h * 3600))
                             for repo, n, title, iid, h in MERGED if iid in ids]

    def spend(self, now):
        hour = time.localtime(now).tm_hour
        hours = [round(v * 0.012, 2) if h <= hour else 0.0 for h, v in enumerate(HOUR_SHAPE)]
        total = round(sum(hours), 2)
        return {'total_usd': total, 'hours': hours,
                'by': [{'vendor': v, 'label': label, 'usd': round(total * share, 2)} for v, label, share in SPEND_SHARE]}

    def today(self, q):
        b = self.board()
        now = b['now']
        space = (q.get('space') or [''])[0]
        issues = copy.deepcopy([i for i in b['issues'] if not i.get('archived') and (not space or i.get('space') == space)])
        for i in issues:                      # the fixture's sessions are dated: show the running ones as recent
            for n, w in enumerate(i['workspaces']):
                if w.get('state') == 'running' and now - w.get('last_at', 0) > 86400:
                    w['last_at'] = now - 240 - 60 * n
            if i['id'] == 'i_hub12' and not i.get('claims'):
                i['claims'] = [{'text': 'Running the tests', 'progress': '72', 'updated_at': now - 240, 'live': True}]
        raw = (q.get('since') or [''])[0]
        since = float(raw) if raw else self.seen_at
        log = [{'ts': self.start - h * 3600, 'kind': kind, 'issue_id': iid, **({'url': url} if url else {})}
               for kind, iid, h, url in DONE_LOG]
        return T.compose(issues, log, since, self.seen_at, self.spend(now), now)

    def handle(self, method, seg, q, body):
        if method == 'GET' and seg == ['today']:
            return self.today(q)
        if method == 'POST' and seg == ['today', 'seen']:
            self.seen_at = time.time()
            for e in self.mock.b['events']:
                e['seen'] = True
            return {'ok': True, 'seen_at': self.seen_at}
        if method == 'POST' and seg == ['_mock', 'today-reset']:
            # e2e only: back to the state at start, so a test that marked everything as seen leaves no trace
            self.seen_at = self.start - 20 * 3600
            for e in self.mock.b['events']:
                if e['id'] in self.unseen:
                    e['seen'] = False
            return {'ok': True}
        return UNHANDLED
