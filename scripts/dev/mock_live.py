"""Development-only: live conversations for the mock server (docs/api-v3.md § K, "Live conversations").

GET /api/v2/workspaces/<wid>/conversation answers for the fixture's dispatched runs and sessions;
GET /api/v2/workspaces/<wid>/conversation/stream replays a scripted run and then keeps streaming it live (one event
every STEP_S seconds, a tool call, its result, text, the next tool …), like a run whose stream.jsonl grows.
NOT part of the product.
"""
from __future__ import annotations

import json
import time
import urllib.parse


STEP_S = 1.2
# fictional images and a markdown answer for the chat views (two small checkered PNGs)
USER_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAPAAAACWCAIAAABvmpKCAAACHklEQVR42u3bwQ0AEBREQYXoQBWqUJ1aqcBF4mIncZ9k/7sqY67rV1u/flzuC7cYmitoQ3MF7cBcQXO5guYK2tBcQRuaK2gH5gqayxU0V9CG5gra0FxBc7mC5nIFzRW0obmCNjRX0FyuoLncY9DG4v7kCporaENzBe3AXEFzuYLmCtrQXEEbmitoB+YKmssVNFfQhuYK2tBcQTswV9BcrqC5gjY0V9CG5gqayxU0l3sO2lhcv74NzRW0A3MFzeUKmitoQ3MFbWiuoB2YK2guV9BcQRuaK2hDcwXN5QqayxU0V9CG5gra0FxBc7mC5nIFzc0I2lhcv74NzRW0A3MFzeUKmitoQ3MFbWiuoB2YK2guV9BcQRuaK2hDcwXN5QqayxU0V9CG5gra0FxBc7mC5nIFzc0I2lhcv74NzRW0A3MFzeUKmitoQ3MFbWiuoB2YK2guV9BcQRuaK2hDcwXN5QqayxU0V9CG5gra0FxBc7mC5nIFzc0I2lhcv74NzRW0A3MFzeUKmitoQ3MFbWiuoB2YK2guV9BcQRuaK2hDcwXN5QqayxU0V9CG5gra0FxBc7mC5nIFzc0I2lhcv74NzRW0A3MFzeUKmitoQ3MFbWiuoB2YK2guV9BcQRuaK2hDcwXN5QqayxU0V9CG5gra0FxBc7mC5nIFzc0I2lhcv74NzRW0A3MFzeUKmitoQ3MFbWiuoB2YK2guV9DcQHcDRDByo1JO4XUAAAAASUVORK5CYII='
TOOL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAQQAAACgCAIAAABlkIURAAACOUlEQVR42u3cMQ3AMBAEQXMIEIdHAIaVMbkwA1dbjPT9SCdt++Nb//U977w+LrfmDmNxuWLgcsXA5YqByxUDlysGLlcMXK4YuFwxcLli4HLFwOWKgcsVA5crBi5XDFyuGLhcMXC5YuByxcDlJmIwNJd7Tgxcrhi4XDFwuWLgcsXA5YqByxUDlysGLlcMXK4YuFwxcLli4HLFwOWKgcsVA5crBi5XDFyuGLhcMXC5jRgMzeX6jsHlioHLFQOXKwYuVwxcrhi4XDFwuWLgcsXA5YqByxUDlysGLlcMXK4YuFwxcLli4HLFwOWKgcsVA5dbisHQXK7vGFyuGLhcMXC5YuByxcDlioHLFQOXKwYuVwxcrhi4XDFwuWLgcsXA5YqByxUDlysGLlcMXK4YuFwxcLmlGAzN5fqOweWKgcsVA5crBi5XDFyuGLhcMXC5YuByxcDlioHLFQOXKwYuVwxcrhi4XDFwuWLgcsXA5YqByxUDl1uKwdBcru8YXK4YuFwxcLli4HLFwOWKgcsVA5crBi5XDFyuGLhcMXC5YuByxcDlioHLFQOXKwYuVwxcrhi4XDFwuaUYDM3l+o7B5YqByxUDlysGLlcMXK4YuFwxcLli4HLFwOWKgcsVA5crBi5XDFyuGLhcMXC5YuByxcDlioHLFQOXW4rB0Fyu7xhcrhi4XDFwuWLgcsXA5YqByxUDlysGLlcMXK4YuFwxcLli4HLFwOWKgcsVA5crBi5XDFyuGLhcMXC5IXcDbbJUpMMDU1MAAAAASUVORK5CYII='
MARKDOWN_REPLY = (
    '### Root cause\n\nThe card title is clamped to **one line** at narrow widths; the design wants *two*.\n\n'
    '- `IssueCard.tsx`: two-line clamp\n- `ListView.tsx`: same rule\n\n'
    '```css\n.card .t { -webkit-line-clamp: 2; }\n```\n\n| width | lines |\n|---|---|\n| 390 | 2 |\n\n'
    '> Screenshots are on the progress page.'
)
LIVE_SOURCES = ('hub-run', 'desktop', 'claude-cli', 'codex')

HISTORY = [
    ('note', {'text': 'Dispatch · Claude Opus 5.5 · budget no cap · permissions auto'}),
    ('delta', {'text': 'Read AGENTS.md and the board card code first to pin down the scope.', 'new': True}),
    ('tool', {'id': 't1', 'name': 'Read', 'input_summary': 'AGENTS.md'}),
    ('tool_result', {'tool_use_id': 't1', 'is_error': False, 'summary': '# Repository Guidelines … (84 lines)'}),
    ('tool', {'id': 't2', 'name': 'Grep', 'input_summary': 'IssueCard'}),
    ('tool_result', {'tool_use_id': 't2', 'is_error': False,
                     'summary': 'src/views/IssueCard.tsx:53 · src/views/ListView.tsx:66 · src/views/ProjectView.tsx:246'}),
    ('delta', {'text': 'The card title renders in three places. First add an "Untitled" placeholder for empty titles, then the tests.', 'new': True}),
    ('tool', {'id': 't3', 'name': 'Edit', 'input_summary': 'packages/web/src/views/IssueCard.tsx'}),
    ('tool_result', {'tool_use_id': 't3', 'is_error': False, 'summary': '2 changes'}),
    ('user', {'text': 'change the list page too while you are at it'}),
    ('user', {'text': 'This is how it looks at 390px:', 'images': [USER_PNG]}),
    ('tool', {'id': 't4', 'name': 'Read', 'input_summary': 'shots/card-390.png'}),
    ('tool_result', {'tool_use_id': 't4', 'is_error': False, 'summary': 'shots/card-390.png', 'images': [TOOL_PNG]}),
    ('delta', {'text': MARKDOWN_REPLY, 'new': True}),
]
LIVE = [
    ('tool', {'id': 'L{n}a', 'name': 'Bash', 'input_summary': 'pnpm --filter web vitest run src/views'}),
    ('tool_result', {'tool_use_id': 'L{n}a', 'is_error': False, 'summary': 'Test Files  12 passed · Tests  86 passed'}),
    ('delta', {'text': 'Tests pass. Moving on to the list page (step {n}).', 'new': True}),
    ('tool', {'id': 'L{n}b', 'name': 'Edit', 'input_summary': 'packages/web/src/views/ListView.tsx'}),
    ('tool_result', {'tool_use_id': 'L{n}b', 'is_error': False, 'summary': '1 change'}),
]


def _fill(d, n):
    return json.loads(json.dumps(d, ensure_ascii=False).replace('{n}', str(n)))


def event_at(k):
    """The k-th event of the endless scripted run (0-based)."""
    if k < len(HISTORY):
        return HISTORY[k]
    j = k - len(HISTORY)
    name, d = LIVE[j % len(LIVE)]
    return name, _fill(d, j // len(LIVE) + 1)


def find(b, wid):
    for i in b['issues']:
        for w in i['workspaces']:
            if w.get('id') == wid:
                return w, i
    return None, None


def conversation(b, wid):
    """GET …/conversation for a fixture workspace (None: not a followed one)."""
    w, i = find(b, wid)
    if not w or w.get('source') not in LIVE_SOURCES:
        return None
    run = w.get('run')
    out = {'wid': wid, 'source': w['source'], 'kind': 'run' if run else ('codex' if w['source'] == 'codex' else 'claude'),
           'available': True, 'send': 'run' if w['source'] == 'hub-run' else (
               'resume' if w['source'] in ('claude-cli', 'codex') and not w.get('live') else 'fork'),
           'live': bool(w.get('live')), 'state': 'running' if w.get('live') else 'idle',
           'title': (i or {}).get('title') or w.get('title') or '', 'issue_id': (i or {}).get('id') or '',
           'session_id': (run or {}).get('session_id') or w.get('native_id') or '',
           'executor': 'codex' if w['source'] == 'codex' else 'claude', 'model': w.get('model') or '', 'run': None}
    if run:
        out['state'] = 'running' if run.get('state') in ('queued', 'starting', 'running') else 'idle'
        out['run'] = {'id': run['id'], 'state': run.get('state'), 'started_at': run.get('started_at') or time.time() - 95,
                      'cost_usd': run.get('cost_usd') or 0, 'budget_usd': run.get('budget_usd'),
                      'needs': run.get('needs') or '', 'turn': run.get('turn') or 1,
                      'pending': len(run.get('_pending') or []), 'permission_mode': run.get('permission_mode'),
                      'error': run.get('error') or ''}
    return out


def serve(handler, mock, path, query):
    """GET /api/v2/workspaces/<wid>/conversation/stream (SSE). False when the path is not one."""
    parts = [urllib.parse.unquote(p) for p in path.split('/') if p]
    if len(parts) != 6 or parts[:3] != ['api', 'v2', 'workspaces'] or parts[4:] != ['conversation', 'stream']:
        return False
    conv = conversation(mock.b, parts[3])
    if not conv:
        handler.send(404, {'ok': False, 'error': 'This workspace has no conversation to follow'})
        return True
    raw = handler.headers.get('Last-Event-ID') or (urllib.parse.parse_qs(query).get('last_id') or [None])[0]
    try:
        k = int(raw) + 1 if raw not in (None, '') else 0
    except ValueError:
        k = 0
    handler.send_response(200)
    handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
    handler.send_header('Cache-Control', 'no-store')
    handler.end_headers()
    handler.close_connection = True
    live = conv['state'] == 'running'
    start = time.time() - 65

    def frame(name, d, eid=None):
        head = f'id: {eid}\n' if eid is not None else ''
        return f'{head}event: {name}\ndata: {json.dumps(d, ensure_ascii=False)}\n\n'.encode()

    try:
        handler.wfile.write(b'retry: 1000\n\n')
        handler.wfile.write(frame('state', {'state': conv['state'], 'live': conv['live'], 'run': conv['run'],
                                            'available': True, 'turn_at': start}))
        while k < len(HISTORY):
            name, d = event_at(k)
            handler.wfile.write(frame(name, d, k))
            k += 1
        handler.wfile.flush()
        while live:
            time.sleep(STEP_S)
            name, d = event_at(k)
            handler.wfile.write(frame(name, d, k))
            handler.wfile.flush()
            k += 1
        while True:
            time.sleep(15)
            handler.wfile.write(b': keep-alive\n\n')
            handler.wfile.flush()
    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
        pass
    return True
