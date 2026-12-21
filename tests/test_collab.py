"""Agents report and declare their own work (docs/api-v3.md § M): hook ingestion, the spool, beats on the board,
claim rules, and the installer's merge / uninstall on temporary copies of real-shaped config files."""
import json
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures'))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import datafix as X  # noqa: E402
from agent_hub import agents_install as AI  # noqa: E402
from agent_hub import board  # noqa: E402
from agent_hub import collab as CL  # noqa: E402
from agent_hub import hooks as HK  # noqa: E402
from agent_hub.store import Missing, Store  # noqa: E402

CLI_BG = '77777777-7777-4777-8777-777777777777'


def claude_payload(event, sid, **kw):
    base = {'session_id': sid, 'transcript_path': f'/x/{sid}.jsonl', 'cwd': '/repo', 'hook_event_name': event,
            'permission_mode': 'default'}
    base.update(kw)
    return base


def codex_payload(event, sid, **kw):
    base = {'session_id': sid, 'transcript_path': None, 'cwd': '/repo', 'hook_event_name': event,
            'model': 'gpt-6.3-astra', 'permission_mode': 'default', 'turn_id': 't1'}
    base.update(kw)
    return base


class HookPayloads(unittest.TestCase):
    """Event -> state for every event the installer wires (payload shapes: Claude Code 2.1.336 / Codex 0.179.0)."""

    def test_claude_events(self):
        cases = [
            (claude_payload('SessionStart', 's1', source='startup', model='claude-opus-5-5'), 'idle', ''),
            (claude_payload('UserPromptSubmit', 's1', prompt='Build a board' * 100), 'running', ''),
            (claude_payload('PostToolUse', 's1', tool_name='Bash', tool_input={}, tool_response={}), 'running', ''),
            (claude_payload('Stop', 's1', stop_hook_active=False), 'idle', ''),
            (claude_payload('SubagentStop', 's1', agent_id='a', agent_transcript_path='', agent_type='x'), None, ''),
            (claude_payload('Notification', 's1', message='Claude needs your permission to use Bash', title='t',
                            notification_type='permission_prompt'), 'waiting', 'Claude needs your permission to use Bash'),
            (claude_payload('Notification', 's1', message='Claude is waiting for your input',
                            notification_type='idle_prompt'), None, ''),
            (claude_payload('SessionEnd', 's1', reason='prompt_input_exit'), 'done', ''),
        ]
        for p, state, needs in cases:
            b = HK.beat_of('claude', p['hook_event_name'], p, now=100)
            self.assertEqual((b['state'], b['needs']), (state, needs), p['hook_event_name'])
            self.assertEqual((b['session'], b['agent'], b['ts']), ('s1', 'claude', 100))
        b = HK.beat_of('claude', 'UserPromptSubmit', cases[1][0])
        self.assertEqual(len(b['prompt_excerpt']), 200)
        self.assertEqual(b['prompt_hash'], CL.prompt_hash('Build a board' * 100))
        self.assertEqual(HK.beat_of('claude', 'SessionStart', cases[0][0])['model'], 'claude-opus-5-5')

    def test_codex_events(self):
        for ev, state in (('SessionStart', 'idle'), ('UserPromptSubmit', 'running'), ('PostToolUse', 'running'),
                          ('Stop', 'idle'), ('Interrupt', 'idle'), ('SessionEnd', 'done'), ('PermissionRequest', 'waiting')):
            p = codex_payload(ev, 'th1', tool_name='shell', tool_input={'cmd': 'ls'}, prompt='hi')
            b = HK.beat_of('codex', ev, p)
            self.assertEqual(b['state'], state, ev)
            self.assertEqual(b['model'], 'gpt-6.3-astra')
        b = HK.beat_of('codex', 'PermissionRequest', codex_payload('PermissionRequest', 'th1', tool_name='shell'))
        self.assertEqual(b['needs'], 'Waiting for your approval: shell')

    def test_garbage_and_no_session(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(HK.run('claude', 'Stop', b'not json{', port=1, data_dir=d), '')
            self.assertEqual(HK.run('claude', 'Stop', b'[]', port=1, data_dir=d), '')
            self.assertEqual(HK.run('claude', 'Stop', b'{"cwd": "/x"}', port=1, data_dir=d), '')
            self.assertEqual(HK.run('claude', 'Stop', b'', port=1, data_dir=d), '')
            with open(os.path.join(d, HK.LOG), encoding='utf-8') as f:
                log = f.read()
            self.assertIn('not JSON', log)
            self.assertFalse(os.path.exists(os.path.join(d, HK.SPOOL)))

    def test_output_only_for_context_events(self):
        out = json.loads(HK.output('UserPromptSubmit', 'You are HUB-1'))
        self.assertEqual(out, {'hookSpecificOutput': {'hookEventName': 'UserPromptSubmit', 'additionalContext': 'You are HUB-1'}})
        self.assertEqual(HK.output('Stop', 'x'), '')
        self.assertEqual(HK.output('SessionStart', ''), '')


class SpoolAndBeats(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))

    def tearDown(self):
        self.st.close()
        self.tmp.cleanup()

    def test_hub_down_goes_to_spool_then_ingested(self):
        port = 1                                          # nothing listens on port 1
        raw = json.dumps(codex_payload('UserPromptSubmit', 'th9', prompt='Write tests')).encode()
        self.assertEqual(HK.run('codex', 'UserPromptSubmit', raw, port=port, data_dir=self.tmp.name), '')
        raw2 = json.dumps(codex_payload('Stop', 'th9', last_assistant_message=None, stop_hook_active=False)).encode()
        HK.run('codex', 'Stop', raw2, port=port, data_dir=self.tmp.name)
        self.assertTrue(os.path.getsize(os.path.join(self.tmp.name, HK.SPOOL)) > 0)
        self.assertEqual(HK.ingest_spool(self.st, self.tmp.name), 2)
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, HK.SPOOL)))
        b = CL.beats(self.st)['th9']
        self.assertEqual((b['agent'], b['event'], b['state'], b['n']), ('codex', 'Stop', 'idle', 2))
        self.assertEqual(b['prompt_excerpt'], 'Write tests')                  # kept from the earlier prompt event
        self.assertEqual(HK.ingest_spool(self.st, self.tmp.name), 0)

    def test_late_older_beat_never_wins(self):
        CL.record_beat(self.st, {'session': 's', 'agent': 'claude', 'event': 'Stop', 'state': 'idle', 'ts': 200})
        CL.record_beat(self.st, {'session': 's', 'agent': 'claude', 'event': 'UserPromptSubmit', 'state': 'running',
                                 'ts': 100})
        self.assertEqual(CL.beats(self.st)['s']['state'], 'idle')
        CL.record_beat(self.st, {'session': 'desktop:s', 'agent': 'claude', 'event': 'SubagentStop', 'state': None,
                                 'ts': 300})
        b = CL.beats(self.st)['s']
        self.assertEqual((b['event'], b['state']), ('SubagentStop', 'idle'))    # no state: keeps the previous one
        with self.assertRaises(ValueError):
            CL.record_beat(self.st, {'agent': 'claude', 'event': 'Stop'})


class BoardWithBeatsAndClaims(unittest.TestCase):
    def setUp(self):
        os.environ.pop('AGENT_HUB_DATA', None)
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg, self.root = X.make_env(self.tmp.name)
        board.set_pr_fetcher(lambda u: None)
        self.st = Store(os.path.join(self.tmp.name, 'hub.db'))
        self.now = X.NOW

    def tearDown(self):
        board.set_pr_fetcher(board.gh_fetch_pr)
        self.st.close()
        self.tmp.cleanup()

    def build(self):
        return board.build(self.cfg, store=self.st, block_prs=True)

    def issue_of(self, b, native):
        return next(i for i in b['issues'] if any(w['native_id'] == native for w in i['workspaces']))

    def ws(self, b, native):
        return next(w for i in b['issues'] for w in i['workspaces'] if w['native_id'] == native)

    def beat(self, sid, event, state, ago=10, agent='claude', **kw):
        CL.record_beat(self.st, {'session': sid, 'agent': agent, 'event': event, 'state': state,
                                 'ts': self.now - ago, **kw})

    def test_fresh_hook_state_wins_and_shows_its_source(self):
        b = self.build()
        self.assertEqual(self.ws(b, X.CODEX_EXEC)['state'], 'done')
        self.assertEqual(self.ws(b, X.CODEX_EXEC)['state_source'], 'inferred')
        self.beat(X.CODEX_EXEC, 'PermissionRequest', 'waiting', agent='codex', needs='Waiting for your approval: shell', model='gpt-x')
        self.beat(CLI_BG, 'Stop', 'idle')
        b = self.build()
        w = self.ws(b, X.CODEX_EXEC)
        self.assertEqual((w['state'], w['state_source'], w['needs'], w['live']), ('waiting', 'hook', 'Waiting for your approval: shell', True))
        i = self.issue_of(b, X.CODEX_EXEC)
        self.assertEqual((i['column'], i['state_source'], i['needs']), ('attention', 'hook', 'Waiting for your approval: shell'))
        self.assertFalse(i['state_guessed'])
        self.assertEqual(self.ws(b, CLI_BG)['state'], 'idle')

    def test_stale_beat_falls_back_and_session_end_holds(self):
        self.beat(CLI_BG, 'UserPromptSubmit', 'waiting', ago=CL.LIVE_S + 5)
        b = self.build()
        self.assertEqual(self.ws(b, CLI_BG)['state_source'], 'inferred')
        self.beat(X.TCLI, 'SessionEnd', 'done', ago=900)        # older than 10 min, but nothing newer since
        b = self.build()
        self.assertEqual(self.ws(b, X.TCLI)['state'], 'done')
        self.assertEqual(self.ws(b, X.TCLI)['state_source'], 'hook')

    def test_claim_task_moves_session_and_conflicts(self):
        b = self.build()
        target = self.issue_of(b, X.A)
        label = f"{target['space']}-{target['seq']}"
        self.beat(CLI_BG, 'UserPromptSubmit', 'running')
        self.beat(X.CODEX_EXEC, 'UserPromptSubmit', 'running', agent='codex')
        c = CL.claim(self.st, CLI_BG, issue=label, agent='claude', now=self.now)
        self.assertEqual((c['issue_id'], c['issue_key']), (target['id'], label))
        with self.assertRaises(CL.ClaimConflict) as cm:
            CL.claim(self.st, X.CODEX_EXEC, issue=target['id'], agent='codex', now=self.now)
        self.assertIn(CLI_BG, cm.exception.msg)
        self.assertIn(label, cm.exception.msg)
        b = self.build()
        i = self.issue_of(b, CLI_BG)
        self.assertEqual(i['id'], target['id'])
        self.assertEqual([c['session'] for c in i['claims']], [CLI_BG])
        self.assertTrue(i['claims'][0]['live'])
        self.assertNotIn(CLI_BG, [w['native_id'] for x in b['issues'] if x['id'] != target['id'] for w in x['workspaces']])
        f = CL.claim(self.st, X.CODEX_EXEC, issue=label, agent='codex', force=True, now=self.now)
        self.assertTrue(f['forced'])
        self.assertEqual(CL.holder_of(self.st, target['id'], 'other', self.now)['session'], X.CODEX_EXEC)
        CL.release(self.st, X.CODEX_EXEC)
        self.beat(CLI_BG, 'SessionEnd', 'done', ago=1)              # the other holder ended: no live holder left
        self.assertIsNone(CL.holder_of(self.st, target['id'], 'other', self.now))
        with self.assertRaises(Missing):
            CL.claim(self.st, CLI_BG, issue='NOPE-99')

    def test_requirement_claims_create_in_the_tasks_space_and_theme(self):
        b = self.build()
        i = self.issue_of(b, CLI_BG)
        self.assertIsNone(i['project_id'])
        c = CL.claim(self.st, CLI_BG, new_requirement='  Jira-like board ', theme='Frontend', agent='claude')
        self.assertEqual((c['requirement'], c['theme']), ('Jira-like board', 'Frontend'))
        b = self.build()
        i = self.issue_of(b, CLI_BG)
        p = next(p for p in b['projects'] if p['id'] == c['requirement_id'])
        self.assertEqual((i['project_id'], p['theme'], p['space']), (c['requirement_id'], 'Frontend', i['space']))
        self.assertEqual(i['membership']['source'], 'agent')
        self.assertEqual(i['claims'][0]['requirement'], 'Jira-like board')
        # the same title again reuses it; an existing requirement by key and by title
        again = CL.claim(self.st, X.CODEX_EXEC, new_requirement='jira-like board', agent='codex')
        self.assertEqual(again['requirement_id'], c['requirement_id'])
        self.assertEqual(CL.claim(self.st, X.CODEX_EXEC, requirement='ACME-1949')['requirement_id'], 'p_ACME-1949')
        with self.assertRaises(Missing):
            CL.claim(self.st, X.CODEX_EXEC, requirement='No such')
        with self.assertRaises(ValueError):
            CL.claim(self.st, X.CODEX_EXEC)

    def test_user_manual_move_beats_a_claim(self):
        b = self.build()
        self.st.lock_membership('claude-cli:' + CLI_BG, 'project:p_ACME-1949')
        CL.claim(self.st, CLI_BG, new_requirement='Another requirement')
        b = self.build()
        i = self.issue_of(b, CLI_BG)
        self.assertEqual(i['project_id'], 'p_ACME-1949')
        self.assertEqual(i['membership']['source'], 'manual')

    def test_status_reported_by_the_agent(self):
        CL.set_status(self.st, CLI_BG, 'Writing tests', 'waiting', agent='claude', now=time.time())
        b = board.build(self.cfg, store=self.st, block_prs=True)
        i = self.issue_of(b, CLI_BG)
        self.assertEqual(i['claims'][0]['text'], 'Writing tests')
        with self.assertRaises(ValueError):
            CL.set_status(self.st, CLI_BG, '', 'bogus')


# ---------------------------------------------------------------- installer

SETTINGS = {
    'model': 'opus',
    'hooks': {
        'UserPromptSubmit': [
            {'hooks': [{'type': 'command', 'command': '~/.claude/hooks/other-hook.sh'}]},
            {'matcher': '', 'hooks': [{'type': 'command', 'command': 'node other-hook.js UserPromptSubmit', 'timeout': 5,
                                       'async': True}]},
        ],
        'PreToolUse': [{'matcher': 'Bash', 'hooks': [{'type': 'command', 'command': 'guard.sh'}]}],
    },
    'permissions': {'allow': ['Bash(ls:*)']},
}
CODEX_HOOKS = {'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': 'python3 other_hook.py --agent codex Stop'}]}]}}
CODEX_TOML = ('model = "gpt-6.3-astra"\nnotify = ["/Apps/Sky.app/Client", "turn-ended"]\n\n[features]\nhooks = true\n\n'
              '[mcp_servers.context7]\ncommand = "npx"\nargs = ["-y", "@upstash/context7-mcp"]\n\n'
              '[projects."/Users/x/repo"]\ntrust_level = "trusted"\n')


class Installer(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cd = os.path.join(self.tmp.name, 'claude')
        self.xd = os.path.join(self.tmp.name, 'codex')
        os.makedirs(self.cd)
        os.makedirs(self.xd)
        self.write(os.path.join(self.cd, 'settings.json'), json.dumps(SETTINGS, indent=2) + '\n')
        self.write(os.path.join(self.xd, 'hooks.json'), json.dumps(CODEX_HOOKS, indent=2) + '\n')
        self.write(os.path.join(self.xd, 'config.toml'), CODEX_TOML)
        self.ran = []

    def tearDown(self):
        self.tmp.cleanup()

    @staticmethod
    def write(p, s):
        with open(p, 'w', encoding='utf-8') as f:
            f.write(s)

    @staticmethod
    def read(p):
        with open(p, encoding='utf-8') as f:
            return f.read()

    def run_cmd(self, argv, **kw):
        self.ran.append(argv)

        class R:
            returncode, stdout, stderr = 0, '', ''
        return R()

    def plan(self, action):
        return AI.plan(action, py='/usr/bin/python3', hub='/opt/hub/bin/hub', claude_dir=self.cd, codex_dir=self.xd)

    def test_dry_run_writes_nothing_and_shows_everything(self):
        before = {p: self.read(p) for p in AI.paths(self.cd, self.xd).values()}
        text = self.plan('install').diff()
        for ev in AI.CLAUDE_EVENTS:
            self.assertIn(f'hook claude {ev} 2>/dev/null || true', text)
        for ev in AI.CODEX_EVENTS:
            self.assertIn(f'hook codex {ev} 2>/dev/null || true', text)
        self.assertIn('[mcp_servers.agent-hub]', text)
        self.assertIn('$ claude mcp add -s user agent-hub -- /usr/bin/python3 /opt/hub/bin/hub mcp', text)
        self.assertEqual({p: self.read(p) for p in before}, before)

    def test_install_merges_is_idempotent_and_uninstall_reverts(self):
        AI.apply(self.plan('install'), run=self.run_cmd, stamp='t1')
        s = json.loads(self.read(os.path.join(self.cd, 'settings.json')))
        self.assertEqual(s['model'], 'opus')
        self.assertEqual(s['permissions'], SETTINGS['permissions'])
        ups = s['hooks']['UserPromptSubmit']
        self.assertEqual(ups[:2], SETTINGS['hooks']['UserPromptSubmit'])
        self.assertNotIn('async', ups[2]['hooks'][0])                       # sync: may return additionalContext
        self.assertNotIn('async', s['hooks']['Stop'][0]['hooks'][0])   # Stop can ask for one more step
        self.assertTrue(s['hooks']['PostToolUse'][0]['hooks'][0]['async'])
        self.assertEqual(s['hooks']['PreToolUse'], SETTINGS['hooks']['PreToolUse'])
        self.assertEqual(sorted(AI.installed_events(s)), sorted(AI.CLAUDE_EVENTS))
        x = json.loads(self.read(os.path.join(self.xd, 'hooks.json')))
        self.assertEqual(x['hooks']['Stop'][0], CODEX_HOOKS['hooks']['Stop'][0])
        self.assertEqual(sorted(AI.installed_events(x)), sorted(AI.CODEX_EVENTS))
        toml = self.read(os.path.join(self.xd, 'config.toml'))
        self.assertTrue(toml.startswith(CODEX_TOML))
        self.assertIn('notify = ["/Apps/Sky.app/Client", "turn-ended"]', toml)
        self.assertIn('[mcp_servers.agent-hub]\ncommand = "/usr/bin/python3"\nargs = ["/opt/hub/bin/hub", "mcp"]', toml)
        self.assertTrue(os.path.exists(os.path.join(self.cd, 'settings.json.agent-hub-backup-t1')))
        self.assertEqual(self.ran, [['claude', 'mcp', 'add', '-s', 'user', 'agent-hub', '--', '/usr/bin/python3',
                                     '/opt/hub/bin/hub', 'mcp']])
        once = {p: self.read(p) for p in AI.paths(self.cd, self.xd).values()}
        p2 = self.plan('install')
        self.assertTrue(all(old == new for _, old, new in p2.files))           # second install: nothing to change
        AI.apply(p2, run=self.run_cmd, stamp='t2')
        self.assertEqual({p: self.read(p) for p in once}, once)
        AI.apply(self.plan('uninstall'), run=self.run_cmd, stamp='t3')
        self.assertEqual(json.loads(self.read(os.path.join(self.cd, 'settings.json'))), SETTINGS)
        self.assertEqual(json.loads(self.read(os.path.join(self.xd, 'hooks.json'))), CODEX_HOOKS)
        self.assertEqual(self.read(os.path.join(self.xd, 'config.toml')), CODEX_TOML)
        self.assertEqual(self.ran[-1], ['claude', 'mcp', 'remove', '-s', 'user', 'agent-hub'])

    def test_missing_files_and_check(self):
        empty = os.path.join(self.tmp.name, 'none')
        pl = AI.plan('install', py='/p', hub='/h', claude_dir=os.path.join(empty, 'c'), codex_dir=os.path.join(empty, 'x'))
        AI.apply(pl, run=self.run_cmd)
        s = json.loads(self.read(os.path.join(empty, 'c', 'settings.json')))
        self.assertEqual(sorted(AI.installed_events(s)), sorted(AI.CLAUDE_EVENTS))
        st = Store(os.path.join(self.tmp.name, 'hub.db'))
        try:
            CL.record_beat(st, {'session': 's', 'agent': 'codex', 'event': 'Stop', 'state': 'idle'})
            rows = dict(AI.check(os.path.join(empty, 'c'), os.path.join(empty, 'x'), st, run=self.run_cmd))
        finally:
            st.close()
        self.assertIn('SessionStart', rows['Claude hooks'])
        self.assertEqual(rows['Codex MCP'], 'configured')
        self.assertIn('Stop×1', rows['Codex last report'])
        self.assertIn('no hook received', rows['Claude last report'])


if __name__ == '__main__':
    unittest.main()


class EnvSessionOrder(unittest.TestCase):
    def test_own_session_beats_inherited_desktop_host(self):
        from agent_hub import collab
        from agent_hub.mcp_server import caller, caller_label
        child = {'CLAUDE_CODE_HOST_SESSION_ID': 'local_parent', 'CLAUDE_CODE_SESSION_ID': 'child-uuid'}
        self.assertEqual(collab.env_session(child), 'child-uuid')
        self.assertEqual(caller_label(caller(child, cwd='/x')), 'claude:child-uuid')
        self.assertEqual(collab.env_session({'CLAUDE_CODE_HOST_SESSION_ID': 'local_only'}), 'local_only')
        self.assertEqual(collab.env_session({'CODEX_THREAD_ID': 't1'}), 't1')


class ProgressTest(unittest.TestCase):
    def test_parse(self):
        from agent_hub import collab as CL
        self.assertEqual(CL.parse_progress('60'), '60')
        self.assertEqual(CL.parse_progress(' 60% '), '60')
        self.assertEqual(CL.parse_progress('3/5'), '3/5')
        self.assertIsNone(CL.parse_progress(''))
        for bad in ('101', '6/5', '3/0', 'abc'):
            with self.assertRaises(ValueError):
                CL.parse_progress(bad)
