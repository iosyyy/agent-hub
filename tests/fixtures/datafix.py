"""Test environment for track B: a temp copy of tests/fixtures/data with paths filled in and mtimes pinned to NOW.

The fixtures copy only the field structure of the real sources; every value is made up.
"""
import json
import os
import shutil
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'data')
REPO = os.path.dirname(os.path.dirname(HERE))
NOW = 1797600000.0

A = 'local_aaaaaaaa-0000-4000-8000-000000000001'
B = 'local_bbbbbbbb-0000-4000-8000-000000000002'
C = 'local_cccccccc-0000-4000-8000-000000000003'
D = 'local_dddddddd-0000-4000-8000-000000000004'
F = 'local_ffffffff-0000-4000-8000-000000000006'
TA = '11111111-1111-4111-8111-111111111111'
TCLI = '99999999-9999-4999-8999-999999999999'
CODEX_PARENT = '01a20000-0000-7000-8000-00000000aaaa'
CODEX_EXEC = '01a20000-0000-7000-8000-00000000dddd'

AGO = {   # relative path suffix -> seconds before NOW (default 60)
    'projects/-repo/22222222-2222-4222-8222-222222222222.jsonl': 3 * 3600,
    'projects/-repo/33333333-3333-4333-8333-333333333333.jsonl': 3 * 3600,
    'projects/-repo/99999999-9999-4999-8999-999999999999.jsonl': 1800,
    'projects/-repo/55555555-5555-4555-8555-555555555555.jsonl': 10 * 86400,
    'codex/2026/12/18/rollout-2026-12-18T10-01-00-01a20000-0000-7000-8000-00000000bbbb.jsonl': 120,
    'codex/2026/12/18/rollout-2026-12-18T10-02-00-01a20000-0000-7000-8000-00000000cccc.jsonl': 120,
    'codex/2026/12/18/rollout-2026-12-18T10-03-00-01a20000-0000-7000-8000-00000000dddd.jsonl': 600,
    'codex/2026/12/08/rollout-2026-12-08T10-00-00-01a10000-0000-7000-8000-00000000ffff.jsonl': 10 * 86400,
    'repos/acme-h5/.claude/worktrees/welcome/.live-progress/progress.jsonl': 300,
    'pages/orphan/progress.jsonl': 600,
}

REPOS = {
    'acme-h5': {'short': 'h5', 'github': 'ExampleOrg/acme-h5', 'side': 'frontend'},
    'acme-backend': {'short': 'backend', 'github': 'ExampleOrg/acme-backend', 'side': 'backend'},
    'agent-hub': {'short': 'agent-hub', 'github': None, 'side': 'tools'},
}
# The shipped defaults whitelist no ticket prefixes and configure no spaces; the fixtures use these sample ones.
TICKET_PREFIXES = ['ACME', 'SHOP', 'OPS', 'DATA', 'HUB', 'LT']


def local_iso(ts):
    return time.strftime('%Y-%m-%dT%H:%M:%S%z', time.localtime(ts))


def make_env(tmp, agents=None):
    root = os.path.join(tmp, 'root')
    shutil.copytree(SRC, root)
    subs = {'{ROOT}': root, '{ADDED}': local_iso(NOW - 3600), '{TOUCHED}': local_iso(NOW - 120)}
    for dp, _, fs in os.walk(root):
        for f in fs:
            p = os.path.join(dp, f)
            if f.endswith(('.json', '.jsonl')):
                with open(p, encoding='utf-8') as fh:
                    s = fh.read()
                for k, v in subs.items():
                    s = s.replace(k, v)
                with open(p, 'w', encoding='utf-8') as fh:
                    fh.write(s)
            rel = os.path.relpath(p, root)
            t = NOW - AGO.get(rel, 60)
            os.utime(p, (t, t))
    with open(os.path.join(REPO, 'config', 'defaults.json'), encoding='utf-8') as fh:
        cfg = json.load(fh)
    cfg.update({
        '_now': NOW, 'data_dir': os.path.join(root, 'hubdata'), 'repos': REPOS, 'ticket_prefixes': TICKET_PREFIXES,
        'paths': {'desktop_sessions': os.path.join(root, 'desktop'), 'claude_projects': os.path.join(root, 'projects'),
                  'codex_sessions': os.path.join(root, 'codex'),
                  'antigravity': os.path.join(root, 'antigravity')},
        'docs': {'roots': ['@progress', '@repos']},          # never the real ~/.claude/reports in a test
        '_claude_agents': agents if agents is not None else [
            {'sessionId': TA, 'cwd': root, 'kind': 'interactive', 'name': 'desktop one', 'pid': 11, 'status': 'busy',
             'startedAt': int((NOW - 3000) * 1000)},
            {'sessionId': '77777777-7777-4777-8777-777777777777', 'cwd': os.path.join(root, 'repos/agent-hub'),
             'kind': 'background', 'name': 'bg agent', 'pid': 4242, 'status': 'busy', 'startedAt': int((NOW - 500) * 1000)},
        ],
    })
    return cfg, root
