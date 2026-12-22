"""Development-only mock of GET /api/v2/events (docs/api-v3.md § Q), for scripts/dev/mock_api.py.

The rows are the bell's events of the fixture plus a made-up history (merges, moves, starts, progress notes, turn ends
over several days). The filtering and paging rules are the real route's (agent_hub.timeline). All data is fictional.
"""

import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
from agent_hub import timeline as T  # noqa: E402  (pure parts only: the kinds, the cursor)

UNHANDLED = object()


def pr(repo, number, title):
    return {'url': f'https://github.com/{repo}/pull/{number}', 'repo': repo, 'number': number, 'title': title}


HUB12 = pr('example/agent-hub', 12, 'Local agent dashboard')
# minutes ago, kind, task, fields
HISTORY = (
    (6, 'merged', 'i_ip_dash', {'pr': HUB12}),
    (22, 'ci_red', 'i_be3150', {'pr': pr('acme/acme-backend', 3150, 'Renumber the catalog migrations'),
                                'ci': {'fail': 1, 'pass': 8, 'failed': ['lint']}}),
    (31, 'needs_attention', 'i_local_0f0f0f0f', {'wants': {'kind': 'approval', 'tool': 'Bash', 'summary': 'pnpm db:migrate'}}),
    *((40 + 25 * n, 'turn_done', 'i_ip_dash', {}) for n in range(7)),
    (112, 'progress', 'i_hub12', {'progress': '72', 'detail': 'running the tests'}),
    (134, 'review', 'i_shop033', {'pr': pr('acme/acme-h5', 3145, 'Keep EUR orders in EUR')}),
    (212, 'start', 'i_h1_fe', {'by': 'codex', 'claimed': True}),
    (1500, 'done', 'i_codex_cli', {}),
    *((1560 + 11 * n, 'turn_done', 'i_codex_cli', {}) for n in range(12)),
    (1800, 'needs_attention', 'i_acme1924', {'detail': 'Which banner should signed-out users see?'}),
    (2900, 'merged', 'i_ip_fe', {'pr': pr('example/agent-hub', 11, 'Card footer shows the PR')}),
    (4400, 'done', 'i_be_release', {}),
    *((4500 + 37 * n, 'turn_done' if n % 9 else 'needs_attention', ('i_hub12', 'i_shop033', 'i_acme1924')[n % 3], {})
      for n in range(260)),
)


class TimelineMock:
    def __init__(self, mock):
        self.mock = mock
        self.start = time.time()

    def rows(self, issues):
        out = []
        for n, (ago, kind, iid, extra) in enumerate(HISTORY):
            if iid in issues:
                out.append({'id': 50000 - n, 'ts': self.start - ago * 60, 'kind': kind, 'issue_id': iid,
                            'text': f"{kind} · {issues[iid]['title']}", **extra})
        return out

    def page(self, board, q):
        def one(name):
            return (q.get(name) or [''])[0].strip()
        kinds = T.parse_kinds(one('kinds'))
        limit = max(1, min(int(one('limit') or T.LIMIT), T.LIMIT_MAX))
        issues = {i['id']: i for i in board['issues']
                  if (not one('space') or i.get('space') == one('space'))
                  and (not one('project') or i.get('project_id') == one('project'))
                  and (not one('issue') or i['id'] == one('issue'))}
        rows = [e for e in self.rows(issues) if not kinds or e['kind'] in kinds]
        rows.sort(key=lambda e: (-e['ts'], -e['id']))
        if one('before'):
            at = T._cursor(one('before'))
            rows = [e for e in rows if (e['ts'], e['id']) < at]
        last = rows[limit - 1] if len(rows) > limit else None
        return {'events': rows[:limit], 'next': f"{last['ts']!r}:{last['id']}" if last else None}

    def handle(self, method, seg, q, board):
        if method == 'GET' and seg == ['events']:
            try:
                return self.page(board(), q)
            except ValueError as e:
                raise self.mock.err(400, str(e)) from None
        return UNHANDLED
