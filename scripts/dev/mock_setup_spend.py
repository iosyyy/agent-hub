"""Development-only mock routes for the Setup check (/setup) and Spend (/spend) pages. NOT part of the product.

Hooked into scripts/dev/mock_api.py with a few marked lines (Mock.__init__, Mock.handle). Replies follow
agent_hub/server/routes_setup.py and routes_spend.py (docs/api-v3.md § N, § O), seeded with what the designs draw:
setup has Codex waiting for trust, Antigravity waiting for a restart and Gemini CLI not installed; spend is a week of
$41.80 over three vendors. All names are fictional (the requirement names come from the fixture board).

    GET  /api/v2/setup[?fresh=1]            POST /api/v2/setup/install {agent, dry_run?}
    GET  /api/v2/spend?range=today|7d|30d   POST /api/v2/executors/<name>/check
"""

import copy
import time

UNHANDLED = object()
AGENTS = ('claude', 'codex', 'antigravity', 'gemini')
FILES = {
    'claude': [{'path': '~/.claude/settings.json', 'change': 'update', 'backup': True}],
    'codex': [{'path': '~/.codex/hooks.json', 'change': 'update', 'backup': True},
              {'path': '~/.codex/config.toml', 'change': 'update', 'backup': True}],
    'antigravity': [{'path': '~/.gemini/config/plugins/agent-hub/plugin.json', 'change': 'create', 'backup': False},
                    {'path': '~/.gemini/config/plugins/agent-hub/hooks.json', 'change': 'create', 'backup': False}],
    'gemini': [{'path': '~/.gemini/settings.json', 'change': 'update', 'backup': True}],
}
COMMANDS = {'claude': ['claude mcp add -s user agent-hub -- /usr/bin/python3 ~/.local/share/agent-hub/current/bin/hub mcp']}
NOTES = {'antigravity': ['Restart Antigravity to load the agent-hub plugin']}

# design T3: a week, Wednesday to Tuesday; each vendor's share of its own week per day (the drawn bar heights)
WEEK = {'claude': (30, 45, 38, 10, 22, 50, 40), 'openai': (10, 12, 20, 4, 6, 18, 14), 'gemini': (0, 0, 0, 0, 5, 8, 10)}
WEEK_COST = {'claude': 30.00, 'openai': 8.60, 'gemini': 3.20}
REQUIREMENTS = [  # (fixture project id or None for Unsorted, tasks, tokens, cost)
    ('p_agent-hub', 4, 14_100_000, 15.20), ('p_ACME-1949', 6, 9_800_000, 11.40),
    ('p_orders', 3, 6_000_000, 7.10), (None, 12, 8_300_000, 8.10)]
TIERS = [('opus', 'Opus', 'claude', 18, 20_400_000, 27.90), ('sonnet', 'Sonnet', 'claude', 7, 4_200_000, 2.10),
         ('codex', 'Codex', 'openai', 22, 9_100_000, 8.60), ('gemini', 'Gemini', 'gemini', 3, 4_500_000, 3.20)]
# (model, vendor, slot, share of its vendor's cost, share of its vendor's tokens)
MODELS = [('claude-opus-5-5', 'claude', 0, 0.72, 0.70), ('gpt-6.3-astra', 'openai', 1, 1.0, 1.0),
          ('claude-fable-5-2', 'claude', 2, 0.20, 0.14), ('gemini-4-neon', 'gemini', 3, 1.0, 1.0),
          ('claude-sonnet-5-5', 'claude', 4, 0.07, 0.12), ('claude-haiku-5-5', 'claude', None, 0.01, 0.04)]
VENDOR_TOKENS = {'claude': 24_600_000, 'openai': 9_100_000, 'gemini': 4_500_000}
PLAN = {'claude': 0.06, 'openai': 0.05, 'gemini': 0.0}        # plan money per list-price dollar
SESSIONS = [('Split the core into modules', 'claude', 'i_hub12', 0.17), ('Checkout page keeps the coupon', 'claude', None, 0.12),
            ('Nightly review', 'openai', None, 0.09), ('Orders total reads the counter table', 'openai', 'i_acme1949', 0.07),
            ('Search box on the catalog', 'gemini', None, 0.05)] + [(f'Small fix {n}', 'claude', None, 0.03) for n in range(1, 9)]
WEEK_TOTAL, WEEK_TOKENS, TOP_TASK = 41.80, 38_200_000, ('i_hub12', 3.10)


class Err(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code
        self.msg = msg


def _row(rid, kind, state, **facts):
    return {'id': rid, 'kind': kind, 'state': state, **facts}


class SetupSpendMock:
    def __init__(self, mock):
        self.mock = mock
        self.checked_at = time.time()
        self.tested = {'claude': time.time() - 120}
        self.installed = {'claude', 'codex', 'antigravity'}

    # ---- setup ---------------------------------------------------------------------------------------
    def groups(self):
        hooks = {
            'claude': _row('claude.hooks', 'hooks', 'ok', agent='claude', events=7, file='~/.claude/settings.json'),
            'codex': _row('codex.hooks', 'hooks', 'attention', reason='trust', action='how', agent='codex', events=7,
                          file='~/.codex/hooks.json'),
            'antigravity': _row('antigravity.hooks', 'hooks', 'attention', reason='restart', action='how',
                                agent='antigravity', events=4, file='~/.gemini/config/plugins/agent-hub/hooks.json')}
        mcp = {
            'claude': _row('claude.mcp', 'mcp', 'ok', agent='claude', name='agent-hub', tools=23),
            'codex': _row('codex.mcp', 'mcp', 'ok', agent='codex', name='agent-hub', pre_approved=True),
            'antigravity': _row('antigravity.mcp', 'mcp', 'ok', agent='antigravity', name='agent-hub', shared=True)}

        def runs(agent, version):
            r = _row(f'{agent}.runs', 'runs', 'ok', action='test', agent=agent, executor=agent, binary=agent,
                     version=version)
            if agent in self.tested:
                r.update(tested_at=self.tested[agent], test_ok=True)
            return r
        if 'gemini' in self.installed:
            gemini = _row('gemini.cli', 'gemini', 'ok', action='test', agent='gemini', executor='gemini', events=6,
                          mcp=True, version='0.74.1')
        else:
            gemini = _row('gemini.cli', 'gemini', 'missing', reason='not_installed', action='install', agent='gemini',
                          version='0.74.1')
        return [
            {'id': 'claude', 'label': 'Claude Code', 'vendor': 'claude',
             'rows': [hooks['claude'], mcp['claude'], runs('claude', '2.1.40')]},
            {'id': 'codex', 'label': 'Codex', 'vendor': 'openai',
             'rows': [hooks['codex'], mcp['codex'], runs('codex', '0.177.3')]},
            {'id': 'antigravity', 'label': 'Antigravity / Gemini', 'vendor': 'gemini',
             'rows': [hooks['antigravity'], mcp['antigravity'], gemini]},
            {'id': 'hub', 'label': '', 'vendor': None, 'rows': [
                _row('hub.data', 'data', 'ok', path='~/.claude/live-hub', db_version=12, size_bytes=48 * 1024 * 1024),
                _row('hub.proxy', 'proxy', 'ok', ports=[18810, 18889]),
                _row('hub.github', 'github', 'ok', cli=True, signed_in=True, refreshed_at=time.time() - 190)]},
        ]

    def status(self, fresh):
        if fresh:
            self.checked_at = time.time()
        groups = self.groups()
        rows = [r for g in groups for r in g['rows']]
        return {'checked_at': self.checked_at, 'now': time.time(),
                'counts': {s: sum(1 for r in rows if r['state'] == s) for s in ('ok', 'attention', 'missing')},
                'hooks_installed': any(r.get('events') for r in rows), 'groups': groups}

    def install(self, body):
        agent = body.get('agent')
        if agent not in AGENTS:
            raise Err(400, 'agent can only be claude / codex / antigravity / gemini')
        dry = body.get('dry_run', True)
        if not isinstance(dry, bool):
            raise Err(400, 'dry_run can only be true / false')
        out = {'ok': True, 'agent': agent, 'dry_run': dry, 'files': copy.deepcopy(FILES[agent]),
               'commands': list(COMMANDS.get(agent, [])), 'notes': list(NOTES.get(agent, []))}
        if not dry:
            self.installed.add(agent)
            out['done'] = [('backup ' if f['backup'] else 'wrote ') + f['path'] for f in out['files']]
        return out

    # ---- spend ---------------------------------------------------------------------------------------
    @staticmethod
    def parts(vendors):
        """A day's or an hour's {model: {cost, plan, tokens}} from its cost per vendor."""
        out = {}
        for m, v, _, share, tshare in MODELS:
            c = vendors.get(v, 0) * share
            if c > 0:
                out[m] = {'cost': round(c, 4), 'plan': round(c * PLAN[v], 4),
                          'tokens': int(VENDOR_TOKENS[v] * tshare * vendors[v] / WEEK_COST[v])}
        return out

    def spend_day(self, day):
        month = {d['day']: d for d in self.spend('30d')['by_day']}
        d = month.get(day)
        hours = []
        for h in range(24):
            k = (max(0, 8 - abs(h - 15)) / 64) if d else 0
            vs = {v: c * k for v, c in (d or {'vendors': {}})['vendors'].items()}
            parts = self.parts(vs) if k else {}
            hours.append({'hour': h, 'models': parts, **{x: round(sum(p[x] for p in parts.values()), 4) for x in ('cost', 'plan', 'tokens')}})
        return {'day': day, 'cost': d['cost'] if d else 0, 'tokens': sum(h['tokens'] for h in hours), 'hours': hours, 'kept': bool(d)}

    def spend(self, rng):
        if rng not in ('today', '7d', '30d'):
            raise Err(400, 'range can only be today / 7d / 30d')
        n = {'today': 1, '7d': 7, '30d': 30}[rng]
        lt = time.localtime()
        noon = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 12, 0, 0, 0, 0, -1))
        days = []
        for i in range(n - 1, -1, -1):
            k = 6 - (i % 7)                       # the last 7 days are the drawn week; earlier weeks repeat it, quieter
            f = 1.0 if i < 7 else 0.6
            vendors = {v: round(WEEK_COST[v] * WEEK[v][k] / sum(WEEK[v]) * f, 2) for v in WEEK}
            cost = round(sum(vendors.values()), 2)
            days.append({'day': time.strftime('%Y-%m-%d', time.localtime(noon - 86400 * i)), 'cost': cost,
                         'tokens': int(WEEK_TOKENS * cost / WEEK_TOTAL), 'vendors': vendors,
                         'plan': round(sum(c * PLAN[v] for v, c in vendors.items()), 4), 'models': self.parts(vendors)})
        total = WEEK_TOTAL if rng == '7d' else round(sum(d['cost'] for d in days), 2)
        f = total / WEEK_TOTAL
        cost_of = {v: sum(d['vendors'][v] for d in days) for v in WEEK_COST}
        models = []
        for m, v, slot, share, tshare in MODELS:
            tok = int(VENDOR_TOKENS[v] * tshare * f)
            models.append({'model': m, 'vendor': v, 'slot': slot, 'conversations': 3, 'input': tok // 50, 'output': tok // 40,
                           'cache_read': tok - tok // 50 - tok // 40 - tok // 25, 'cache_write': tok // 25, 'tokens': tok,
                           'cost': round(cost_of[v] * share, 4), 'plan': round(cost_of[v] * share * PLAN[v], 4) if PLAN[v] else None,
                           'free': False, 'estimated': True})
        models.append({'model': 'codex-auto-review', 'vendor': 'openai', 'slot': None, 'conversations': 5, 'input': 90_000,
                       'output': 10_000, 'cache_read': 1_100_000, 'cache_write': 0, 'tokens': 1_200_000, 'cost': 0.0,
                       'plan': 0.0, 'free': True, 'estimated': True})
        sessions = [{'key': f'mock:{n}', 'title': title, 'source': {'claude': 'claude-cli', 'openai': 'codex', 'gemini': 'antigravity'}[v],
                     'vendor': v, 'issue_id': iid, 'models': [m for m, mv, *_ in MODELS if mv == v][:2], 'first_day': days[0]['day'],
                     'last_day': days[-1]['day'], 'tokens': int(WEEK_TOKENS * f * k), 'cost': round(total * k, 2),
                     'plan': round(total * k * PLAN[v], 4), 'estimated': True} for n, (title, v, iid, k) in enumerate(SESSIONS)]
        projects = {p['id']: p for p in self.mock.b.get('projects', [])}
        issue = self.mock.issue(TOP_TASK[0]) or {}
        return {
            'range': rng, 'days': n, 'from': days[0]['day'], 'to': days[-1]['day'],
            'totals': {'cost': total, 'plan': round(sum(d['plan'] for d in days), 2), 'daily_average': round(total / n, 2), 'tokens': int(WEEK_TOKENS * f),
                       'estimated': True,
                       'top_task': {'id': TOP_TASK[0], 'key': issue.get('key') or '', 'title': issue.get('title') or '',
                                    'cost': round(TOP_TASK[1] * min(1.0, max(f, 0.4)), 2), 'plan': 0.19, 'estimated': True}},
            'by_day': days,
            'quota': [
                {'vendor': 'claude', 'tier': 'default_claude_max_5x', 'month_usd': 100, 'known': True, 'used': 62.0,
                 'at': time.time() - 3600, 'resets_at': None, 'rated': True},
                {'vendor': 'openai', 'tier': 'plus', 'month_usd': 20, 'known': True, 'used': 88.0,
                 'at': time.time() - 60, 'resets_at': time.time() + 2.5 * 86400, 'rated': True}],
            'by_model': models, 'by_session': sessions, 'sessions': len(sessions),
            'by_requirement': [{'id': pid, 'title': (projects.get(pid) or {}).get('title') or '',
                                'key': (projects.get(pid) or {}).get('key') or '', 'tasks': max(1, round(tasks * min(1.0, f))),
                                'tokens': int(tokens * f), 'cost': round(cost * f, 2), 'plan': round(cost * f * 0.055, 4),
                                'estimated': True}
                               for pid, tasks, tokens, cost in REQUIREMENTS],
            'by_tier': [{'tier': tier, 'label': label, 'vendor': vendor, 'conversations': max(1, round(conv * min(1.0, f))),
                         'tokens': int(tokens * f), 'cost': round(cost * f, 2), 'plan': round(cost * f * PLAN[vendor], 4),
                         'estimated': True}
                        for tier, label, vendor, conv, tokens, cost in TIERS],
            'not_counted': [{'source': 'antigravity', 'label': 'Antigravity', 'reason': 'no_usage', 'count': 2, 'tokens': 0},
                            {'source': 'no-price', 'label': 'my-local-model', 'reason': 'no_price', 'count': 5,
                             'tokens': 1_200_000}],
            'scanning': False, 'updating': False, 'scanned_at': time.time() - 20,
        }

    # ---- routes --------------------------------------------------------------------------------------
    def handle(self, method, seg, q, body):
        if method == 'GET' and seg == ['setup']:
            return self.status((q.get('fresh') or [''])[0] in ('1', 'true'))
        if method == 'POST' and seg == ['setup', 'install']:
            return self.install(body)
        if method == 'GET' and seg == ['spend']:
            if (q.get('day') or [''])[0]:
                return self.spend_day(q['day'][0])
            return self.spend((q.get('range') or ['7d'])[0] or '7d')
        if method == 'POST' and len(seg) == 3 and seg[0] == 'executors' and seg[2] == 'check':
            if seg[1] not in ('claude', 'codex', 'gemini'):
                raise Err(404, f'No such executor: {seg[1]}')
            self.tested[seg[1]] = time.time()
            return {'ok': True, 'check': {'ok': True, 'at': time.time(), 'ms': 1400, 'note': 'Answered: OK',
                                          'dir': '~/.claude/live-hub/executor-check'}}
        return UNHANDLED
