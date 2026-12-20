"""Content server (default 127.0.0.1:18801): read-only pages written by agents, isolated from the API origin.

  /p/<id>/…   progress pages from registered progress dirs (+ /p/<id>/__live, the page's own live state)
  /d/<id>/…   docs from <data>/docs/<id>/ with a sandbox CSP (agent-written pages: scripts run, no same-origin)
No API here; the board embeds these pages in iframes.
"""
from __future__ import annotations

from .base import Base


class Content(Base):
    def route(self, path):
        if path.startswith('/p/'):
            return self.progress(path)
        if path.startswith('/d/'):
            return self.doc_page(path)
        return self.fail(404)


def handler(port):
    return type('ContentHandler', (Content,), {'port': port})
