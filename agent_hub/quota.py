"""Plan quota: what share of a subscription's weekly limit the usage took, and what that is worth in plan money.

A subscription is not billed per token, so the list-price figure of agent_hub.spend says little about what the usage
costs its owner. The tools do know how full the weekly limit is, and they leave that number on disk:

  Codex    every token_count event of a rollout file carries rate_limits: used_percent of the weekly window, when it
           resets, and the plan type.
  Claude   Claude Desktop keeps plan-usage-history.json: samples {t, u: {sd: percent of the seven-day limit}}. The
           account's tier (Pro, Max 5x, ...) is one field of ~/.claude.json; nothing else is read from that file.

Both are read only, numbers and tier names only. Samples are kept in spend_quota (created here).

From samples to a rate: inside one weekly window, the percent that was added between two samples and the list-price
cost of the same hours give "percent of the weekly limit per list-price dollar". That rate, times the list-price cost
of anything (a model, a conversation, a day), is the share of a week's quota it took. The rate moves with the models
used and with the vendor's own rules, so a week uses its own and only a week without one the average.

In money: config pricing.plans.usd says what a tier costs a month, so a week's quota is worth price * 7 / 30.44. A tier
that is not listed counts as pricing.plans.default_usd (20). Everything here is an estimate; a vendor without samples
has no plan figure (None), never 0.
"""
from __future__ import annotations

import calendar
import glob
import json
import os
import time

from .discover import _util as U

WEEK_MIN = 10080
MONTH_DAYS = 365.25 / 12
KEEP_DAYS = 35                   # as long as spend_hour, which the rate is computed from
MIN_COST, MIN_PERCENT = 5.0, 5.0 # less than this between two samples says nothing about the rate
DEFAULTS = {'default_usd': 20, 'usd': {}}
_ready = set()


def ensure(store):
    if store.path in _ready:
        return
    store.db.execute('CREATE TABLE IF NOT EXISTS spend_quota (vendor TEXT NOT NULL, win TEXT NOT NULL, used REAL NOT NULL, '
                     'at REAL NOT NULL, resets_at REAL, tier TEXT, PRIMARY KEY (vendor, win, used))')
    store.db.execute('CREATE TABLE IF NOT EXISTS spend_quota_file (file TEXT PRIMARY KEY, offset INTEGER NOT NULL)')
    _ready.add(store.path)


# ---------------------------------------------------------------- reading the samples

def epoch(iso):
    """'2026-12-22T09:47:12.345Z' -> seconds; 0 when it is not a time."""
    try:
        return calendar.timegm(time.strptime(str(iso)[:19], '%Y-%m-%dT%H:%M:%S'))
    except ValueError:
        return 0


def codex_samples(f, start=0):
    """([(window, used, at, resets_at, plan)], next offset) of a rollout file: one per window and percent, the first
    time it was seen."""
    out, end = {}, start
    with open(f, 'rb') as fh:
        fh.seek(start)
        for line in fh:
            if not line.endswith(b'\n'):
                break                                     # still being written: next time
            end += len(line)
            if b'"rate_limits"' not in line:
                continue
            try:
                d = json.loads(line)
                rl = (d.get('payload') or {}).get('rate_limits') or {}
            except (ValueError, AttributeError):
                continue
            for w in (rl.get('primary'), rl.get('secondary')):
                if not isinstance(w, dict) or w.get('window_minutes') != WEEK_MIN or not w.get('resets_at'):
                    continue
                used, at = float(w.get('used_percent') or 0), epoch(d.get('timestamp'))
                key = (str(round(w['resets_at'] / 3600)), used)     # the reset time wobbles by seconds
                if at and (key not in out or at < out[key][2]):
                    out[key] = (key[0], used, at, float(w['resets_at']), rl.get('plan_type') or '')
    return list(out.values()), end


def claude_history(cfg):
    root = U.path(cfg, 'desktop_sessions', '~/Library/Application Support/Claude/claude-code-sessions')
    return os.path.join(os.path.dirname(root.rstrip('/')), 'plan-usage-history.json')


def claude_samples(path):
    """[(at, used)] of the seven-day limit, oldest first."""
    try:
        with open(path, encoding='utf-8') as fh:
            rows = json.load(fh).get('samples') or []
    except (OSError, ValueError, AttributeError):
        return []
    out = []
    for r in rows:
        try:
            out.append((float(r['t']) / 1000, float(r['u']['sd'])))
        except (KeyError, TypeError, ValueError):
            continue
    return sorted(out)


def claude_tier(cfg):
    try:
        with open(U.path(cfg, 'claude_account', '~/.claude.json'), encoding='utf-8') as fh:
            a = json.load(fh).get('oauthAccount') or {}
        return str(a.get('userRateLimitTier') or a.get('organizationRateLimitTier') or '')
    except (OSError, ValueError, AttributeError):
        return ''


def scan(cfg, store):
    """Take in new samples. Incremental: a rollout file is read from where the last pass stopped."""
    ensure(store)
    db, now = store.db, U.now(cfg)
    add = ('INSERT INTO spend_quota(vendor, win, used, at, resets_at, tier) VALUES (?,?,?,?,?,?) '
           'ON CONFLICT(vendor, win, used) DO UPDATE SET at=MIN(at, excluded.at)')
    src = ((cfg or {}).get('discovery') or {}).get('sources') or {}
    if src.get('codex', True):
        at = {r['file']: r['offset'] for r in db.execute('SELECT file, offset FROM spend_quota_file')}
        root = U.path(cfg, 'codex_sessions', '~/.codex/sessions')
        for f in glob.glob(os.path.join(root, '*', '*', '*', 'rollout-*.jsonl')):
            try:
                st = os.stat(f)
                if st.st_mtime < now - KEEP_DAYS * 86400 or st.st_size == at.get(f):
                    continue
                rows, end = codex_samples(f, at.get(f, 0) if at.get(f, 0) <= st.st_size else 0)
            except OSError:
                continue
            for win, used, t, resets, plan in rows:
                db.execute(add, ('openai', win, used, t, resets, plan))
            db.execute('INSERT OR REPLACE INTO spend_quota_file(file, offset) VALUES (?,?)', (f, end))
    if src.get('desktop', True):
        tier = claude_tier(cfg)
        for t, used in claude_samples(claude_history(cfg)):
            db.execute(add, ('claude', str(int(t)), used, t, None, tier))
    db.execute('DELETE FROM spend_quota WHERE at < ?', (now - KEEP_DAYS * 86400,))


# ---------------------------------------------------------------- from samples to a rate

def windows(rows):
    """Samples of one vendor -> [[(at, used, resets_at, tier)]], one list per weekly window, oldest first. Codex names
    its windows; Claude's samples start a new one where the percent falls or a week has passed."""
    out = []
    for r in sorted(rows, key=lambda r: (r['at'], r['used'])):
        s = (r['at'], r['used'], r['resets_at'], r['tier'] or '')
        last = out[-1][-1] if out else None
        same = last and (abs(last[2] - s[2]) < 7200 if last[2] and s[2] else s[1] >= last[1] and s[0] - out[-1][0][0] < 7 * 86400)
        if same:
            out[-1].append(s)
        else:
            out.append([s])
    return out


def _hourly(store, table):
    """{vendor: [(start of the hour, list-price USD)]}."""
    from . import spend as SP
    SP.ensure(store)
    out = {}
    for r in store.db.execute('SELECT day, hour, model, input, output, cache_read, cache_write, cache_write_1h FROM spend_hour'):
        p, v = SP.price_for(table, r['model']), SP.vendor_of(r['model'])
        if p and v:
            y, m, d = (int(x) for x in r['day'].split('-'))
            out.setdefault(v, []).append((time.mktime((y, m, d, int(r['hour']), 0, 0, 0, 0, -1)), SP.cost_of(p, dict(r))))
    return out


def _between(hours, a, b):
    """The cost of [a, b): an hour that is only partly inside counts by its share."""
    return sum(c * max(0.0, min(b, h + 3600) - max(a, h)) / 3600 for h, c in hours)


def plans(cfg, store, table, now=None):
    """{vendor: {'tier', 'month_usd', 'known', 'used', 'at', 'resets_at', 'rate', 'spans'}} for the
    vendors with samples. used / at / resets_at: the latest sample (used None once its window is over); rate:
    plan dollars per list-price dollar on average, None while there is too little to tell; spans: [(from, to, rate)]
    of the weeks that have their own (see plan_rate)."""
    ensure(store)
    now = now or time.time()
    conf = {**DEFAULTS, **(((cfg or {}).get('pricing') or {}).get('plans') or {})}
    by = {}
    for r in store.db.execute('SELECT vendor, at, used, resets_at, tier FROM spend_quota'):
        by.setdefault(r['vendor'], []).append(r)
    hourly = _hourly(store, table) if by else {}
    out = {}
    for vendor, rows in by.items():
        pct = cost = 0.0
        wins, spans = windows(rows), []
        for w in wins:
            w = [s for s in w if s[1] < 100]              # a full limit does not move any more
            if len(w) < 2:
                continue
            dp, dc = w[-1][1] - w[0][1], _between(hourly.get(vendor, []), w[0][0], w[-1][0])
            if dp >= MIN_PERCENT and dc >= MIN_COST:
                pct += dp
                cost += dc
                a = w[0][2] - 7 * 86400 if w[0][2] else w[0][0]
                spans.append((a, a + 7 * 86400, dp / dc))
        last = wins[-1][-1]
        tier = last[3]
        price = conf['usd'].get(tier, conf['default_usd'])
        week = price * 7 / MONTH_DAYS
        over = now >= last[2] if last[2] else now - wins[-1][0][0] >= 7 * 86400
        usd = week / 100                               # plan dollars per percent of the week
        out[vendor] = {'tier': tier, 'month_usd': price, 'known': tier in conf['usd'],
                       'used': None if over else last[1], 'at': last[0], 'resets_at': last[2],
                       'rate': pct / cost * usd if cost else None, 'spans': [(a, b, r * usd) for a, b, r in spans]}
    return out


def plan_rate(plan, at):
    """Plan dollars per list-price dollar at a moment: that week's own rate, else the average; 0 when unknown."""
    if not plan or plan['rate'] is None:
        return 0.0
    return next((r for a, b, r in reversed(plan['spans']) if a <= at < b), plan['rate'])
