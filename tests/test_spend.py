"""Spend (/spend): usage read from fictional transcripts, counted once, priced from the table, grouped for the page."""
import json
import os
import tempfile
import time
import unittest
from unittest import mock

from agent_hub import spend as SP
from agent_hub.store import Store

PRICES = {'models': {
    'claude-opus-5-5': {'input': 4, 'output': 20, 'cache_read': 0.2, 'cache_write': 5, 'cache_write_1h': 8},
    'claude-opus': {'input': 5, 'output': 25, 'cache_read': 0.5, 'cache_write': 6.25, 'cache_write_1h': 10},
    'claude-sonnet': {'input': 3, 'output': 15, 'cache_read': 0.3},
    'gpt-6.3-astra': {'input': 8, 'output': 40, 'cache_read': 0.4},
    'gemini-': {'input': 2, 'output': 12, 'cache_read': 0.2},
}}
NOW = time.mktime((2026, 12, 22, 15, 0, 0, 0, 0, -1))


def iso(days_ago=0, hour=10):
    t = time.mktime((2026, 12, 22 - days_ago, hour, 0, 0, 0, 0, -1))
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(t))


def day(days_ago=0):
    return time.strftime('%Y-%m-%d', time.localtime(time.mktime((2026, 12, 22 - days_ago, 12, 0, 0, 0, 0, -1))))


def assistant(mid, model='claude-opus-5-5', ts=None, rid=None, **usage):
    u = {'input_tokens': 0, 'output_tokens': 0, 'cache_read_input_tokens': 0, 'cache_creation_input_tokens': 0}
    u.update(usage)
    return {'type': 'assistant', 'timestamp': ts or iso(), 'requestId': rid or 'req_' + mid, 'sessionId': 's',
            'message': {'id': mid, 'model': model, 'role': 'assistant', 'content': [{'type': 'text', 'text': 'x'}],
                        'usage': u}}


def token_count(total, ts=None, **last):
    u = {'input_tokens': 0, 'cached_input_tokens': 0, 'output_tokens': 0}
    u.update(last)
    return {'timestamp': ts or iso(), 'type': 'event_msg',
            'payload': {'type': 'token_count', 'info': {'total_token_usage': {'total_tokens': total},
                                                        'last_token_usage': u}}}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        r = self.tmp.name
        self.claude = os.path.join(r, 'claude-projects')
        self.codex = os.path.join(r, 'codex-sessions')
        self.ag = os.path.join(r, 'antigravity')
        self.cfg = {'data_dir': os.path.join(r, 'data'), 'pricing': PRICES, '_now': NOW,
                    'paths': {'claude_projects': self.claude, 'codex_sessions': self.codex, 'antigravity': self.ag,
                              'desktop_sessions': os.path.join(r, 'desktop'), 'gemini_cli': os.path.join(r, 'gemini-tmp')}}
        self.store = Store(os.path.join(r, 'data', 'hub.db'))

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def write(self, path, lines, mode='w'):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, mode, encoding='utf-8') as f:
            for x in lines:
                f.write((x if isinstance(x, str) else json.dumps(x)) + '\n')
        return path

    def claude_file(self, session, lines, sub=None, mode='w'):
        f = os.path.join(self.claude, '-Users-me-code-shop', session + '.jsonl') if not sub else \
            os.path.join(self.claude, '-Users-me-code-shop', session, 'subagents', sub + '.jsonl')
        return self.write(f, lines, mode)

    def codex_file(self, thread, lines, model='gpt-6.3-astra', parent=None, mode='w'):
        f = os.path.join(self.codex, '2026', '12', '22', f'rollout-2026-12-22T10-00-00-{thread}.jsonl')
        head = [] if mode == 'a' else [
            {'timestamp': iso(), 'type': 'session_meta',
             'payload': {'id': thread, 'cwd': '/Users/me/code/shop', 'model': model, **({'parent_thread_id': parent} if parent else {})}},
            {'timestamp': iso(), 'type': 'turn_context', 'payload': {'model': model, 'cwd': '/Users/me/code/shop'}}]
        return self.write(f, head + lines, mode)

    def ag_file(self, cid, lines):
        return self.write(os.path.join(self.ag, 'brain', cid, '.system_generated', 'logs', 'transcript_full.jsonl'), lines)

    def scan(self):
        return SP.scan(self.cfg, self.store)

    def days(self):
        return [dict(r) for r in self.store.db.execute('SELECT * FROM spend_day ORDER BY session, day, model')]

    def report(self, rng='7d'):
        return SP.report(self.cfg, self.store, rng, now=NOW)

    def place(self, source, native, issue, project=None, title='Task', ptitle='Checkout'):
        db = self.store.db
        db.execute('INSERT OR REPLACE INTO workspace(id, issue_id, source, native_id, snapshot) VALUES (?,?,?,?,?)',
                   (f'w_{source}_{native}', issue, source, native, '{}'))
        db.execute('INSERT OR REPLACE INTO issue(id, key, title, project_id) VALUES (?,?,?,?)', (issue, '', title, project))
        if project:
            db.execute('INSERT OR REPLACE INTO project(id, key, title) VALUES (?,?,?)', (project, '', ptitle))


class Scan(Base):
    def test_claude_usage_counts_each_response_once(self):
        a = assistant('msg_1', input_tokens=100, output_tokens=50, cache_read_input_tokens=1000,
                      cache_creation_input_tokens=300,
                      cache_creation={'ephemeral_5m_input_tokens': 200, 'ephemeral_1h_input_tokens': 100})
        self.claude_file('s1', [
            {'type': 'user', 'message': {'role': 'user', 'content': 'the word "usage" in a prompt is not usage'}},
            a, a,                                                   # one line per content block: the same response
            assistant('msg_2', input_tokens=10, output_tokens=5),
            assistant('msg_3', model='<synthetic>', input_tokens=999),
            {'type': 'assistant', 'message': {'id': 'msg_4', 'model': 'claude-opus-5-5'}},      # no usage
        ])
        self.scan()
        self.assertEqual(self.days(), [{'session': 'claude:s1', 'day': day(), 'model': 'claude-opus-5-5', 'input': 110,
                                        'output': 55, 'cache_read': 1000, 'cache_write': 200, 'cache_write_1h': 100,
                                        'msgs': 2}])

    def test_a_resumed_copy_and_a_subagent_file(self):
        self.claude_file('s1', [assistant('msg_1', input_tokens=100, output_tokens=50)])
        s1 = os.path.join(self.claude, '-Users-me-code-shop', 's1.jsonl')
        # s2 resumed s1: the old response is copied in, then a new one; a subagent of s2 has its own file
        self.claude_file('s2', [assistant('msg_1', input_tokens=100, output_tokens=50),
                                assistant('msg_2', input_tokens=7, output_tokens=3)])
        self.claude_file('s2', [assistant('msg_9', model='claude-sonnet-5-5', input_tokens=20, output_tokens=1)], sub='agent-a1')
        hour_ago = os.path.getmtime(s1) - 3600                     # s1 is the older file, whatever the clock says
        os.utime(s1, (hour_ago, hour_ago))
        self.scan()
        got = {(r['session'], r['model']): (r['input'], r['output'], r['msgs']) for r in self.days()}
        self.assertEqual(got, {('claude:s1', 'claude-opus-5-5'): (100, 50, 1), ('claude:s2', 'claude-opus-5-5'): (7, 3, 1),
                               ('claude:s2', 'claude-sonnet-5-5'): (20, 1, 1)})

    def test_the_scan_is_incremental(self):
        f = self.claude_file('s1', [assistant('msg_1', input_tokens=100)])
        first = self.scan()
        self.assertEqual((first['files'], first['scanned']), (1, 1))
        again = self.scan()
        self.assertEqual((again['files'], again['scanned'], again['bytes']), (1, 0, 0))       # unchanged: not opened
        size = os.path.getsize(f)
        # the same response's second block, a new response, and a line still being written
        self.claude_file('s1', [assistant('msg_1', input_tokens=100), assistant('msg_2', input_tokens=5)], mode='a')
        with open(f, 'a', encoding='utf-8') as fh:
            fh.write(json.dumps(assistant('msg_3', input_tokens=1000))[:-10])
        grown = self.scan()
        self.assertEqual(grown['scanned'], 1)
        self.assertLess(grown['bytes'], os.path.getsize(f) - size + 1)
        self.assertEqual([(r['input'], r['msgs']) for r in self.days()], [(105, 2)])
        with open(f, 'a', encoding='utf-8') as fh:
            fh.write(json.dumps(assistant('msg_3', input_tokens=1000))[-10:] + '\n')
        os.utime(f, (NOW + 5, NOW + 5))
        self.scan()
        self.assertEqual([(r['input'], r['msgs']) for r in self.days()], [(1105, 3)])     # counted once it is whole
        # a file written again from the start counts nothing twice
        self.claude_file('s1', [assistant('msg_1', input_tokens=100), assistant('msg_2', input_tokens=5)])
        os.utime(f, (NOW + 9, NOW + 9))
        self.scan()
        self.assertEqual([(r['input'], r['msgs']) for r in self.days()], [(1105, 3)])

    def test_usage_lands_on_its_own_local_day(self):
        self.claude_file('s1', [assistant('msg_1', ts=iso(0), input_tokens=1), assistant('msg_2', ts=iso(2), input_tokens=2)])
        self.scan()
        self.assertEqual([(r['day'], r['input']) for r in self.days()], [(day(2), 2), (day(0), 1)])

    def test_codex_counts_last_usage_when_the_total_moves(self):
        f = self.codex_file('t1', [
            token_count(1000, input_tokens=900, cached_input_tokens=600, output_tokens=100),
            token_count(1000, input_tokens=900, cached_input_tokens=600, output_tokens=100),     # reported again
            {'timestamp': iso(), 'type': 'event_msg', 'payload': {'type': 'token_count', 'info': None}},
            {'timestamp': iso(), 'type': 'turn_context', 'payload': {'model': 'gpt-6.1-sol'}},
            token_count(1500, input_tokens=450, cached_input_tokens=0, output_tokens=50),
        ])
        self.scan()
        got = {r['model']: (r['input'], r['cache_read'], r['output'], r['msgs']) for r in self.days()}
        self.assertEqual(got, {'gpt-6.3-astra': (300, 600, 100, 1), 'gpt-6.1-sol': (450, 0, 50, 1)})
        self.assertEqual({r['session'] for r in self.days()}, {'codex:t1'})
        # a resumed thread starts with the old total: only what the new turn used is added
        self.codex_file('t1', [token_count(2500, input_tokens=800, cached_input_tokens=300, output_tokens=200)], mode='a')
        os.utime(f, (NOW + 5, NOW + 5))
        self.scan()
        got = {r['model']: (r['input'], r['cache_read'], r['output']) for r in self.days()}
        self.assertEqual(got['gpt-6.1-sol'], (950, 300, 250))

    def test_antigravity_planner_responses(self):
        self.ag_file('conv-0001', [
            {'step_index': 1, 'type': 'PLANNER_RESPONSE', 'created_at': iso(), 'model': 'gemini-4-neon-high',
             'input_tokens': 1000, 'cache_read_tokens': 4000, 'output_tokens': 200, 'thinking': 'secret'},
            {'step_index': 2, 'type': 'GENERIC', 'created_at': iso(), 'input_tokens': 5},
            {'step_index': 3, 'type': 'PLANNER_RESPONSE', 'created_at': iso(), 'model': 'claude-sonnet-5-5-high',
             'input_tokens': 10, 'cache_read_tokens': 0, 'output_tokens': 2},
        ])
        self.scan()
        got = {r['model']: (r['session'], r['input'], r['cache_read'], r['output']) for r in self.days()}
        self.assertEqual(got, {'gemini-4-neon-high': ('antigravity:conv-0001', 1000, 4000, 200),
                               'claude-sonnet-5-5-high': ('antigravity:conv-0001', 10, 0, 2)})

    def test_a_source_turned_off_is_not_read(self):
        self.codex_file('t1', [token_count(10, input_tokens=10)])
        self.cfg['discovery'] = {'sources': {'codex': False}}
        self.assertEqual(self.scan()['files'], 0)


class Pricing(unittest.TestCase):
    def test_longest_prefix_wins_and_vendors(self):
        t = SP.price_table({'pricing': PRICES})
        self.assertEqual(SP.price_for(t, 'claude-opus-5-5')['input'], 4)
        self.assertEqual(SP.price_for(t, 'claude-opus-4-8')['input'], 5)
        self.assertEqual(SP.price_for(t, 'claude-sonnet-5-5-high')['input'], 3)
        self.assertEqual(SP.price_for(t, 'gemini-4-neon-high')['output'], 12)
        self.assertIsNone(SP.price_for(t, 'codex-auto-review'))
        self.assertEqual([SP.vendor_of(m) for m in ('claude-fable-5-2', 'gpt-6.3-astra', 'codex-auto-review', 'gemini-4-neon', 'x')],
                         ['claude', 'openai', 'openai', 'gemini', ''])
        self.assertEqual(SP.tier_of('claude-opus-5-5'), ('opus', 'Opus', 'claude'))
        self.assertEqual(SP.tier_of('gpt-6.3-astra'), ('codex', 'Codex', 'openai'))
        self.assertEqual(SP.tier_of('', 'antigravity'), ('gemini', 'Gemini', 'gemini'))

    def test_cost_of_a_row(self):
        row = {'input': 1_000_000, 'output': 100_000, 'cache_read': 10_000_000, 'cache_write': 200_000, 'cache_write_1h': 100_000}
        opus = PRICES['models']['claude-opus-5-5']
        self.assertAlmostEqual(SP.cost_of(opus, row), 4 + 2 + 2 + 1 + 0.8)
        # no cache-write price: the input price; no 1 h price: the 5 min one
        self.assertAlmostEqual(SP.cost_of({'input': 8, 'output': 40, 'cache_read': 0.4}, row), 8 + 4 + 4 + 1.6 + 0.8)
        self.assertAlmostEqual(SP.cost_of({'input': 2, 'output': 0, 'cache_write': 3}, {**row, 'cache_read': 0, 'output': 0}),
                               2 + 0.6 + 0.3)

    def test_shipped_price_table(self):
        from agent_hub import board as B
        with mock.patch.dict(os.environ, {'AGENT_HUB_DATA': tempfile.gettempdir() + '/no-such-agent-hub-data'}):
            t = SP.price_table(B.load_config())
        for model in ('claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-4-5', 'gpt-6.3-astra',
                      'gemini-4-neon-high'):
            p = SP.price_for(t, model)
            self.assertTrue(p and p['input'] > 0 and p['output'] > p['input'] and p['cache_read'] < p['input'], model)


class Report(Base):
    def seed(self):
        self.claude_file('s1', [assistant('msg_1', ts=iso(0), input_tokens=1_000_000, output_tokens=100_000),
                                assistant('msg_2', ts=iso(2), input_tokens=500_000)])
        self.claude_file('s2', [assistant('msg_3', model='claude-sonnet-5-5', ts=iso(1), input_tokens=1_000_000)])
        self.codex_file('t1', [token_count(1, input_tokens=1_000_000, cached_input_tokens=500_000, output_tokens=10_000)])
        self.codex_file('t2', [token_count(1, input_tokens=2_000_000)], model='codex-auto-review', parent='t1')
        self.ag_file('conv-0001', [{'step_index': 1, 'type': 'PLANNER_RESPONSE', 'created_at': iso(0),
                                    'model': 'gemini-4-neon-high', 'input_tokens': 500_000, 'cache_read_tokens': 0,
                                    'output_tokens': 0}])
        self.claude_file('old', [assistant('msg_old', ts=iso(20), input_tokens=3_000_000)])
        self.place('claude-cli', 's1', 'i_1', 'p_1', title='Fix the cart total')
        self.place('claude-cli', 's2', 'i_2', 'p_1')
        self.place('codex', 't1', 'i_3', None)
        self.scan()

    def test_totals_days_and_estimates(self):
        self.seed()
        r = self.report('7d')
        self.assertEqual((r['range'], r['days'], r['from'], r['to']), ('7d', 7, day(6), day(0)))
        opus = 4 + 2 + 2          # s1: 1M in + 100k out today, 500k in two days ago
        sonnet, codex, gemini = 3.0, 4 + 0.2 + 0.4, 1.0
        self.assertAlmostEqual(r['totals']['cost'], opus + sonnet + codex + gemini, places=4)
        self.assertAlmostEqual(r['totals']['daily_average'], r['totals']['cost'] / 7, places=3)
        self.assertEqual(r['totals']['tokens'], 1_600_000 + 1_000_000 + 1_010_000 + 2_000_000 + 500_000)
        self.assertTrue(r['totals']['estimated'])
        self.assertEqual(r['totals']['top_task'], {'id': 'i_1', 'key': '', 'title': 'Fix the cart total', 'cost': 8.0,
                                                   'plan': 0.0,
                                                   'estimated': True})
        self.assertEqual([d['day'] for d in r['by_day']], [day(i) for i in range(6, -1, -1)])
        today = r['by_day'][-1]
        self.assertEqual(today['vendors'], {'claude': 6.0, 'openai': 4.6, 'gemini': 1.0})
        self.assertEqual(r['by_day'][-2]['vendors'], {'claude': 3.0, 'openai': 0.0, 'gemini': 0.0})
        self.assertEqual(r['by_day'][0]['cost'], 0.0)

    def test_by_requirement_by_tier_and_not_counted(self):
        self.seed()
        r = self.report('7d')
        self.assertEqual([(q['id'], q['title'], q['tasks'], q['tokens'], q['cost'], q['estimated']) for q in r['by_requirement']],
                         [('p_1', 'Checkout', 2, 2_600_000, 11.0, True),
                          # Unsorted comes last: the Codex task (its sub-thread folded in) and the Antigravity conversation
                          (None, '', 2, 3_510_000, 5.6, True)])
        self.assertEqual([(t['tier'], t['label'], t['vendor'], t['conversations'], t['cost']) for t in r['by_tier']],
                         [('opus', 'Opus', 'claude', 1, 8.0), ('codex', 'Codex', 'openai', 1, 4.6),
                          ('sonnet', 'Sonnet', 'claude', 1, 3.0), ('gemini', 'Gemini', 'gemini', 1, 1.0)])
        # a model with no price is listed with its tokens, never priced at 0
        self.assertEqual(r['not_counted'], [{'source': 'no-price', 'label': 'codex-auto-review', 'reason': 'no_price',
                                             'count': 1, 'tokens': 2_000_000}])

    def test_by_model_and_by_session(self):
        self.seed()
        self.claude_file('s3', [assistant('msg_9', model='claude-opus-5-5-high', ts=iso(3), input_tokens=0, output_tokens=0,
                                          cache_read_input_tokens=1_000_000)])
        self.scan()
        r = self.report('7d')
        m = {x['model']: x for x in r['by_model']}
        # the effort some CLIs append is dropped: one row per model
        self.assertEqual(sorted(m), ['claude-opus-5-5', 'claude-sonnet-5-5', 'codex-auto-review', 'gemini-4-neon', 'gpt-6.3-astra'])
        opus = m['claude-opus-5-5']
        self.assertEqual((opus['input'], opus['output'], opus['cache_read'], opus['tokens'], opus['cost'], opus['conversations']),
                         (1_500_000, 100_000, 1_000_000, 2_600_000, 8.2, 2))
        self.assertIsNone(m['codex-auto-review']['cost'])                # no price: never $0
        self.assertEqual(sum(x['tokens'] for x in r['by_model']), r['totals']['tokens'])
        self.assertEqual(r['by_day'][-1]['models']['claude-opus-5-5'], {'cost': 6.0, 'plan': 0.0, 'tokens': 1_100_000})
        self.assertEqual({k: v['slot'] for k, v in m.items()},
                         {x['model']: x['slot'] for x in self.report('30d')['by_model']})   # a colour does not move with the range
        s = {x['key']: x for x in r['by_session']}
        self.assertEqual((r['sessions'], r['by_session'][0]['key']), (5, 'claude-cli:s1'))
        self.assertEqual((s['claude-cli:s1']['title'], s['claude-cli:s1']['issue_id'], s['claude-cli:s1']['cost'],
                          s['claude-cli:s1']['first_day'], s['claude-cli:s1']['last_day']),
                         ('Fix the cart total', 'i_1', 8.0, day(2), day(0)))
        self.assertEqual(s['codex:t1']['models'], ['codex-auto-review', 'gpt-6.3-astra'])   # its sub-thread is folded in

    def test_a_model_with_every_rate_at_zero_is_free(self):
        self.seed()
        self.cfg['pricing'] = {**self.cfg['pricing'], 'models': {**self.cfg['pricing']['models'],
                                                                 'codex-auto-review': {'input': 0, 'output': 0, 'cache_read': 0}}}
        r = self.report('7d')
        m = {x['model']: x for x in r['by_model']}
        x = m['codex-auto-review']
        self.assertEqual((x['free'], x['cost'], x['plan'], x['tokens']), (True, 0.0, 0.0, 2_000_000))
        self.assertFalse(m['gpt-6.3-astra']['free'])
        self.assertEqual(r['not_counted'], [])

    def test_one_day_by_hour(self):
        self.claude_file('s1', [assistant('msg_1', ts=iso(1, hour=9), input_tokens=1_000_000),
                                assistant('msg_2', model='claude-sonnet-5-5', ts=iso(1, hour=9), input_tokens=1_000_000),
                                assistant('msg_3', ts=iso(1, hour=14), input_tokens=500_000)])
        self.scan()
        d = SP.hours_of(self.cfg, self.store, day(1), NOW)
        self.assertEqual((d['day'], d['cost'], d['tokens'], d['kept'], len(d['hours'])), (day(1), 9.0, 2_500_000, True, 24))
        self.assertEqual(d['hours'][9]['models'], {'claude-opus-5-5': {'cost': 4.0, 'plan': 0.0, 'tokens': 1_000_000},
                                                   'claude-sonnet-5-5': {'cost': 3.0, 'plan': 0.0, 'tokens': 1_000_000}})
        self.assertFalse(SP.hours_of(self.cfg, self.store, day(6), NOW)['kept'])

    def test_ranges(self):
        self.seed()
        today = self.report('today')
        self.assertEqual((today['days'], len(today['by_day'])), (1, 1))
        self.assertAlmostEqual(today['totals']['cost'], 6 + 4.6 + 1.0, places=4)
        month = self.report('30d')
        self.assertEqual(len(month['by_day']), 30)
        self.assertAlmostEqual(month['totals']['cost'], 8 + 3 + 4.6 + 1 + 12, places=4)
        self.assertEqual(self.report('nonsense')['range'], '7d')

    def test_a_cost_the_cli_reported_replaces_the_estimate(self):
        from agent_hub import runs as R
        self.claude_file('s9', [assistant('msg_1', ts=iso(0), input_tokens=750_000), assistant('msg_2', ts=iso(1), input_tokens=250_000)])
        R.insert(self.store, {'id': 'r_1', 'state': 'done', 'session_id': 's9', 'cost_usd': 2.0, 'runner': 'claude-print'})
        self.place('hub-run', 'r_1', 'i_7', 'p_2', ptitle='Search')
        self.scan()
        r = self.report('7d')
        self.assertEqual(r['totals']['cost'], 2.0)                    # not the 4.00 the price table gives
        self.assertFalse(r['totals']['estimated'])
        self.assertEqual([d['cost'] for d in r['by_day'][-2:]], [0.5, 1.5])
        self.assertEqual([(q['id'], q['cost'], q['estimated']) for q in r['by_requirement']], [('p_2', 2.0, False)])

    def test_sources_without_usage_are_listed(self):
        self.write(os.path.join(self.cfg['paths']['gemini_cli'], 'abc', 'chats', 'session-1.json'), ['{}'])
        self.scan()
        r = self.report('7d')
        self.assertEqual(r['totals']['cost'], 0.0)
        self.assertFalse(r['totals']['estimated'])
        self.assertIsNone(r['totals']['top_task'])
        self.assertEqual(r['not_counted'], [{'source': 'gemini-cli', 'label': 'Gemini CLI', 'reason': 'no_usage',
                                             'count': 1, 'tokens': 0}])


    def test_antigravity_conversations_without_usage_are_listed(self):
        import sqlite3
        os.makedirs(self.ag, exist_ok=True)
        con = sqlite3.connect(os.path.join(self.ag, 'conversation_summaries.db'))
        con.execute('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, last_modified_time TEXT)')
        con.executemany('INSERT INTO conversation_summaries VALUES (?,?,?)',
                        [('conv-0001', 'Counted', iso(0)), ('conv-0002', 'No transcript', iso(1)),
                         ('conv-0003', 'Too old', iso(20))])
        con.commit()
        con.close()
        self.ag_file('conv-0001', [{'step_index': 1, 'type': 'PLANNER_RESPONSE', 'created_at': iso(0),
                                    'model': 'gemini-4-neon-high', 'input_tokens': 1_000_000, 'cache_read_tokens': 0,
                                    'output_tokens': 0}])
        self.scan()
        r = self.report('7d')
        self.assertEqual(r['not_counted'], [{'source': 'antigravity', 'label': 'Antigravity', 'reason': 'no_usage',
                                             'count': 1, 'tokens': 0}])
        self.assertEqual(r['totals']['cost'], 2.0)
        self.assertEqual(self.report('30d')['not_counted'][0]['count'], 2)


class Today(Base):
    def test_today_totals_vendors_and_hours(self):
        self.claude_file('s1', [assistant('msg_1', ts=iso(0, hour=9), input_tokens=1_000_000),
                                assistant('msg_2', ts=iso(0, hour=14), input_tokens=500_000),
                                assistant('msg_3', ts=iso(1, hour=9), input_tokens=3_000_000)])
        self.codex_file('t1', [token_count(1, ts=iso(0, hour=14), input_tokens=1_000_000),
                               {'timestamp': iso(0, hour=15), 'type': 'turn_context', 'payload': {'model': 'codex-auto-review'}},
                               token_count(2, ts=iso(0, hour=15), input_tokens=700_000)])
        self.scan()
        t = SP.today(self.cfg, self.store, now=NOW)
        self.assertEqual((t['day'], t['cost'], t['tokens'], t['estimated']), (day(0), 14.0, 3_200_000, True))
        self.assertEqual(t['vendors'], {'claude': 6.0, 'openai': 8.0, 'gemini': 0.0})
        self.assertEqual(len(t['hours']), 24)
        self.assertEqual({h: c for h, c in enumerate(t['hours']) if c}, {9: 4.0, 14: 10.0})
        self.assertEqual({h: n for h, n in enumerate(t['hour_tokens']) if n}, {9: 1_000_000, 14: 1_500_000, 15: 700_000})
        self.assertAlmostEqual(sum(t['hours']), t['cost'])
        self.assertIn('scanning', t)

    def test_hours_add_up_to_a_cost_the_cli_reported(self):
        from agent_hub import runs as R
        self.claude_file('s9', [assistant('msg_1', ts=iso(0, hour=8), input_tokens=750_000),
                                assistant('msg_2', ts=iso(0, hour=11), input_tokens=250_000)])
        R.insert(self.store, {'id': 'r_1', 'state': 'done', 'session_id': 's9', 'cost_usd': 2.0, 'runner': 'claude-print'})
        self.scan()
        t = SP.today(self.cfg, self.store, now=NOW)
        self.assertEqual((t['cost'], t['estimated']), (2.0, False))
        self.assertEqual({h: c for h, c in enumerate(t['hours']) if c}, {8: 1.5, 11: 0.5})

    def test_an_empty_day_and_old_hours(self):
        self.claude_file('s1', [assistant('msg_1', ts=iso(1, hour=9), input_tokens=1_000_000)])
        self.scan()
        t = SP.today(self.cfg, self.store, now=NOW)
        self.assertEqual((t['cost'], t['tokens'], t['hours'], t['hour_tokens']), (0.0, 0, [0.0] * 24, [0] * 24))
        # hours are kept for the recent days only; the per-day table keeps everything
        old = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(NOW - (SP.HOUR_KEEP_DAYS + 5) * 86400))
        self.claude_file('s2', [assistant('msg_2', ts=old, input_tokens=5)])
        self.scan()
        self.assertEqual([r[0] for r in self.store.db.execute('SELECT DISTINCT day FROM spend_hour')], [day(1)])
        self.assertEqual(self.store.db.execute("SELECT SUM(input) FROM spend_day WHERE session='claude:s2'").fetchone()[0], 5)


class Background(Base):
    def test_ensure_scan_runs_once_and_marks_the_first_pass(self):
        self.claude_file('s1', [assistant('msg_1', input_tokens=100)])
        SP._scan_state.pop(self.store.path, None)
        s = SP.ensure_scan(self.cfg, self.store, wait=True)
        self.assertEqual((s['running'], s['ever']), (False, True))
        self.assertEqual(len(self.days()), 1)
        with mock.patch.object(SP, 'scan') as scan:
            SP.ensure_scan(self.cfg, self.store, wait=True)           # scanned a moment ago: not again
            scan.assert_not_called()

    def test_a_busy_database_fails_the_file_not_the_count(self):
        import sqlite3
        self.claude_file('s1', [assistant('msg_1', input_tokens=100)])
        self.claude_file('s2', [assistant('msg_2', input_tokens=7)])
        real = SP._save
        calls = []

        def busy_once(store, f, *a, **kw):
            calls.append(f)
            if len(calls) == 1:
                return False                       # the first file could not be stored this pass
            return real(store, f, *a, **kw)
        with mock.patch.object(SP, '_save', side_effect=busy_once):
            first = self.scan()
        self.assertEqual((first['failed'], first['scanned']), (1, 1))
        self.assertEqual(sum(r['input'] for r in self.days()), 107 - (100 if calls[0].endswith('s1.jsonl') else 7))
        second = self.scan()                        # the next pass reads it again; its responses were not marked seen
        self.assertEqual((second['failed'], second['scanned']), (0, 1))
        self.assertEqual(sum(r['input'] for r in self.days()), 107)
        with mock.patch.object(self.store, 'tx', side_effect=sqlite3.OperationalError('database is locked')), \
                mock.patch.object(SP.time, 'sleep'):
            self.assertFalse(SP._save(self.store, 'f', 'claude', 'claude:x', {}, [], 1, 1.0, 1, {}))

    def test_a_pass_that_did_not_get_through_is_not_the_first_pass(self):
        SP._scan_state.pop(self.store.path, None)
        with mock.patch.object(SP, 'scan', return_value={'failed': 2}):
            s = SP.ensure_scan(self.cfg, self.store, wait=True)
        self.assertEqual((s['running'], s['ever']), (False, False))
        with mock.patch.object(SP, 'scan', return_value={'failed': 0}) as scan:
            SP.ensure_scan(self.cfg, self.store, wait=True)          # not in the same breath
            scan.assert_not_called()
            SP._scan_state[self.store.path]['started'] -= SP.RETRY_S
            s = SP.ensure_scan(self.cfg, self.store, wait=True)      # a few seconds later, not a minute
            scan.assert_called_once()
        self.assertTrue(s['ever'])
        with mock.patch.object(SP, 'scan', side_effect=RuntimeError('boom')):
            SP._scan_state[self.store.path]['started'] = 0.0
            s = SP.ensure_scan(self.cfg, self.store, wait=True)
        self.assertEqual((s['running'], s['ever'], s['error']), (False, True, 'RuntimeError: boom'))

    def stale(self):
        """A database whose last pass was yesterday, with usage written since."""
        self.scan()
        self.store.kv_set('spend.scanned_at', time.time() - 86400)
        SP._scan_state.pop(self.store.path, None)
        self.claude_file('s1', [assistant('msg_1', input_tokens=1_000_000)])

    def test_the_first_look_after_a_while_waits_for_the_new_counts(self):
        self.stale()
        s = SP.fresh_scan(self.cfg, self.store, wait_s=20)
        self.assertEqual((s['running'], s['updating']), (False, False))
        self.assertEqual(SP.report(self.cfg, self.store, 'today', NOW)['totals']['tokens'], 1_000_000)
        with mock.patch.object(SP, 'scan') as scan:                       # looked a moment ago: nothing to wait for
            self.assertFalse(SP.fresh_scan(self.cfg, self.store)['updating'])
            scan.assert_not_called()

    def test_a_slow_pass_is_said_not_waited_for(self):
        import threading
        self.stale()
        go = threading.Event()
        self.addCleanup(go.set)
        with mock.patch.object(SP, 'scan', side_effect=lambda *a: go.wait(20) and {'failed': 0}):
            t0 = time.time()
            s = SP.fresh_scan(self.cfg, self.store, wait_s=0.2)
            self.assertLess(time.time() - t0, 5)
            self.assertEqual((s['running'], s['updating']), (True, True))
            go.set()
            s = SP.fresh_scan(self.cfg, self.store, wait_s=20)
        self.assertEqual((s['running'], s['updating']), (False, False))

    def test_the_first_pass_and_a_crashed_one_are_not_updating(self):
        import threading
        SP._scan_state.pop(self.store.path, None)
        go = threading.Event()
        self.addCleanup(go.set)
        with mock.patch.object(SP, 'scan', side_effect=lambda *a: go.wait(20) and {'failed': 0}):
            s = SP.fresh_scan(self.cfg, self.store, wait_s=20)            # `scanning` says it: no wait
            self.assertEqual((s['running'], s['ever'], s['updating']), (True, False, False))
            go.set()
            SP._scan_state[self.store.path]['at'] = time.time()
        self.stale()
        with mock.patch.object(SP, 'scan', side_effect=RuntimeError('boom')):
            s = SP.fresh_scan(self.cfg, self.store, wait_s=20)
        self.assertEqual((s['running'], s['updating']), (False, False))

    def test_route(self):
        from agent_hub.server import routes_spend as R
        from agent_hub.server import writes as W
        self.claude_file('s1', [assistant('msg_1', input_tokens=1_000_000)])
        real = SP.report                                          # the route reports the real today: pin it to the test's
        with mock.patch.object(SP, 'report', side_effect=lambda c, st, r: real(c, st, r, NOW)), mock.patch.object(W, 'cfg', return_value=self.cfg), mock.patch.object(W, 'get_store', return_value=self.store), \
                mock.patch.object(SP, 'fresh_scan', return_value={'running': False, 'at': 5.0, 'ever': True, 'updating': True}):
            SP.scan(self.cfg, self.store)
            out = R.get_spend(None, {'range': ['today']})
            self.assertEqual((out['range'], out['scanning'], out['updating'], out['scanned_at']), ('today', False, True, 5.0))
            self.assertEqual(out['totals']['cost'], 4.0)
        with mock.patch.object(W, 'cfg', return_value=self.cfg), mock.patch.object(W, 'get_store', return_value=self.store), \
                mock.patch.object(SP, 'fresh_scan', return_value={'running': True, 'at': 0.0, 'ever': False, 'updating': False}), \
                mock.patch.object(SP, 'report', return_value={'not_counted': [{'source': 'antigravity'}]}):
            out = R.get_spend(None, {})
            self.assertEqual((out['scanning'], out['not_counted'], out['scanned_at']), (True, [], None))
        with mock.patch.object(W, 'cfg', return_value=self.cfg), mock.patch.object(W, 'get_store', return_value=self.store), \
                mock.patch.object(SP, 'fresh_scan', return_value={'running': False, 'at': 5.0, 'ever': True, 'updating': True}):
            with self.assertRaises(W.WriteError):
                R.get_spend(None, {'range': ['year']})


if __name__ == '__main__':
    unittest.main()
