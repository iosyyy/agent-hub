"""The headers of the request this thread is handling, for plug-in route functions that only get (match, body)."""
from __future__ import annotations

import threading

_local = threading.local()


def set_headers(h):
    _local.headers = h


def headers():
    return getattr(_local, 'headers', None) or {}


def clear():
    _local.headers = None
