"""GET /api/v2/board/stream: tells an open board that it changed (SSE), so the page fetches it then instead of asking every
few seconds. The event carries only the board's tag; the page gets the board itself from /api/v2/board."""
from __future__ import annotations

import hashlib
import json
import threading
import time

from .. import events
from . import writes as W

LOOK_S = 0.5           # a write shows this fast; files on disk as fast as the board is rebuilt (writes.BOARD_TTL)
KEEPALIVE_S = 15.0
MAX_S = 3600.0         # then the browser opens a new stream

_lock = threading.Lock()
_tag = {'of': None, 'tag': ''}


def tag_of(board):
    """The board's content as a short tag, worked out once per build whatever the number of open pages."""
    with _lock:
        if _tag['of'] is not board:
            basis = json.dumps({k: v for k, v in board.items() if k != 'now'}, ensure_ascii=False).encode()
            _tag.update(of=board, tag=hashlib.sha1(basis).hexdigest()[:20])
        return _tag['tag']


def stream(h, _m, _q):
    try:
        h.close_connection = True
        h.send_response(200)
        h.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        h.send_header('Cache-Control', 'no-cache')
        h.send_header('X-Accel-Buffering', 'no')
        h.end_headers()
        if getattr(h, '_head', False):
            return
        h.wfile.write(b'retry: 3000\n\n')
        sent, quiet, start = None, time.time(), time.time()
        while time.time() - start < MAX_S:
            events.touch()                                   # an open board is a viewer: the hub must not idle-exit
            tag = tag_of(W.get_board())
            now = time.time()
            if tag != sent:
                h.wfile.write(f'event: board\ndata: {json.dumps({"tag": tag})}\n\n'.encode())
                h.wfile.flush()
                sent, quiet = tag, now
            elif now - quiet >= KEEPALIVE_S:
                h.wfile.write(b': keep-alive\n\n')
                h.wfile.flush()
                quiet = now
            time.sleep(LOOK_S)
    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, ValueError, OSError):
        pass                                                 # the browser went away


STREAM = [
    (r'^/api/v2/board/stream$', stream),
]
