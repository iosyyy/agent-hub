"""Tests never open the real hub database (~/.claude/live-hub/hub.db).

A dispatch scheduler thread that a test leaves running ticks every 2 s and reads the config again; once a later test
has removed AGENT_HUB_DATA it resolves the default data dir and opened the real hub.db (found 2026-12-20 when a new
schema migration ran there). Opening that file from a test process now fails loudly instead."""
import os

from agent_hub import store as _store

_REAL_DB = os.path.realpath(os.path.join(os.path.expanduser('~'), '.claude', 'live-hub', 'hub.db'))
_init = _store.Store.__init__


def _guarded_init(self, path):
    if os.path.realpath(path) == _REAL_DB:
        raise RuntimeError('a test tried to open the real hub.db: ' + _REAL_DB)
    _init(self, path)


_store.Store.__init__ = _guarded_init


# The one agent_hub.dispatch every test module imported at load time. A test that swaps in a stub must put this module
# back (restore_dispatch), never just pop it: a popped module is imported again as a second copy with its own
# scheduler state, and a later Env.close() then stopped the copy's scheduler while the thread a test started through
# the first copy kept ticking (found 2026-12-20: every test_workspace_ops test left the scheduler running).
import sys as _sys  # noqa: E402

from agent_hub import dispatch as _dispatch  # noqa: E402


def restore_dispatch():
    _sys.modules['agent_hub.dispatch'] = _dispatch
    import agent_hub
    agent_hub.dispatch = _dispatch


# Tests never write anything under the real data dir either (found 2026-12-20: the live config.json got
# ui.skin = material3 during a full test run). Any write there fails loudly and names the test.
import builtins as _builtins  # noqa: E402

_REAL_DIR = os.path.dirname(_REAL_DB) + os.sep
_open = _builtins.open
_replace = os.replace


def _real(path):
    try:
        return os.path.realpath(os.fspath(path)).startswith(_REAL_DIR)
    except TypeError:
        return False


def _guarded_open(file, mode='r', *a, **kw):
    if any(c in mode for c in 'wax+') and not isinstance(file, int) and _real(file):
        raise RuntimeError('a test tried to write in the real hub data dir: ' + os.fspath(file))
    return _open(file, mode, *a, **kw)


def _guarded_replace(src, dst, *a, **kw):
    if _real(dst):
        raise RuntimeError('a test tried to replace a file in the real hub data dir: ' + os.fspath(dst))
    return _replace(src, dst, *a, **kw)


_builtins.open = _guarded_open
os.replace = _guarded_replace

# Tests never start Codex to draw a space logo (agent_hub.logo_gen): it is a real model call.
os.environ['AGENT_HUB_NO_LOGO_GEN'] = '1'

# The older suites assert the Chinese messages, so they run with ui.lang = zh. tests/test_i18n.py covers English (the
# default) and switches this off for its own tests.
from agent_hub import i18n as _i18n  # noqa: E402

_i18n._force = 'zh'
