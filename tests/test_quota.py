"""Plan quota (agent_hub/quota.py): weekly percentages the tools left on disk -> plan money. Fictional data only."""
import json
import os
import tempfile
import time
import unittest

from agent_hub import quota as Q
from agent_hub import spend as SP
from agent_hub.store import Store

PRICES = {'models': {'claude-opus': {'input': 10, 'output': 10}, 'gpt-': {'input': 10, 'output': 10}},
          'plans': {'default_usd': 20, 'usd': {'max_5x': 100, 'plus': 20}}}
NOW = time.mktime((2026, 12, 22, 15, 0, 0, 0, 0, -1))
DAY = 86400


def iso(t):
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(t))


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        r = self.tmp.name
        self.cfg = {'data_dir': os.path.join(r, 'data'), 'pricing': PRICES, '_now': NOW,
                    'paths': {'claude_projects': os.path.join(r, 'projects'), 'codex_sessions': os.path.join(r, 'codex'),
                              'antigravity': os.path.join(r, 'ag'), 'desktop_sessions': os.path.join(r, 'app', 'sessions'),
                              'claude_account': os.path.join(r, 'claude.json'), 'gemini_cli': os.path.join(r, 'gemini')}}
        self.store = Store(os.path.join(r, 'data', 'hub.db'))

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def write(self, *parts, data, mode='w'):
        p = os.path.join(self.tmp.name, *parts)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, mode, encoding='utf-8') as fh:
            fh.write(data)
        return p

    def usage(self, vendor, at, usd):
        """usd of list-price usage at a moment (10 USD per million input tokens)."""
        d, h = SP.when(at)
        SP.ensure(self.store)
        model = {'claude': 'claude-opus-5-5', 'openai': 'gpt-6.3-astra'}[vendor]
        src = {'claude': 'claude:s1', 'openai': 'codex:t1'}[vendor]
        self.store.db.execute(SP.HOUR_UPSERT, (d, h, model, int(usd * 1e5), 0, 0, 0, 0))
        self.store.db.execute(SP.UPSERT, (src, d, model, int(usd * 1e5), 0, 0, 0, 0, 1))

    def limits(self, at, used, resets, plan='plus', window=10080):
        return json.dumps({'timestamp': iso(at), 'type': 'event_msg', 'payload': {
            'type': 'token_count', 'rate_limits': {'plan_type': plan, 'primary': {
                'used_percent': used, 'window_minutes': window, 'resets_at': resets}, 'secondary': None}}}) + '\n'

    def history(self, *samples, tier='max_5x'):
        self.write('app', 'plan-usage-history.json', data=json.dumps(
            {'version': 2, 'samples': [{'t': t * 1000, 'u': {'fh': 3, 'sd': sd}} for t, sd in samples]}))
        self.write('claude.json', data=json.dumps({'oauthAccount': {'userRateLimitTier': tier, 'emailAddress': 'x'}}))

    def plans(self):
        Q.scan(self.cfg, self.store)
        return Q.plans(self.cfg, self.store, SP.price_table(self.cfg), NOW)


class Quota(Base):
    def test_codex_percent_against_the_cost_of_the_same_hours(self):
        start, resets = NOW - 2 * DAY, NOW + 5 * DAY
        f = self.write('codex', '2026', '12', '20', 'rollout-a.jsonl', data=self.limits(start, 0, resets)
                       + self.limits(start, 50, resets, window=300)             # the five-hour window is not the week
                       + self.limits(start + 10 * 3600, 40, resets + 2))        # the reset time wobbles by seconds
        os.utime(f, (NOW, NOW))
        self.usage('openai', start + 3600, 200)
        self.usage('openai', start + 20 * 3600, 500)                            # after the last sample: not in the rate
        q = self.plans()['openai']
        self.assertEqual((q['tier'], q['month_usd'], q['known'], q['used'], q['resets_at']), ('plus', 20, True, 40.0, resets + 2))
        # 40% of a week for 200 USD of list price; a week of a 20 USD plan is 20 * 7 / 30.44
        self.assertAlmostEqual(q['rate'], 0.4 * 20 * 7 / Q.MONTH_DAYS / 200, places=5)

    def test_claude_history_splits_into_weeks_and_each_week_has_its_own_rate(self):
        a, b = NOW - 12 * DAY, NOW - 3 * DAY
        self.history((a, 0), (a + 2 * DAY, 50), (b, 0), (b + DAY, 10), (b + 2 * DAY, 100))
        self.usage('claude', a + 3600, 100)
        self.usage('claude', b + 3600, 100)
        q = self.plans()['claude']
        week = 100 * 7 / Q.MONTH_DAYS
        self.assertEqual((q['tier'], q['month_usd'], q['used'], q['resets_at']), ('max_5x', 100, 100.0, None))
        self.assertAlmostEqual(Q.plan_rate(q, a + DAY), 0.5 * week / 100, places=5)
        self.assertAlmostEqual(Q.plan_rate(q, b + DAY), 0.1 * week / 100, places=5)    # a full limit says nothing: up to 10%
        self.assertAlmostEqual(Q.plan_rate(q, a - 5 * DAY), 0.3 * week / 100, places=5)  # no samples that week: the average

    def test_report_and_hours_carry_plan_money(self):
        start = NOW - 2 * DAY
        self.history((start, 0), (start + DAY, 20))
        self.usage('claude', start + 3600, 100)
        self.usage('openai', start + 3600, 50)                                   # no samples: no plan figure
        Q.scan(self.cfg, self.store)
        r = SP.report(self.cfg, self.store, '7d', NOW)
        want = round(0.2 * 100 * 7 / Q.MONTH_DAYS, 4)
        self.assertEqual((r['totals']['cost'], r['totals']['plan']), (150.0, want))
        self.assertEqual({m['model']: m['plan'] for m in r['by_model']}, {'claude-opus-5-5': want, 'gpt-6.3-astra': None})
        self.assertEqual([(q['vendor'], q['month_usd'], q['used'], q['rated']) for q in r['quota']], [('claude', 100, 20.0, True)])
        self.assertAlmostEqual(sum(h['plan'] for h in SP.hours_of(self.cfg, self.store, SP.day_of(start), NOW)['hours']), want, places=3)

    def test_a_claude_model_used_in_antigravity_is_not_on_the_claude_plan(self):
        start = NOW - 2 * DAY
        self.history((start, 0), (start + DAY, 20))
        self.usage('claude', start + 3600, 100)
        self.store.db.execute(SP.UPSERT, ('antigravity:c1', SP.day_of(start), 'claude-opus-5-5', 1_000_000, 0, 0, 0, 0, 1))
        Q.scan(self.cfg, self.store)
        r = SP.report(self.cfg, self.store, '7d', NOW)
        by = {s['key']: (s['cost'], s['plan']) for s in r['by_session']}
        self.assertEqual(by['antigravity:c1'], (10.0, 0.0))
        self.assertGreater(by['claude-cli:s1'][1], 4)

    def test_an_unknown_tier_an_old_week_and_too_little_usage(self):
        t = NOW - 9 * DAY
        self.history((t, 0), (t + DAY, 30), tier='some_new_tier')
        self.usage('claude', t + 3600, 1)
        q = self.plans()['claude']
        self.assertEqual((q['month_usd'], q['known'], q['used'], q['rate']), (20, False, None, None))
        self.assertEqual(Q.plan_rate(q, NOW), 0.0)

    def test_a_growing_rollout_is_read_from_where_it_stopped(self):
        resets = NOW + DAY
        f = self.write('codex', '2026', '12', '20', 'rollout-a.jsonl', data=self.limits(NOW - 7200, 10, resets))
        self.plans()
        self.write('codex', '2026', '12', '20', 'rollout-a.jsonl', data=self.limits(NOW - 3600, 12, resets) + '{"half', mode='a')
        self.assertEqual(self.plans()['openai']['used'], 12.0)
        at = self.store.db.execute('SELECT offset FROM spend_quota_file WHERE file=?', (f,)).fetchone()[0]
        self.assertEqual(at, os.path.getsize(f) - len('{"half'))

    def test_nothing_on_disk(self):
        self.assertEqual(self.plans(), {})
        self.assertEqual(SP.report(self.cfg, self.store, '7d', NOW)['quota'], [])


if __name__ == '__main__':
    unittest.main()
