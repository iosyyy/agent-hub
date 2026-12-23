"""One process, two listeners: app (board + API) and content (progress pages + docs), plus the idle watch."""
from __future__ import annotations

import socketserver
import sys
import threading
from http.server import ThreadingHTTPServer

from .. import config, events
from . import app, content


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 128          # browsers fetch many Next.js chunks at once; the default 5 resets connections

    def server_bind(self):
        # HTTPServer.server_bind looks up the host's DNS name between bind and listen. Where reverse DNS is slow
        # (macOS CI runners) the port is taken but nothing answers. The name is never used here.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def make_servers(cfg=None):
    cfg = cfg or config.get()
    a = Server(('127.0.0.1', cfg.app_port), app.handler(cfg.app_port))
    c = Server(('127.0.0.1', cfg.content_port), content.handler(cfg.content_port))
    return a, c


def serve(idle_watch=True):
    a, c = make_servers()
    if idle_watch:
        events.start_idle_watch()
    try:
        from .. import dispatch
        dispatch.ensure_scheduler()       # reaps finished runs, starts queued ones, recovers after a restart
    except ImportError:
        pass
    threading.Thread(target=c.serve_forever, daemon=True, name='content').start()
    threading.Thread(target=_warm_board, daemon=True, name='warm-board').start()
    threading.Thread(target=_docs_loop, daemon=True, name='docs-loop').start()
    threading.Thread(target=_autofile_loop, daemon=True, name='autofile').start()
    threading.Thread(target=_runs_loop, daemon=True, name='runs').start()
    a.serve_forever()


AUTOFILE_EVERY_S = 60
RUNS_EVERY_S = 20


def _runs_loop():
    """What follows a hub run without a click: its PR shows on the task (agent_hub.run_prs), the next tasks of a plan start
    (agent_hub.plans), and with auto rework on the problems of a PR go back to the agent (agent_hub.rework)."""
    import time
    while True:
        time.sleep(RUNS_EVERY_S)
        from .. import plans, rework, run_prs
        from ..store import close_thread
        from . import writes as W
        for step in (lambda: run_prs.tick(W.get_store()), lambda: plans.tick(W.cfg(), W.get_store()),
                     lambda: rework.tick(W.get_store())):
            try:
                step()
            except Exception as e:      # one failing step does not stop the others; the next pass tries again
                print(f'agent-hub runs: {type(e).__name__}: {e}', file=sys.stderr)
        close_thread()


def _autofile_loop():
    """Tasks whose agent was asked to file them and did not: the hub files them itself (agent_hub.autofile)."""
    import time
    time.sleep(AUTOFILE_EVERY_S)
    while True:
        try:
            from . import writes as W
            W.autofile_tick()
        except Exception:
            pass
        finally:
            from ..store import close_thread
            close_thread()
        time.sleep(AUTOFILE_EVERY_S)


def _docs_loop():
    """The docs space (agent_hub.doc_scan): a full pass at start (cold: every transcript once, ~20 s on a busy
    machine), then an incremental pass every REFRESH_S seconds (only grown transcripts and changed files)."""
    import time

    from .. import doc_scan
    while True:
        try:
            from . import writes as W
            c = W.cfg()
            doc_scan.maybe_refresh(c, W.get_store(c))
        except Exception:
            pass
        time.sleep(doc_scan.REFRESH_S)


def _warm_board():
    """Build the board once in the background, so the first page after a start does not wait for the cold scan
    (reading every session file takes ~1 s the first time)."""
    try:
        from . import writes as W
        W.get_board()
    except Exception:
        pass
    finally:
        from ..store import close_thread
        close_thread()
