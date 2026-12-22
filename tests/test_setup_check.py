"""Setup check (/setup): row states from files in a temp HOME, the installer's dry run and run (temp HOME only), the
slow-fact cache, and the two routes."""
import json
import os
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest import mock

from agent_hub import agents_install as AI
from agent_hub import executors as E
from agent_hub import setup_check as SC
from agent_hub.store import Store

PY, HUB = '/usr/bin/python3', '/opt/agent-hub/bin/hub'


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text if isinstance(text, str) else json.dumps(text))


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def fake_run(versions=None, gh_rc=0, calls=None):
    versions = versions or {}

    def run(argv, **kw):
        if calls is not None:
            calls.append(list(argv))
        if argv[1:] == ['--version']:
            return SimpleNamespace(returncode=0, stdout=versions.get(os.path.basename(argv[0]), ''), stderr='')
        if argv[1:] == ['auth', 'status']:
            return SimpleNamespace(returncode=gh_rc, stdout='', stderr='')
        return SimpleNamespace(returncode=0, stdout='', stderr='')
    return run


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = os.path.join(self.tmp.name, 'home')
        os.makedirs(self.home)
        self.data = os.path.join(self.tmp.name, 'data')
        self.store = Store(os.path.join(self.data, 'hub.db'))
        self.cfg = {'data_dir': self.data, 'ports': {'live': [18810, 18889]}}
        self.p = SC.home_paths(self.home)
        self.bins = {'claude': '/bin/claude', 'codex': '/bin/codex', 'gemini': None}
        self.calls = []
        SC.bust()
        SC._versions.clear()

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def status(self, fresh=True, gh='/bin/gh', gh_rc=0, proxy=True, **kw):
        env = mock.patch.dict(os.environ, {'AGENT_HUB_DATA': self.data})
        with env:
            return SC.status(self.cfg, self.store, home=self.home, fresh=fresh, key=self.tmp.name,
                             run=fake_run({'claude': '2.1.40 (Claude Code)', 'codex': 'codex-cli 0.179.0'}, gh_rc,
                                          self.calls),
                             which=lambda name: gh, proxy=lambda: 4242 if proxy else None,
                             find_bin=lambda name: self.bins.get(name), **kw)

    def rows(self, **kw):
        s = self.status(**kw)
        return {r['id']: r for g in s['groups'] for r in g['rows']}, s

    def install(self, agent):
        """The real installer, in the temp HOME, with the claude CLI stubbed."""
        return SC.apply(agent, home=self.home, py=PY, hub=HUB, run=lambda c, **kw: SimpleNamespace(returncode=0, stdout='', stderr=''))

    def beat(self, agent, ts):
        self.store.db.execute('INSERT INTO hook_beat(session, agent, event, ts) VALUES (?,?,?,?)',
                              (f'{agent}:s1', agent, 'Stop', ts))


class RowStates(Base):
    def test_an_empty_home_has_nothing_installed(self):
        rows, s = self.rows()
        self.assertEqual([g['id'] for g in s['groups']], ['claude', 'codex', 'antigravity', 'hub'])
        self.assertEqual([r['id'] for g in s['groups'] for r in g['rows']],
                         ['claude.hooks', 'claude.mcp', 'claude.runs', 'codex.hooks', 'codex.mcp', 'codex.runs',
                          'antigravity.hooks', 'antigravity.mcp', 'gemini.cli', 'hub.data', 'hub.proxy', 'hub.github'])
        self.assertFalse(s['hooks_installed'])
        for rid in ('claude.hooks', 'claude.mcp', 'codex.hooks', 'codex.mcp'):
            self.assertEqual((rows[rid]['state'], rows[rid]['action']), ('missing', 'install'), rid)
        # neither app is on this machine: nothing to install into
        self.assertEqual((rows['antigravity.hooks']['state'], rows['antigravity.hooks']['reason']), ('missing', 'no_app'))
        self.assertNotIn('action', rows['antigravity.hooks'])
        self.assertEqual((rows['gemini.cli']['state'], rows['gemini.cli']['reason']), ('missing', 'no_app'))
        self.assertNotIn('action', rows['gemini.cli'])
        self.assertEqual(s['counts'], {'ok': 5, 'attention': 0, 'missing': 7})

    def test_claude_installed_is_ok_with_events_file_and_tool_count(self):
        self.install('claude')
        write(self.p['claude_json'], {'mcpServers': {'agent-hub': {'command': PY, 'args': [HUB, 'mcp']}}})
        rows, s = self.rows()
        self.assertEqual(rows['claude.hooks'], {'id': 'claude.hooks', 'kind': 'hooks', 'state': 'ok', 'agent': 'claude',
                                                'events': len(AI.CLAUDE_EVENTS), 'file': '~/.claude/settings.json'})
        self.assertEqual(rows['claude.mcp']['state'], 'ok')
        self.assertGreater(rows['claude.mcp']['tools'], 10)
        self.assertTrue(s['hooks_installed'])

    def test_claude_hooks_with_events_missing_need_a_reinstall(self):
        self.install('claude')
        doc = json.loads(read(self.p['claude_settings']))
        del doc['hooks']['Stop']
        write(self.p['claude_settings'], doc)
        rows, _ = self.rows()
        self.assertEqual((rows['claude.hooks']['state'], rows['claude.hooks']['reason'], rows['claude.hooks']['action']),
                         ('attention', 'partial', 'install'))

    def test_runs_row_version_last_check_and_missing_cli(self):
        rows, _ = self.rows()
        self.assertEqual((rows['claude.runs']['state'], rows['claude.runs']['version'], rows['claude.runs']['action']),
                         ('ok', '2.1.40', 'test'))
        self.assertNotIn('tested_at', rows['claude.runs'])
        self.store.kv_set(E.CHECK_KEY, {'claude': {'ok': True, 'at': 1000.0, 'note': 'Answered: OK'},
                                        'codex': {'ok': False, 'at': 2000.0, 'note': 'Not signed in: run codex login'}})
        rows, _ = self.rows()
        self.assertEqual((rows['claude.runs']['state'], rows['claude.runs']['tested_at'], rows['claude.runs']['test_ok']),
                         ('ok', 1000.0, True))
        self.assertEqual((rows['codex.runs']['state'], rows['codex.runs']['reason'], rows['codex.runs']['action']),
                         ('attention', 'test_failed', 'test'))
        self.assertIn('codex login', rows['codex.runs']['note'])
        self.bins['codex'] = None
        rows, _ = self.rows()
        self.assertEqual((rows['codex.runs']['state'], rows['codex.runs']['reason'], rows['codex.runs']['action']),
                         ('missing', 'not_found', 'how'))

    def test_codex_hooks_wait_for_trust_until_codex_lists_them_or_a_hook_arrives(self):
        self.install('codex')
        rows, _ = self.rows()
        self.assertEqual((rows['codex.hooks']['state'], rows['codex.hooks']['reason'], rows['codex.hooks']['action']),
                         ('attention', 'trust', 'how'))
        self.assertEqual(rows['codex.mcp'], {'id': 'codex.mcp', 'kind': 'mcp', 'state': 'ok', 'agent': 'codex',
                                             'name': 'agent-hub', 'pre_approved': True})
        # a hook reached the hub after hooks.json was written: Codex runs them
        self.beat('codex', time.time() + 60)
        self.assertEqual(self.rows()[0]['codex.hooks']['state'], 'ok')
        self.store.db.execute('DELETE FROM hook_beat')
        self.assertEqual(self.rows()[0]['codex.hooks']['state'], 'attention')
        # Codex wrote a trust entry for each of our hooks
        f = self.p['codex_hooks']
        doc = json.loads(read(f))
        state = ''.join(f'\n[hooks.state."{f}:{SC._snake(ev)}:{gi}:0"]\ntrusted_hash = "sha256:00"\n'
                        for ev, groups in doc['hooks'].items() for gi, _ in enumerate(groups))
        with open(self.p['codex_config'], 'a', encoding='utf-8') as fh:
            fh.write('\n[hooks.state]\n' + state)
        self.assertEqual(self.rows()[0]['codex.hooks']['state'], 'ok')

    def test_codex_trust_is_per_hook_position(self):
        f = '/h/.codex/hooks.json'
        cmd = AI.hook_cmd(PY, HUB, 'codex', 'Stop')
        doc = {'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': 'other'}]},
                                  {'hooks': [{'type': 'command', 'command': cmd}]}]}}
        self.assertFalse(SC.codex_trusted(doc, f, f'[hooks.state."{f}:stop:0:0"]\ntrusted_hash = "x"\n'))
        self.assertTrue(SC.codex_trusted(doc, f, f'[hooks.state."{f}:stop:1:0"]\ntrusted_hash = "x"\n'))
        self.assertFalse(SC.codex_trusted({'hooks': {}}, f, ''))

    def test_codex_hooks_turned_off_in_features(self):
        self.install('codex')
        with open(self.p['codex_config'], 'a', encoding='utf-8') as fh:
            fh.write('\n[features]\nhooks = false\n')
        r = self.rows()[0]['codex.hooks']
        self.assertEqual((r['state'], r['reason'], r['action']), ('attention', 'hooks_off', 'how'))

    def test_antigravity_plugin_needs_a_restart_until_a_hook_arrives(self):
        os.makedirs(self.p['antigravity_plugins'])
        rows, _ = self.rows()
        self.assertEqual((rows['antigravity.hooks']['state'], rows['antigravity.hooks']['action']), ('missing', 'install'))
        self.assertEqual((rows['antigravity.mcp']['state'], rows['antigravity.mcp']['action']), ('missing', 'install'))
        self.install('antigravity')
        rows, _ = self.rows()
        self.assertEqual((rows['antigravity.hooks']['state'], rows['antigravity.hooks']['reason'], rows['antigravity.hooks']['action']),
                         ('attention', 'restart', 'how'))
        self.assertEqual(rows['antigravity.mcp']['state'], 'ok')
        self.assertNotIn('shared', rows['antigravity.mcp'])
        self.beat('antigravity', time.time() + 60)
        self.assertEqual(self.rows()[0]['antigravity.hooks']['state'], 'ok')

    def test_antigravity_uses_an_mcp_server_configured_elsewhere_and_names_the_migrated_group(self):
        write(os.path.join(self.p['antigravity_plugins'], 'migrated-settings', 'mcp_config.json'),
              {'mcpServers': {'agent-hub': {'command': PY}}})
        write(os.path.join(self.p['antigravity_plugins'], 'migrated-settings', 'hooks.json'),
              {'claude-agent-hub': {'Stop': []}})
        self.install('antigravity')
        rows, _ = self.rows()
        self.assertEqual((rows['antigravity.mcp']['state'], rows['antigravity.mcp']['shared']), ('ok', True))
        self.assertEqual((rows['antigravity.hooks']['state'], rows['antigravity.hooks']['reason']), ('attention', 'migrated'))

    def test_gemini_cli_row(self):
        write(self.p['gemini_settings'], {'theme': 'x'})
        r = self.rows()[0]['gemini.cli']
        self.assertEqual((r['state'], r['reason'], r['action']), ('missing', 'not_installed', 'install'))
        self.install('gemini')
        r = self.rows()[0]['gemini.cli']
        self.assertEqual((r['state'], r['events'], r['mcp']), ('ok', len(AI.GEMINI_EVENTS), True))
        self.assertNotIn('action', r)                      # no CLI found: nothing to test
        self.bins['gemini'] = '/bin/gemini'
        r = self.rows()[0]['gemini.cli']
        self.assertEqual((r['state'], r['action'], r['executor']), ('ok', 'test', 'gemini'))
        write(self.p['gemini_settings'], '[1, 2]')
        r = self.rows()[0]['gemini.cli']
        self.assertEqual((r['state'], r['reason']), ('missing', 'bad_settings'))

    def test_hub_rows(self):
        self.store.pr_put('https://github.com/acme/shop/pull/7', {'state': 'OPEN'}, fetched_at=1234.0)
        rows, _ = self.rows()
        d = rows['hub.data']
        self.assertEqual((d['state'], d['db_version']), ('ok', self.store.version()))
        self.assertGreater(d['size_bytes'], 0)
        self.assertEqual(rows['hub.proxy'], {'id': 'hub.proxy', 'kind': 'proxy', 'state': 'ok', 'ports': [18810, 18889]})
        self.assertEqual(rows['hub.github'], {'id': 'hub.github', 'kind': 'github', 'state': 'ok', 'cli': True,
                                              'signed_in': True, 'refreshed_at': 1234.0})
        rows, _ = self.rows(proxy=False, gh_rc=1)
        self.assertEqual((rows['hub.proxy']['state'], rows['hub.proxy']['reason'], rows['hub.proxy']['action']),
                         ('attention', 'not_running', 'how'))
        self.assertEqual((rows['hub.github']['state'], rows['hub.github']['reason'], rows['hub.github']['action']),
                         ('attention', 'sign_in', 'how'))
        with mock.patch.object(SC.os.path, 'isfile', return_value=False):
            rows, _ = self.rows(gh=None)
        self.assertEqual((rows['hub.github']['state'], rows['hub.github']['reason']), ('missing', 'not_found'))

    def test_slow_facts_are_cached_until_check_again(self):
        self.status(fresh=True)
        n = len(self.calls)
        self.assertEqual(sorted(c[-1] for c in self.calls), ['--version', '--version', 'status'])
        self.status(fresh=False)
        self.assertEqual(len(self.calls), n)               # nothing shelled out again
        self.status(fresh=True)                            # "Check again": gh is asked again, versions stay per binary
        self.assertEqual([c[1:] for c in self.calls[n:]], [['auth', 'status']])


class Install(Base):
    def test_dry_run_lists_the_files_and_writes_nothing(self):
        write(self.p['claude_settings'], {'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': 'mine'}]}]}})
        before = read(self.p['claude_settings'])
        d = SC.plan('claude', home=self.home, py=PY, hub=HUB)
        self.assertEqual(d['files'], [{'path': '~/.claude/settings.json', 'change': 'update', 'backup': True}])
        self.assertEqual(d['commands'], [f'claude mcp add -s user agent-hub -- {PY} {HUB} mcp'])
        self.assertTrue(d['dry_run'])
        self.assertEqual(read(self.p['claude_settings']), before)
        self.assertEqual(os.listdir(os.path.dirname(self.p['claude_settings'])), ['settings.json'])
        d = SC.plan('codex', home=self.home, py=PY, hub=HUB)
        self.assertEqual([(f['path'], f['change'], f['backup']) for f in d['files']],
                         [('~/.codex/hooks.json', 'create', False), ('~/.codex/config.toml', 'create', False)])
        self.assertFalse(os.path.exists(self.p['codex_hooks']))

    def test_install_writes_backs_up_and_keeps_other_hooks(self):
        write(self.p['claude_settings'], {'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': 'mine'}]}]}})
        ran = []
        out = SC.apply('claude', home=self.home, py=PY, hub=HUB,
                       run=lambda c, **kw: ran.append(c) or SimpleNamespace(returncode=0, stdout='', stderr=''))
        self.assertFalse(out['dry_run'])
        self.assertEqual(ran, [['claude', 'mcp', 'add', '-s', 'user', 'agent-hub', '--', PY, HUB, 'mcp']])
        doc = json.loads(read(self.p['claude_settings']))
        self.assertEqual(doc['hooks']['Stop'][0]['hooks'][0]['command'], 'mine')
        self.assertEqual(sorted(AI.installed_events(doc)), sorted(AI.CLAUDE_EVENTS))
        backups = [f for f in os.listdir(os.path.dirname(self.p['claude_settings'])) if '.agent-hub-backup-' in f]
        self.assertEqual(len(backups), 1)
        self.assertTrue(any(line.startswith('backup ') for line in out['done']))
        # a second install has nothing left to change
        self.assertEqual(SC.plan('claude', home=self.home, py=PY, hub=HUB)['files'][0]['change'], 'none')

    def test_a_failed_command_is_reported_and_the_cli_is_found_off_path(self):
        out = SC.apply('claude', home=self.home, py=PY, hub=HUB,
                       run=lambda c, **kw: SimpleNamespace(returncode=1, stdout='', stderr='boom'))
        self.assertEqual(len(out['failed']), 1)
        self.assertTrue(out['failed'][0].startswith('failed claude mcp add'), out['failed'])
        self.assertIn(out['failed'][0], out['done'])
        ran = []
        with mock.patch.object(E, 'find_bin', return_value='/opt/tools/claude'), \
                mock.patch.object(SC.subprocess, 'run', side_effect=lambda argv, **kw: ran.append(argv) or SimpleNamespace(returncode=0, stdout='', stderr='')):
            out = SC.apply('claude', home=self.home, py=PY, hub=HUB, cfg=self.cfg)
        self.assertEqual(ran[0][:3], ['/opt/tools/claude', 'mcp', 'add'])
        self.assertEqual(out['failed'], [])

    def test_unknown_agent_and_unreadable_settings(self):
        with self.assertRaises(SC.SetupError) as cm:
            SC.plan('cursor', home=self.home)
        self.assertEqual(cm.exception.status, 400)
        write(self.p['claude_settings'], {'hooks': []})
        with self.assertRaises(SC.SetupError) as cm:
            SC.plan('claude', home=self.home, py=PY, hub=HUB)
        self.assertEqual(cm.exception.status, 409)

    def test_install_refreshes_the_cached_check(self):
        self.status(fresh=True)
        self.assertIn(self.tmp.name, SC._cache)
        self.install('codex')
        self.assertNotIn(self.tmp.name, SC._cache)


class Routes(Base):
    def test_get_and_install_routes(self):
        from agent_hub.server import routes_setup as R
        from agent_hub.server import writes as W
        with mock.patch.object(W, 'cfg', return_value=self.cfg), mock.patch.object(W, 'get_store', return_value=self.store), \
                mock.patch.object(SC, 'status', return_value={'groups': []}) as st:
            self.assertEqual(R.get_setup(None, {'fresh': ['1']}), {'groups': []})
            self.assertTrue(st.call_args.kwargs['fresh'])
            R.get_setup(None, {})
            self.assertFalse(st.call_args.kwargs['fresh'])
        with mock.patch.object(SC, 'plan', return_value={'dry_run': True}) as plan, \
                mock.patch.object(SC, 'apply', return_value={'dry_run': False}) as apply:
            self.assertEqual(R.install(None, {'agent': 'codex'}), {'dry_run': True})        # dry run unless told
            apply.assert_not_called()
            self.assertEqual(R.install(None, {'agent': 'codex', 'dry_run': False}), {'dry_run': False})
            plan.assert_called_once_with('codex')
            apply.assert_called_once_with('codex', cfg=mock.ANY)
            with self.assertRaises(W.WriteError):
                R.install(None, {'agent': 'codex', 'dry_run': 'no'})
        with self.assertRaises(W.WriteError) as cm:
            R.install(None, {'agent': 'nope'})
        self.assertEqual(cm.exception.status, 400)

    def test_routes_are_registered(self):
        from agent_hub.server import plugins as P
        P.reset()
        self.assertTrue(any(rx.match('/api/v2/setup') for rx, _ in P.read_routes()))
        self.assertTrue(any(m == 'POST' and rx.match('/api/v2/setup/install') for m, rx, _ in P.write_routes()))
        self.assertTrue(any(rx.match('/api/v2/spend') for rx, _ in P.read_routes()))


if __name__ == '__main__':
    unittest.main()
