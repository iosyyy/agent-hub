"""Activity and idle exit.

The hub (and its live proxy) exit after idle_exit_minutes with no running session and no viewer; the
UserPromptSubmit hook runs `hub ensure` so the next turn brings it back. A viewer is any request to the board
API or to a progress page (both poll while open).
"""
from __future__ import annotations

import os
import threading
import time

from . import config

_last_seen = {'t': time.time()}


def touch():
    _last_seen['t'] = time.time()


def idle_for():
    return time.time() - _last_seen['t']


def _busy():
    from . import legacy
    try:
        if work_in_flight():          # hub runs, and dashboard chat turns a quit would cut off
            return True
        return any(s['state'] == 'running' for s in legacy.session_list())
    except Exception:
        return True


def _runs_active():
    """Hub runs that are queued, starting or running keep the hub (and its scheduler) alive."""
    try:
        from . import dispatch
    except ImportError:
        return False
    try:
        return any(r.get('state') in ('queued', 'starting', 'running') for r in dispatch.list_runs())
    except Exception:
        return False


def idle_watch(interval=30, on_exit=None):
    while True:
        time.sleep(interval)
        if _busy():
            touch()
        if idle_for() > config.get().idle_exit_s:
            from . import live
            live.stop_proxy()
            if on_exit:
                on_exit()
            os._exit(0)


def start_idle_watch(interval=30):
    t = threading.Thread(target=idle_watch, args=(interval,), daemon=True, name='idle-watch')
    t.start()
    return t


def work_in_flight() -> bool:
    """Hub runs or dashboard chat turns that a restart of this process would cut off."""
    if _runs_active():
        return True
    try:
        from . import chat
        return chat.any_running()
    except Exception:
        return False
