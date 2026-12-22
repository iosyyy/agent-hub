"""Setup check: `hub agents check` and `hub doctor` as data for the /setup page (GET /api/v2/setup).

Three groups of agents and the hub itself, each a list of rows {id, kind, state, reason?, action?, …facts}:
  claude       hooks (events in ~/.claude/settings.json) · mcp (agent-hub in ~/.claude.json) · runs (CLI, version,
               last executor check)
  codex        hooks ($CODEX_HOME/hooks.json; trusted or not) · mcp ([mcp_servers.agent-hub] in config.toml, its
               tools pre-approved) · runs
  antigravity  hooks (the agent-hub plugin; a restart loads it) · mcp (the plugin's own, or one configured
               elsewhere) · gemini (Gemini CLI: hooks and MCP in ~/.gemini/settings.json, the CLI)
  hub          data (data dir, database version and size) · proxy (live proxy port range) · github (gh signed in,
               last PR refresh)
state: 'ok' | 'attention' (works after something only the user can do, or is half set up) | 'missing'.
action: 'install' (POST /api/v2/setup/install), 'test' (POST /api/v2/executors/<name>/check) or 'how' (steps for
the user; the page shows them by `reason`). The page words every row from these facts, so nothing here is prose.

The file checks reuse agent_hub.agents_install (installed_events, toml_has_mcp, the Antigravity helpers). Slow facts
(CLI versions, `gh auth status`, the proxy's process) are cached for CACHE_S; `fresh=True` reads them again.

What "trusted" means for Codex: Codex keeps one `[hooks.state."<hooks.json>:<event>:<group>:<hook>"]` table per
hook it was told to trust (seen on Codex 0.177–0.179). Our hooks count as trusted when each has such a table, or when
a Codex hook reached the hub after hooks.json was last written. The same "a hook arrived since the file was written"
test tells whether Antigravity was restarted after the plugin was installed.

install: plan(agent) is the installer's dry run (agents_install.plan, nothing written) as a list of files and
commands; apply(agent) runs the same installer as `hub agents install --<agent>` (backups as there).
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import threading
import time

from . import agents_install as AI
from .i18n import tr

AGENTS = ('claude', 'codex', 'antigravity', 'gemini')
CACHE_S = 30.0
_cache = {}                 # key -> (at, slow facts)
_versions = {}              # (binary, mtime) -> version text
_lock = threading.Lock()
VERSION_RX = re.compile(r'\d+(?:\.\d+)+')


class SetupError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def home_paths(home=None):
    """Every file the check reads. `home` (tests) replaces ~ and ignores CODEX_HOME."""
    h = home or os.path.expanduser('~')
    codex = os.path.join(h, '.codex') if home else None
    p = {**AI.paths(os.path.join(h, '.claude'), codex), **AI.gemini_paths(os.path.join(h, '.gemini'))}
    p['claude_json'] = os.path.join(h, '.claude.json')
    p['antigravity_root'] = os.path.join(h, '.gemini', 'antigravity')
    p['home'] = h
    return p


def short(path, home=None):
    h = (home or os.path.expanduser('~')).rstrip('/')
    return '~' + path[len(h):] if path and (path == h or path.startswith(h + '/')) else path


def _mtime(f):
    try:
        return os.path.getmtime(f)
    except OSError:
        return 0.0


def _doc(f):
    return AI._json_or_empty(AI._read(f)) or {}


# ---------------------------------------------------------------- slow facts (cached)

def cli_version(binary, run=subprocess.run):
    """'2.1.40' from `<binary> --version`, cached per binary file. '' when it does not answer."""
    if not binary:
        return ''
    key = (binary, _mtime(binary))
    if key in _versions:
        return _versions[key]
    try:
        r = run([binary, '--version'], capture_output=True, text=True, timeout=10)
        m = VERSION_RX.search((r.stdout or '') + ' ' + (r.stderr or ''))
        v = m.group(0) if m else ''
    except Exception:
        v = ''
    _versions[key] = v
    return v


def gh_state(run=subprocess.run, which=shutil.which):
    """{'cli': found, 'signed_in': True | False | None (could not tell)}."""
    gh = which('gh')
    if not gh:
        for d in ('/opt/homebrew/bin', '/usr/local/bin'):
            p = os.path.join(d, 'gh')
            if os.path.isfile(p) and os.access(p, os.X_OK):
                gh = p
                break
    if not gh:
        return {'cli': False, 'signed_in': None}
    try:
        r = run([gh, 'auth', 'status'], capture_output=True, text=True, timeout=8)
        return {'cli': True, 'signed_in': r.returncode == 0}
    except Exception:
        return {'cli': True, 'signed_in': None}


def slow_facts(cfg, run=subprocess.run, which=shutil.which, proxy=None, find_bin=None, fresh=False, key='default'):
    now = time.time()
    with _lock:
        hit = _cache.get(key)
        if hit and not fresh and now - hit[0] < CACHE_S:
            return hit[1]
    if find_bin is None:
        from . import executors as E

        def find_bin(name):
            return E.find_bin(cfg, name)
    if proxy is None:
        from . import live
        proxy = live.proxy_pid
    bins = {name: find_bin(name) for name in ('claude', 'codex', 'gemini')}
    try:
        pid = proxy()
    except Exception:
        pid = None
    # the CLIs take about a second each to print a version: ask them side by side
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=4) as pool:
        gh = pool.submit(gh_state, run, which)
        vers = {n: pool.submit(cli_version, b, run) for n, b in bins.items()}
        facts = {'bins': bins, 'versions': {n: f.result() for n, f in vers.items()}, 'gh': gh.result(),
                 'proxy': bool(pid), 'at': now}
    with _lock:
        _cache[key] = (now, facts)
    return facts


def bust(key=None):
    with _lock:
        if key is None:
            _cache.clear()
        else:
            _cache.pop(key, None)


# ---------------------------------------------------------------- rows

def _row(rid, kind, state, reason=None, action=None, **facts):
    r = {'id': rid, 'kind': kind, 'state': state}
    if reason:
        r['reason'] = reason
    if action:
        r['action'] = action
    r.update({k: v for k, v in facts.items() if v is not None})
    return r


def _last_beats(store):
    if store is None:
        return {}
    try:
        return {r[0]: float(r[1] or 0) for r in store.db.execute('SELECT agent, MAX(ts) FROM hook_beat GROUP BY agent')}
    except Exception:
        return {}


def _runs_row(agent, facts, checks):
    binary = facts['bins'].get(agent)
    if not binary:
        return _row(f'{agent}.runs', 'runs', 'missing', 'not_found', 'how', agent=agent, binary=agent)
    c = checks.get(agent) if isinstance(checks.get(agent), dict) else None
    base = dict(agent=agent, executor=agent, binary=agent, version=facts['versions'].get(agent) or None,
                tested_at=c.get('at') if c else None, test_ok=bool(c.get('ok')) if c else None)
    if c and not c.get('ok'):
        return _row(f'{agent}.runs', 'runs', 'attention', 'test_failed', 'test', note=str(c.get('note') or '')[:200], **base)
    return _row(f'{agent}.runs', 'runs', 'ok', None, 'test', **base)


def claude_rows(p, facts, checks, tools):
    ev = AI.installed_events(_doc(p['claude_settings']))
    f = short(p['claude_settings'], p['home'])
    if not ev:
        hooks = _row('claude.hooks', 'hooks', 'missing', 'not_installed', 'install', agent='claude', file=f)
    elif set(AI.CLAUDE_EVENTS) - set(ev):
        hooks = _row('claude.hooks', 'hooks', 'attention', 'partial', 'install', agent='claude', events=len(ev), file=f)
    else:
        hooks = _row('claude.hooks', 'hooks', 'ok', agent='claude', events=len(ev), file=f)
    servers = _doc(p['claude_json']).get('mcpServers')
    if isinstance(servers, dict) and AI.MCP_NAME in servers:
        mcp = _row('claude.mcp', 'mcp', 'ok', agent='claude', name=AI.MCP_NAME, tools=tools)
    else:
        mcp = _row('claude.mcp', 'mcp', 'missing', 'not_configured', 'install', agent='claude', name=AI.MCP_NAME)
    return [hooks, mcp, _runs_row('claude', facts, checks)]


def _snake(event):
    return re.sub(r'(?<!^)(?=[A-Z])', '_', event).lower()


def codex_trusted(hooks_doc, hooks_file, config_text):
    """True when every hook of ours in hooks.json has a [hooks.state."<file>:<event>:<group>:<hook>"] table."""
    names = {n for n, _ in AI._split_tables(config_text or '') if n and n.startswith('hooks.state.')}
    ours = 0
    for ev, groups in ((hooks_doc or {}).get('hooks') or {}).items():
        for gi, g in enumerate(groups or []):
            for hi, h in enumerate((g.get('hooks') if isinstance(g, dict) else None) or []):
                if not AI.ours(h):
                    continue
                ours += 1
                if f'hooks.state."{hooks_file}:{_snake(ev)}:{gi}:{hi}"' not in names:
                    return False
    return ours > 0


def codex_rows(p, facts, checks, beats):
    doc = _doc(p['codex_hooks'])
    ev = AI.installed_events(doc)
    f = short(p['codex_hooks'], p['home'])
    cfg_text = AI._read(p['codex_config']) or ''
    if not ev:
        hooks = _row('codex.hooks', 'hooks', 'missing', 'not_installed', 'install', agent='codex', file=f)
    elif re.search(r'(?m)^\s*hooks\s*=\s*false', cfg_text):
        hooks = _row('codex.hooks', 'hooks', 'attention', 'hooks_off', 'how', agent='codex', events=len(ev), file=f)
    elif beats.get('codex', 0) > _mtime(p['codex_hooks']) or codex_trusted(doc, p['codex_hooks'], cfg_text):
        hooks = _row('codex.hooks', 'hooks', 'ok', agent='codex', events=len(ev), file=f)
    else:
        hooks = _row('codex.hooks', 'hooks', 'attention', 'trust', 'how', agent='codex', events=len(ev), file=f)
    if AI.toml_has_mcp(cfg_text):
        pre = any(n and n.startswith(f'mcp_servers.{AI.MCP_NAME}.tools.') for n, _ in AI._split_tables(cfg_text))
        mcp = _row('codex.mcp', 'mcp', 'ok', agent='codex', name=AI.MCP_NAME, pre_approved=pre)
    else:
        mcp = _row('codex.mcp', 'mcp', 'missing', 'not_configured', 'install', agent='codex', name=AI.MCP_NAME)
    return [hooks, mcp, _runs_row('codex', facts, checks)]


def antigravity_rows(p, beats):
    present = os.path.isdir(p['antigravity_plugins']) or os.path.isdir(p['antigravity_root'])
    hooks_file = os.path.join(p['antigravity_plugin'], 'hooks.json')
    doc = _doc(hooks_file)
    group = doc.get(AI.PLUGIN) if isinstance(doc.get(AI.PLUGIN), dict) else {}
    f = short(hooks_file, p['home'])
    if not present:
        hooks = _row('antigravity.hooks', 'hooks', 'missing', 'no_app', None, agent='antigravity')
    elif not group:
        hooks = _row('antigravity.hooks', 'hooks', 'missing', 'not_installed', 'install', agent='antigravity', file=f)
    elif AI.migrated_group(p):
        hooks = _row('antigravity.hooks', 'hooks', 'attention', 'migrated', 'how', agent='antigravity',
                     events=len(group), file=f)
    elif beats.get('antigravity', 0) > _mtime(hooks_file):
        hooks = _row('antigravity.hooks', 'hooks', 'ok', agent='antigravity', events=len(group), file=f)
    else:
        hooks = _row('antigravity.hooks', 'hooks', 'attention', 'restart', 'how', agent='antigravity',
                     events=len(group), file=f)
    mine = _doc(os.path.join(p['antigravity_plugin'], 'mcp_config.json'))
    if AI.MCP_NAME in (mine.get('mcpServers') or {}):
        mcp = _row('antigravity.mcp', 'mcp', 'ok', agent='antigravity', name=AI.MCP_NAME)
    elif present and AI.antigravity_mcp_elsewhere(p):
        mcp = _row('antigravity.mcp', 'mcp', 'ok', agent='antigravity', name=AI.MCP_NAME, shared=True)
    elif not present:
        mcp = _row('antigravity.mcp', 'mcp', 'missing', 'no_app', None, agent='antigravity', name=AI.MCP_NAME)
    else:
        mcp = _row('antigravity.mcp', 'mcp', 'missing', 'not_configured', 'install', agent='antigravity', name=AI.MCP_NAME)
    return [hooks, mcp]


def gemini_row(p, facts, checks):
    text = AI._read(p['gemini_settings'])
    doc = AI._json_or_empty(text) if text is not None else None
    binary = facts['bins'].get('gemini')
    base = dict(agent='gemini', version=facts['versions'].get('gemini') or None)
    if doc is None:                               # no settings file (or not JSON): the installer skips it too
        return _row('gemini.cli', 'gemini', 'missing', 'no_app' if text is None else 'bad_settings', None, **base)
    ev = AI.installed_events(doc)
    has_mcp = AI.MCP_NAME in (doc.get('mcpServers') or {})
    if not ev:
        return _row('gemini.cli', 'gemini', 'missing', 'not_installed', 'install', **base)
    base.update(events=len(ev), mcp=has_mcp)
    if not has_mcp or set(AI.GEMINI_EVENTS) - set(ev):
        return _row('gemini.cli', 'gemini', 'attention', 'partial', 'install', **base)
    c = checks.get('gemini') if isinstance(checks.get('gemini'), dict) else None
    if binary:
        base.update(executor='gemini', tested_at=c.get('at') if c else None, test_ok=bool(c.get('ok')) if c else None)
        if c and not c.get('ok'):
            return _row('gemini.cli', 'gemini', 'attention', 'test_failed', 'test', note=str(c.get('note') or '')[:200], **base)
    return _row('gemini.cli', 'gemini', 'ok', None, 'test' if binary else None, **base)


def hub_rows(cfg, store, facts, data_dir, live_ports):
    size, version = 0, None
    db = os.path.join(data_dir, 'hub.db')
    for f in (db, db + '-wal'):
        try:
            size += os.path.getsize(f)
        except OSError:
            pass
    refreshed = None
    if store is not None:
        try:
            version = store.version()
            r = store.db.execute('SELECT MAX(fetched_at) FROM pr_cache').fetchone()
            refreshed = float(r[0]) if r and r[0] else None
        except Exception:
            pass
    ok = os.path.isdir(data_dir) and version is not None
    data = _row('hub.data', 'data', 'ok' if ok else 'attention', None if ok else 'no_data',
                path=short(data_dir), db_version=version, size_bytes=size)
    proxy = _row('hub.proxy', 'proxy', 'ok' if facts['proxy'] else 'attention', None if facts['proxy'] else 'not_running',
                 None if facts['proxy'] else 'how', ports=[live_ports[0], live_ports[-1]])
    gh = facts['gh']
    if not gh['cli']:
        github = _row('hub.github', 'github', 'missing', 'not_found', 'how', cli=False)
    elif gh['signed_in'] is False:
        github = _row('hub.github', 'github', 'attention', 'sign_in', 'how', cli=True, signed_in=False)
    else:
        github = _row('hub.github', 'github', 'ok', cli=True, signed_in=gh['signed_in'], refreshed_at=refreshed)
    return [data, proxy, github]


def status(cfg, store, home=None, fresh=False, now=None, **slow):
    """The payload of GET /api/v2/setup. `slow` passes run / which / proxy / find_bin / key to slow_facts (tests)."""
    from . import executors as E
    from . import mcp_server
    from .discover import _util as U
    p = home_paths(home)
    facts = slow_facts(cfg, fresh=fresh, **slow)
    checks = E.last_checks(store) if store is not None else {}
    beats = _last_beats(store)
    try:
        tools = len(mcp_server.tools())
    except Exception:
        tools = None
    live = ((cfg or {}).get('ports') or {}).get('live') or [18810, 18889]
    groups = [
        {'id': 'claude', 'label': 'Claude Code', 'vendor': 'claude', 'rows': claude_rows(p, facts, checks, tools)},
        {'id': 'codex', 'label': 'Codex', 'vendor': 'openai', 'rows': codex_rows(p, facts, checks, beats)},
        {'id': 'antigravity', 'label': 'Antigravity / Gemini', 'vendor': 'gemini',
         'rows': antigravity_rows(p, beats) + [gemini_row(p, facts, checks)]},
        {'id': 'hub', 'label': '', 'vendor': None,
         'rows': hub_rows(cfg, store, facts, U.data_dir(cfg), [int(live[0]), int(live[-1])])},
    ]
    rows = [r for g in groups for r in g['rows']]
    installed = [r['agent'] for r in rows if r['kind'] in ('hooks', 'gemini') and r.get('events')]
    return {'checked_at': facts['at'], 'now': now or time.time(),
            'counts': {s: sum(1 for r in rows if r['state'] == s) for s in ('ok', 'attention', 'missing')},
            'hooks_installed': bool(installed), 'groups': groups}


# ---------------------------------------------------------------- install (the page's Install button)

def _plan(agent, home=None, py=None, hub=None):
    if agent not in AGENTS:
        raise SetupError(tr('agent can only be claude / codex / antigravity / gemini'))
    kw = {}
    if home:
        p = home_paths(home)
        kw = dict(claude_dir=os.path.join(home, '.claude'), codex_dir=os.path.join(home, '.codex'),
                  gemini_dir=p['gemini_dir'])
    try:
        return AI.plan('install', claude=agent == 'claude', codex=agent == 'codex', antigravity=agent == 'antigravity',
                       gemini=agent == 'gemini', py=py, hub=hub, **kw)
    except ValueError as e:
        raise SetupError(tr("Couldn't read the agent's settings: {v0}", v0=str(e)[:160]), 409)


def describe(pl, home=None):
    """A plan as the confirm dialog shows it: files (create / update / none), commands, notes."""
    files = []
    for path, old, new in pl.files:
        change = 'none' if old == new else ('create' if old is None else 'update')
        files.append({'path': short(path, home), 'change': change, 'backup': change == 'update'})
    return {'files': files, 'commands': [' '.join(AI._shq(x) for x in c) for c in pl.cmds], 'notes': list(pl.notes)}


def plan(agent, home=None, py=None, hub=None):
    """The installer's dry run for one agent. Writes nothing."""
    return {'agent': agent, 'dry_run': True, **describe(_plan(agent, home, py, hub), home)}


def apply(agent, home=None, py=None, hub=None, run=None, cfg=None):
    """Runs the installer for one agent (the same as `hub agents install --<agent>`); returns what it did. `failed`
    lists the steps that did not work (the claude CLI refusing `mcp add`), so the page can say so."""
    pl = _plan(agent, home, py, hub)
    out = describe(pl, home)
    if run is None:
        from . import executors as E

        def run(argv, **kw):
            # the server may run with a short PATH: use the claude the executor check found
            binary = E.find_bin(cfg, argv[0]) if argv and argv[0] in E.EXECUTORS else None
            return subprocess.run([binary or argv[0], *argv[1:]], **kw)
    try:
        done = AI.apply(pl, run=run)
    except OSError as e:
        raise SetupError(tr("Couldn't write the agent's settings: {v0}", v0=str(e)[:160]), 500)
    bust()
    bad = tr('failed ')
    return {'agent': agent, 'dry_run': False, **out, 'done': done, 'failed': [x for x in done if x.startswith(bad)]}
