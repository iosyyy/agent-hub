"""A fictional ~/.gemini/antigravity tree for the Antigravity tests: conversation_summaries.db in the app's own schema
(copied from the column list Antigravity writes), annotations, brain transcripts and an agent worktree."""
import json
import os
import sqlite3

SCHEMA = (
    'CREATE TABLE `conversation_summaries` (`conversation_id` text,`title` text NOT NULL DEFAULT "",'
    '`preview` text NOT NULL DEFAULT "",`step_count` integer NOT NULL DEFAULT 0,`last_modified_time` datetime NOT NULL,'
    '`workspace_uris` text NOT NULL,`status` text NOT NULL DEFAULT "",`source` text NOT NULL DEFAULT "",'
    '`project_id` text NOT NULL DEFAULT "",`agent_name` text NOT NULL DEFAULT "",'
    '`parent_conversation_id` text NOT NULL DEFAULT "",`nesting_depth` integer NOT NULL DEFAULT 0,'
    '`battle_id` text NOT NULL DEFAULT "",`winning_conversation_id` text NOT NULL DEFAULT "",'
    '`not_fully_idle` numeric NOT NULL DEFAULT false,`killed` numeric NOT NULL DEFAULT false,'
    '`last_user_input_time` datetime NOT NULL,`last_user_input_step_index` integer NOT NULL DEFAULT -1,'
    '`app_data_dir` text NOT NULL DEFAULT "",`raw_summary` blob,`group_id` text NOT NULL DEFAULT "",'
    'PRIMARY KEY (`conversation_id`))',
    'CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL) WITHOUT ROWID',
)

RUN = 'aaaaaaaa-1111-4111-8111-000000000001'      # running, in an agent worktree of "shop-web"
IDLE = 'bbbbbbbb-2222-4222-8222-000000000002'     # idle, plain project folder, renamed in the app
CHILD = 'cccccccc-3333-4333-8333-000000000003'    # a sub-agent of RUN
KILLED = 'dddddddd-4444-4444-8444-000000000004'   # killed
OLD = 'eeeeeeee-5555-4555-8555-000000000005'      # outside the window
STALE = 'ffffffff-6666-4666-8666-000000000006'    # RUNNING but nothing changed for an hour
LEAD = '12121212-7777-4777-8777-000000000007'     # a conversation in a folder holding repos (no git), with helpers
HELPER_A = '34343434-8888-4888-8888-000000000008'  # its sub-agent "verifier" (no title, no transcript)
HELPER_B = '56565656-9999-4999-8999-000000000009'  # its sub-agent "monitor" (no title)


def iso(t):
    import datetime as dt
    return dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime('%Y-%m-%d %H:%M:%S.%f+00:00')


def make(root, now, projects):
    """root: the antigravity dir to create; projects: a dir holding the fictional checkouts. Returns paths."""
    os.makedirs(os.path.join(root, 'annotations'), exist_ok=True)
    wt = os.path.join(root, 'worktrees', 'shop-web', 'task_one')
    os.makedirs(wt, exist_ok=True)
    main = os.path.join(projects, 'shop-web')
    gitdir = os.path.join(main, '.git', 'worktrees', 'task_one')
    os.makedirs(gitdir, exist_ok=True)
    with open(os.path.join(wt, '.git'), 'w') as f:
        f.write(f'gitdir: {gitdir}\n')
    with open(os.path.join(gitdir, 'HEAD'), 'w') as f:
        f.write('ref: refs/heads/feat/cart-totals\n')
    plain = os.path.join(projects, 'notes-app')
    os.makedirs(plain, exist_ok=True)
    folder = os.path.join(projects, 'acme')              # holds the repos acme/shop and acme/admin
    for sub in ('shop', 'admin'):
        os.makedirs(os.path.join(folder, sub, '.git'), exist_ok=True)
        with open(os.path.join(folder, sub, '.git', 'HEAD'), 'w') as f:
            f.write('ref: refs/heads/main\n')
    db = os.path.join(root, 'conversation_summaries.db')
    con = sqlite3.connect(db)
    for s in SCHEMA:
        con.execute(s)
    rows = [
        (RUN, 'Cart totals', now - 30, [wt, os.path.join(projects, 'shop-api')], 'CASCADE_RUN_STATUS_RUNNING', 1, 0, ''),
        (IDLE, 'Untitled', now - 600, [plain], 'CASCADE_RUN_STATUS_IDLE', 0, 0, ''),
        (CHILD, 'Look up tax rules', now - 40, [wt], 'CASCADE_RUN_STATUS_IDLE', 0, 0, RUN),
        (KILLED, 'Abandoned spike', now - 900, [plain], 'CASCADE_RUN_STATUS_IDLE', 0, 1, ''),
        (OLD, 'Ancient', now - 30 * 86400, [plain], 'CASCADE_RUN_STATUS_IDLE', 0, 0, ''),
        (STALE, 'Forgotten run', now - 3600, [], 'CASCADE_RUN_STATUS_RUNNING', 0, 0, ''),
        (LEAD, 'Tune the shop assistant', now - 120, [folder], 'CASCADE_RUN_STATUS_IDLE', 0, 0, ''),
        (HELPER_A, '', now - 100, [folder], 'CASCADE_RUN_STATUS_IDLE', 0, 0, LEAD),
        (HELPER_B, '', now - 90, [folder], 'CASCADE_RUN_STATUS_RUNNING', 0, 0, LEAD),
    ]
    agents = {HELPER_A: 'verifier', HELPER_B: 'monitor'}
    for cid, title, t, ws, status, nfi, killed, parent in rows:
        con.execute('INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time,'
                    ' workspace_uris, status, not_fully_idle, killed, last_user_input_time, parent_conversation_id,'
                    ' raw_summary, agent_name, nesting_depth) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    (cid, title, 'PRIVATE-PREVIEW-TEXT', 3, iso(t), json.dumps(['file://' + p.replace(' ', '%20')
                                                                                for p in ws]),
                     status, nfi, killed, iso(t), parent, b'PRIVATE-RAW-SUMMARY', agents.get(cid, ''),
                     1 if parent else 0))
    con.commit()
    con.close()
    with open(os.path.join(root, 'annotations', IDLE + '.pbtxt'), 'w') as f:
        f.write('title:"Notes \\"search\\" fix" last_user_view_time:{seconds:1 nanos:2}')
    tr = write_transcript(root, RUN, [
        {'step_index': 0, 'source': 'USER_EXPLICIT', 'type': 'USER_INPUT', 'status': 'DONE',
         'created_at': '2026-12-18T01:00:00Z', 'content': 'Fix the cart totals'},
        {'step_index': 1, 'source': 'MODEL', 'type': 'PLANNER_RESPONSE', 'status': 'DONE',
         'created_at': '2026-12-18T01:00:05Z', 'model': 'gemini-test-pro', 'input_tokens': 1200,
         'cache_read_tokens': 300, 'output_tokens': 50, 'thinking': 'PRIVATE-THINKING',
         'content': 'Looking at the cart.',
         'tool_calls': [{'name': 'run_command', 'args': {'CommandLine': 'npm test'}, 'id': 'call-1'}]},
        {'step_index': 2, 'source': 'MODEL', 'type': 'GENERIC', 'status': 'DONE',
         'created_at': '2026-12-18T01:00:09Z', 'content': '3 tests passed'},
        {'step_index': 3, 'source': 'MODEL', 'type': 'GENERIC', 'status': 'ERROR',
         'created_at': '2026-12-18T01:00:10Z', 'content': '', 'error': 'command timed out'},
        {'step_index': 4, 'source': 'SYSTEM', 'type': 'SYSTEM_MESSAGE', 'status': 'DONE',
         'created_at': '2026-12-18T01:00:11Z', 'content': 'PRIVATE-SYSTEM-PROMPT'},
        {'step_index': 5, 'source': 'MODEL', 'type': 'PLANNER_RESPONSE', 'status': 'DONE',
         'created_at': '2026-12-18T01:00:12Z', 'model': 'gemini-test-pro', 'input_tokens': 1500,
         'cache_read_tokens': 500, 'content': 'The totals are fixed.'},
    ])
    os.utime(tr, (now - 20, now - 20))
    hb = write_transcript(root, HELPER_B, [
        {'step_index': 0, 'source': 'MODEL', 'type': 'PLANNER_RESPONSE', 'status': 'DONE', 'model': 'gemini-test-flash',
         'input_tokens': 700, 'cache_read_tokens': 0},
        {'step_index': 1, 'source': 'MODEL', 'type': 'GENERIC', 'status': 'DONE', 'content': 'x' * 300000},
    ])
    os.utime(hb, (now - 90, now - 90))
    return {'db': db, 'worktree': wt, 'main': main, 'plain': plain, 'transcript': tr, 'folder': folder}


def write_transcript(root, cid, lines, full=True):
    d = os.path.join(root, 'brain', cid, '.system_generated', 'logs')
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, 'transcript_full.jsonl' if full else 'transcript.jsonl')
    with open(p, 'w', encoding='utf-8') as f:
        for j in lines:
            f.write(json.dumps(j) + '\n')
    return p
