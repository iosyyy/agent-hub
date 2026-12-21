"""Route plug-ins: every module agent_hub/server/routes_*.py may expose

    READ   = [(regex, fn(match, query) -> dict)]                    GET, JSON reply as returned
    WRITE  = [(method, regex, fn(match, body) -> dict)]              POST / PATCH / DELETE, reply {'ok': True, **dict}
    STREAM = [(regex, fn(handler, match, query) -> None)]            GET that writes its own response (SSE)

so each feature track owns its own routes file and app.py never needs editing. Errors: raise
agent_hub.server.writes.WriteError(status, '<message>'). Regexes are matched against the unquoted path.
"""
from __future__ import annotations

import importlib
import os
import pkgutil
import re
import threading

_lock = threading.Lock()
_loaded = None


def _load():
    global _loaded
    with _lock:
        if _loaded is not None:
            return _loaded
        read, write, stream = [], [], []
        here = os.path.dirname(__file__)
        for m in sorted(pkgutil.iter_modules([here]), key=lambda m: m.name):
            if not m.name.startswith('routes_'):
                continue
            mod = importlib.import_module(f'{__package__}.{m.name}')
            read += [(re.compile(rx), fn) for rx, fn in getattr(mod, 'READ', [])]
            write += [(meth.upper(), re.compile(rx), fn) for meth, rx, fn in getattr(mod, 'WRITE', [])]
            stream += [(re.compile(rx), fn) for rx, fn in getattr(mod, 'STREAM', [])]
        _loaded = (read, write, stream)
        return _loaded


def read_routes():
    return _load()[0]


def write_routes():
    return _load()[1]


def stream_routes():
    return _load()[2]


def reset():          # tests
    global _loaded
    with _lock:
        _loaded = None
