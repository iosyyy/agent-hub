"""Antigravity and Gemini CLI report to the hub: their hook payloads, replies in their own formats, and the installer
on temporary copies shaped like the real config files (a plugin dir with a migrated settings plugin)."""
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agent_hub import agents_install as AI  # noqa: E402
from agent_hub import collab as CL  # noqa: E402
from agent_hub import hooks as HK  # noqa: E402
from agent_hub.store import Store  # noqa: E402

CID = 'aaaaaaaa-1111-4111-8111-000000000001'


def ag(event, **kw):
    base = {'hookEventName': event, 'conversationId': CID, 'cwd': '', 'workspacePaths': ['/work/shop-web'],
            'transcriptPath': '/nowhere/transcript.jsonl'}
    base.update(kw)
    return base


def gem(event, **kw):
    base = {'session_id': 'g-1', 'transcript_path': '/x/g.json', 'cwd': '/work/notes', 'hook_event_name': event,
            'timestamp': '2026-12-18T01:00:00Z'}
    base.update(kw)
    return base


def run_with_reply(agent, event, payload, reply):
    with tempfile.TemporaryDirectory() as d, mock.patch.object(HK, 'post', return_value=reply) as post:
        out = HK.run(agent, event, json.dumps(payload).encode(), port=1, data_dir=d)
    return out, post.call_args[0][0] if post.call_args else None


class AntigravityPayloads(unittest.TestCase):
    def test_events_to_beats(self):
        cases = [(ag('SessionStart'), 'SessionStart', 'idle'),
                 (ag('PreInvocation', invocationNum=0, lastUserInput='Fix the cart'), 'UserPromptSubmit', 'running'),
                 (ag('PreInvocation', invocationNum=3), 'PreInvocation', 'running'),
                 (ag('PostToolUse', toolCall={'name': 'run_command', 'args': {}, 'id': 'c1'}), 'PostToolUse', 'running'),
                 (ag('Stop', continuationActive=True), 'Stop', 'idle')]
        for p, hub_ev, state in cases:
            ev, q, native = HK.normalize('antigravity', p['hookEventName'], p)
            b = HK.beat_of('antigravity', ev, q, now=10)
            self.assertEqual((b['event'], b['state'], b['agent'], b['session']), (hub_ev, state, 'antigravity', CID))
            self.assertEqual(b['cwd'], '/work/shop-web')              # workspacePaths[0] when cwd is empty
            self.assertEqual(native, p['hookEventName'])
        _, q, _ = HK.normalize('antigravity', 'PreInvocation', cases[1][0])
        self.assertEqual(HK.beat_of('antigravity', 'UserPromptSubmit', q)['prompt_excerpt'], 'Fix the cart')
        _, q, _ = HK.normalize('antigravity', 'Stop', cases[4][0])
        self.assertTrue(HK.beat_of('antigravity', 'Stop', q)['stop_active'])

    def test_tool_and_termination(self):
        _, q, _ = HK.normalize('antigravity', 'PostToolUse',
                               ag('PostToolUse', toolCall={'name': 'run_command', 'args': {'CommandLine': 'ls'}}))
        b = HK.beat_of('antigravity', 'PostToolUse', q)
        self.assertEqual(b['tool'], 'run_command')
        self.assertNotIn('CommandLine', json.dumps(b))                 # the tool's arguments are never kept
        for reason, active in (('', False), ('NO_TOOL_CALL', False), ('USER_CANCELLED', True), ('ERROR', True)):
            _, q, _ = HK.normalize('antigravity', 'Stop', ag('Stop', terminationReason=reason))
            self.assertEqual(HK.beat_of('antigravity', 'Stop', q)['stop_active'], active, reason)

    def test_stop_waits_for_the_ask(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(HK, 'post', return_value={}) as post:
            HK.run('antigravity', 'Stop', json.dumps(ag('Stop')).encode(), port=1, data_dir=d)
            HK.run('antigravity', 'PostToolUse', json.dumps(ag('PostToolUse')).encode(), port=1, data_dir=d)
        self.assertEqual([c[0][2] for c in post.call_args_list], [1.4, 0.8])

    def test_first_prompt_kept_and_titles_an_unnamed_conversation(self):
        from agent_hub.model import SessionRecord
        with tempfile.TemporaryDirectory() as d:
            st = Store(os.path.join(d, 'hub.db'))
            try:
                for ts, text in ((100, 'Make the shop assistant friendlier'), (110, 'and shorter')):
                    _, q, _ = HK.normalize('antigravity', 'PreInvocation',
                                           ag('PreInvocation', invocationNum=0, lastUserInput=text))
                    CL.record_beat(st, HK.beat_of('antigravity', 'UserPromptSubmit', q, now=ts))
                row = CL.beats(st)[CID]
                self.assertEqual((row['first_excerpt'], row['prompt_excerpt']),
                                 ('Make the shop assistant friendlier', 'and shorter'))
                r = SessionRecord(source='antigravity', native_id=CID, title='Antigravity · shop', last_at=50,
                                  extra={'title_placeholder': True})
                named = SessionRecord(source='antigravity', native_id='other', title='Named', extra={})
                CL.apply_beats([r, named], st, now=200)
                self.assertEqual(r.title, 'Make the shop assistant friendlier')
                self.assertEqual(named.title, 'Named')
            finally:
                st.close()

    def test_full_transcript_preferred(self):
        with tempfile.TemporaryDirectory() as d:
            short, full = os.path.join(d, 'transcript.jsonl'), os.path.join(d, 'transcript_full.jsonl')
            for f in (short, full):
                open(f, 'w').close()
            _, q, _ = HK.normalize('antigravity', 'SessionStart', ag('SessionStart', transcriptPath=short))
            self.assertEqual(q['transcript_path'], full)

    def test_replies_in_antigravity_format(self):
        out, sent = run_with_reply('antigravity', 'PreInvocation', ag('PreInvocation', invocationNum=0),
                                   {'context': 'You are HUB-7'})
        self.assertEqual(sent['event'], 'UserPromptSubmit')
        self.assertEqual(json.loads(out), {'injectSteps': [{'systemMessage': {'systemMessage': 'You are HUB-7'}}],
                                           'terminationBehavior': ''})
        out, _ = run_with_reply('antigravity', 'Stop', ag('Stop'), {'block': 'File yourself first'})
        self.assertEqual(json.loads(out), {'decision': 'continue', 'reason': 'File yourself first'})
        out, _ = run_with_reply('antigravity', 'Stop', ag('Stop'), {})
        self.assertEqual(json.loads(out), {'decision': 'allow'})
        out, _ = run_with_reply('antigravity', 'PostToolUse', ag('PostToolUse'), {'context': 'ignored'})
        self.assertEqual(out, '{}')

    def test_always_json_even_without_a_hub(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(HK.run('antigravity', 'Stop', b'not json', port=1, data_dir=d), '{"decision": "allow"}')
            self.assertEqual(HK.run('antigravity', 'SessionStart', b'{}', port=1, data_dir=d), '{}')
            raw = json.dumps(ag('Stop')).encode()
            self.assertEqual(json.loads(HK.run('antigravity', 'Stop', raw, port=1, data_dir=d)), {'decision': 'allow'})
            self.assertTrue(os.path.getsize(os.path.join(d, HK.SPOOL)) > 0)       # the beat waits in the spool
            st = Store(os.path.join(d, 'hub.db'))
            try:
                HK.ingest_spool(st, d)
                self.assertEqual(CL.beats(st)[CID]['agent'], 'antigravity')
            finally:
                st.close()


class GeminiCliPayloads(unittest.TestCase):
    def test_events_to_beats(self):
        cases = [('SessionStart', 'SessionStart', 'idle'), ('BeforeAgent', 'UserPromptSubmit', 'running'),
                 ('AfterTool', 'PostToolUse', 'running'), ('AfterAgent', 'Stop', 'idle'), ('SessionEnd', 'SessionEnd', 'done')]
        for native, hub_ev, state in cases:
            ev, q, _ = HK.normalize('gemini', native, gem(native, prompt='hi'))
            b = HK.beat_of('gemini', ev, q)
            self.assertEqual((b['event'], b['state'], b['agent']), (hub_ev, state, 'gemini'))
        ev, q, _ = HK.normalize('gemini', 'Notification', gem('Notification', notification_type='ToolPermission',
                                                               message='Allow run_shell_command?'))
        b = HK.beat_of('gemini', ev, q)
        self.assertEqual((b['state'], b['needs']), ('waiting', 'Allow run_shell_command?'))

    def test_replies_in_gemini_format(self):
        out, _ = run_with_reply('gemini', 'BeforeAgent', gem('BeforeAgent', prompt='x'), {'context': 'You are HUB-2'})
        self.assertEqual(json.loads(out), {'hookSpecificOutput': {'hookEventName': 'BeforeAgent',
                                                                  'additionalContext': 'You are HUB-2'}})
        out, _ = run_with_reply('gemini', 'AfterAgent', gem('AfterAgent'), {'block': 'Set a status'})
        self.assertEqual(json.loads(out), {'decision': 'deny', 'reason': 'Set a status'})
        out, _ = run_with_reply('gemini', 'AfterTool', gem('AfterTool'), {})
        self.assertEqual(out, '{}')


MIGRATED_HOOKS = {
    'claude-notifier': {'Stop': [{'type': 'command', 'command': 'python3 ./hooks/adapter.py Stop silent notify.sh',
                                  'timeout': 6}]},
    'claude-agent-hub': {
        'SessionStart': [{'type': 'command', 'command': 'python3 ./hooks/adapter.py SessionStart silent hub hook claude '
                                                        'SessionStart', 'timeout': 6}],
        'Stop': [{'type': 'command', 'command': 'python3 ./hooks/adapter.py Stop silent hub hook claude Stop',
                  'timeout': 6}]},
}
GEMINI_SETTINGS = {'experimental': {'enableAgents': True},
                   'hooks': {'SessionStart': [{'hooks': [{'type': 'command', 'command': 'node other.js'}]}]},
                   'mcpServers': {'context7': {'command': 'npx', 'args': ['-y', 'ctx']}}}


class AntigravityInstaller(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.gd = os.path.join(self.tmp.name, 'gemini')
        self.plugins = os.path.join(self.gd, 'config', 'plugins')
        self.mig = os.path.join(self.plugins, 'migrated-settings')
        os.makedirs(self.mig)
        self.write(os.path.join(self.mig, 'hooks.json'), json.dumps(MIGRATED_HOOKS, indent=1) + '\n')
        self.write(os.path.join(self.gd, 'settings.json'), json.dumps(GEMINI_SETTINGS, indent=2) + '\n')
        self.ours = os.path.join(self.plugins, 'agent-hub')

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

    def plan(self, action, **kw):
        return AI.plan(action, claude=False, codex=False, py='/usr/bin/python3', hub='/opt/hub/bin/hub',
                       gemini_dir=self.gd, **kw)

    def test_install_writes_own_plugin_and_reports_migrated_group(self):
        pl = self.plan('install', antigravity=True)
        text = pl.diff()
        self.assertIn('hook antigravity PreInvocation', text)
        self.assertIn('--replace-migrated', text)
        AI.apply(pl, stamp='t1')
        hooks = json.loads(self.read(os.path.join(self.ours, 'hooks.json')))
        self.assertEqual(sorted(hooks['agent-hub']), sorted(AI.ANTIGRAVITY_EVENTS))
        self.assertEqual(hooks['agent-hub']['PostToolUse'][0]['matcher'], '*')
        stop = hooks['agent-hub']['Stop'][0]['command']
        self.assertTrue(stop.endswith("""hook antigravity Stop 2>/dev/null || echo '{"decision":"allow"}'"""))
        self.assertTrue(AI.ours({'command': stop}))
        self.assertEqual(json.loads(self.read(os.path.join(self.ours, 'plugin.json')))['name'], 'agent-hub')
        mcp = json.loads(self.read(os.path.join(self.ours, 'mcp_config.json')))
        self.assertEqual(mcp['mcpServers']['agent-hub']['args'], ['/opt/hub/bin/hub', 'mcp'])
        self.assertEqual(json.loads(self.read(os.path.join(self.mig, 'hooks.json'))), MIGRATED_HOOKS)   # untouched
        rows = dict(AI.check(os.path.join(self.tmp.name, 'c'), os.path.join(self.tmp.name, 'x'),
                             run=lambda *a, **k: None, gemini_dir=self.gd))
        self.assertIn('PreInvocation', rows['Antigravity hooks'])
        self.assertEqual(rows['Antigravity MCP'], 'configured')
        self.assertIn('claude-agent-hub', rows['Antigravity migrated hooks'])
        self.assertTrue(all(old == new for _, old, new in self.plan('install', antigravity=True).files))  # idempotent

    def test_replace_migrated_removes_only_that_group_with_a_backup(self):
        AI.apply(self.plan('install', antigravity=True, replace_migrated=True), stamp='t2')
        left = json.loads(self.read(os.path.join(self.mig, 'hooks.json')))
        self.assertEqual(left, {'claude-notifier': MIGRATED_HOOKS['claude-notifier']})
        self.assertEqual(json.loads(self.read(os.path.join(self.mig, 'hooks.json.agent-hub-backup-t2'))), MIGRATED_HOOKS)
        rows = dict(AI.check(os.path.join(self.tmp.name, 'c'), os.path.join(self.tmp.name, 'x'),
                             run=lambda *a, **k: None, gemini_dir=self.gd))
        self.assertNotIn('Antigravity migrated hooks', rows)

    def test_existing_mcp_is_not_duplicated(self):
        self.write(os.path.join(self.mig, 'mcp_config.json'),
                   json.dumps({'mcpServers': {'agent-hub': {'command': 'python3', 'args': ['/h', 'mcp']}}}))
        pl = self.plan('install', antigravity=True)
        self.assertNotIn(os.path.join(self.ours, 'mcp_config.json'), [f for f, _, _ in pl.files])
        self.assertIn('not adding a second one', pl.diff())
        AI.apply(pl)
        rows = dict(AI.check(os.path.join(self.tmp.name, 'c'), os.path.join(self.tmp.name, 'x'),
                             run=lambda *a, **k: None, gemini_dir=self.gd))
        self.assertIn('migrated-settings', rows['Antigravity MCP'])

    def test_uninstall_removes_the_plugin(self):
        AI.apply(self.plan('install', antigravity=True))
        AI.apply(self.plan('uninstall', antigravity=True))
        self.assertFalse(os.path.exists(self.ours))
        self.assertEqual(json.loads(self.read(os.path.join(self.mig, 'hooks.json'))), MIGRATED_HOOKS)

    def test_gemini_cli_merge_and_revert(self):
        before = self.read(os.path.join(self.gd, 'settings.json'))
        AI.apply(self.plan('install', gemini=True), stamp='t3')
        s = json.loads(self.read(os.path.join(self.gd, 'settings.json')))
        self.assertEqual(sorted(AI.installed_events(s)), sorted(AI.GEMINI_EVENTS))
        self.assertEqual(s['hooks']['SessionStart'][0], GEMINI_SETTINGS['hooks']['SessionStart'][0])
        h = s['hooks']['AfterAgent'][0]['hooks'][0]
        self.assertEqual(h['timeout'], 5000)                                # Gemini CLI counts milliseconds
        self.assertTrue(h['command'].endswith("hook gemini AfterAgent 2>/dev/null || echo '{}'"))
        self.assertEqual(s['mcpServers']['agent-hub'], {'command': '/usr/bin/python3', 'args': ['/opt/hub/bin/hub', 'mcp']})
        self.assertEqual(s['experimental'], {'enableAgents': True})
        AI.apply(self.plan('uninstall', gemini=True), stamp='t4')
        self.assertEqual(json.loads(self.read(os.path.join(self.gd, 'settings.json'))), json.loads(before))

    def test_gemini_skipped_without_settings(self):
        os.remove(os.path.join(self.gd, 'settings.json'))
        pl = self.plan('install', gemini=True)
        self.assertEqual(pl.files, [])
        self.assertIn('No Gemini CLI settings', pl.diff())


if __name__ == '__main__':
    unittest.main()
