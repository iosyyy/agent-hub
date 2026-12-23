"""Settings: <data dir>/config.json (copied from config/defaults.json on first run) plus environment overrides.

Data dir: AGENT_HUB_DATA, else ~/.claude/live-hub (the old hub's home, so registry.json / overrides.json are shared).
Environment overrides, new names first, the old hub's names still honoured:
  AGENT_HUB_PORT          (old: LIVE_HUB_PORT)   app port, default ports.app (18800)
  AGENT_HUB_CONTENT_PORT                          content port, default ports.content (18801)
  LIVE_HUB_SESSIONS_ROOT                          Claude Desktop session records
  LIVE_HUB_IDLE_EXIT_S                            idle exit in seconds, default idle_exit_minutes * 60
"""
from __future__ import annotations

import copy
import json
import os
import shutil
from dataclasses import dataclass, field

REPO_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULTS_FILE = os.path.join(REPO_DIR, 'config', 'defaults.json')
DEFAULT_DATA_DIR = '~/.claude/live-hub'


def _read(path):
    try:
        with open(path, encoding='utf-8') as fh:
            return json.load(fh)
    except Exception:
        return None


def _merge(base, over):
    """Deep merge: keys the user's copy lacks come from the defaults, so new defaults reach old copies."""
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def _env_int(*names):
    for n in names:
        v = os.environ.get(n)
        if v not in (None, ''):
            try:
                return int(v)
            except ValueError:
                pass
    return None


@dataclass
class Config:
    data_dir: str
    raw: dict = field(default_factory=dict)
    app_port: int = 18800
    content_port: int = 18801
    live_ports: range = range(18810, 18890)
    sessions_root: str = ''
    claude_projects: str = ''
    session_window_s: int = 7 * 86400
    running_max_s: int = 45 * 60
    archive_idle_s: int = 24 * 3600
    idle_exit_s: int = 600
    pr_ttl_s: int = 90

    @property
    def registry_path(self):
        return os.path.join(self.data_dir, 'registry.json')

    @property
    def overrides_path(self):
        return os.path.join(self.data_dir, 'overrides.json')

    @property
    def proxy_pid_path(self):
        return os.path.join(self.data_dir, 'live-proxy.pid')

    @property
    def config_path(self):
        return os.path.join(self.data_dir, 'config.json')

    @property
    def app_url(self):
        return f'http://127.0.0.1:{self.app_port}/'

    @property
    def content_url(self):
        return f'http://127.0.0.1:{self.content_port}/'

    @property
    def is_default_data_dir(self):
        return os.path.realpath(self.data_dir) == os.path.realpath(os.path.expanduser(DEFAULT_DATA_DIR))


USER_FILE_DOC = ('Your overrides only: anything not written here comes from config/defaults.json of the installed '
                 'Agent Hub, so new defaults reach you. Add only the keys you want to change.')
# Fingerprints of every defaults.json Agent Hub has shipped: an unedited full copy of one of them (older versions
# copied the whole file on first run, which froze every default) is replaced by a minimal override file (a backup is
# kept). Changing config/defaults.json? Add its fingerprint here.
SHIPPED_DEFAULTS = {'0b2b659035716774', 'fcb05965c907a381', '05adb75eae140de3', 'b5e05e13c56853b8', 'd7e7d3838bc8344a', 'd47718059c3c2b7a',
                    '3f0806d1c30b374b'}


def _fingerprint(obj):
    import hashlib
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()[:16]


def _init_user_file(user_file):
    """Creates a minimal override file on first run; turns an unedited full copy of shipped defaults into one."""
    try:
        if not os.path.exists(user_file):
            os.makedirs(os.path.dirname(user_file), exist_ok=True)
            _write_json(user_file, {'_doc': USER_FILE_DOC})
            return
        cur = _read(user_file)
        if isinstance(cur, dict) and _fingerprint(cur) in SHIPPED_DEFAULTS:
            import time as _t
            shutil.copyfile(user_file, user_file + '.bak-' + _t.strftime('%Y%m%d'))
            _write_json(user_file, {'_doc': USER_FILE_DOC})
    except OSError:
        pass


def _write_json(path, obj):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def data_dir():
    return os.path.abspath(os.path.expanduser(os.environ.get('AGENT_HUB_DATA') or DEFAULT_DATA_DIR))


def load() -> Config:
    d = data_dir()
    defaults = _read(DEFAULTS_FILE) or {}
    user_file = os.path.join(d, 'config.json')
    _init_user_file(user_file)
    raw = _merge(defaults, _read(user_file) or {})
    ports = raw.get('ports') or {}
    disc = raw.get('discovery') or {}
    live = ports.get('live') or [18810, 18889]
    c = Config(data_dir=d, raw=raw)
    c.app_port = _env_int('AGENT_HUB_PORT', 'LIVE_HUB_PORT') or int(ports.get('app') or 18800)
    c.content_port = _env_int('AGENT_HUB_CONTENT_PORT') or int(ports.get('content') or 18801)
    c.live_ports = range(int(live[0]), int(live[1]) + 1)
    c.sessions_root = os.environ.get('LIVE_HUB_SESSIONS_ROOT') or os.path.expanduser(
        '~/Library/Application Support/Claude/claude-code-sessions')
    c.claude_projects = os.path.expanduser('~/.claude/projects')
    c.session_window_s = int(float(disc.get('session_window_days', 7)) * 86400)
    c.running_max_s = int(float(disc.get('running_max_minutes', 45)) * 60)
    c.archive_idle_s = int(float(raw.get('archive_idle_hours', 24)) * 3600)
    idle_env = _env_int('LIVE_HUB_IDLE_EXIT_S')
    c.idle_exit_s = idle_env if idle_env is not None else int(float(raw.get('idle_exit_minutes', 10)) * 60)
    c.pr_ttl_s = int(raw.get('pr_ttl_seconds', 90))
    return c


_cached = None


def get() -> Config:
    global _cached
    if _cached is None:
        _cached = load()
    return _cached


def reset():
    """Forget the cached config (tests, or after the environment changed)."""
    global _cached
    _cached = None


SKINS = ('board-v2', 'material3')
# Material 3 with the board-v2 palette is the default look since 2026-12-20; board-v2 stays selectable.
DEFAULT_SKIN = 'material3'


def web_root():
    """The built Next.js front end: AGENT_HUB_WEB_ROOT, else <install>/web-dist, else packages/web/out of a checkout;
    None when there is no build (the classic page in web/ is served instead)."""
    for d in (os.environ.get('AGENT_HUB_WEB_ROOT'), os.path.join(REPO_DIR, 'web-dist'),
              os.path.join(REPO_DIR, 'packages', 'web', 'out')):
        if d and os.path.isfile(os.path.join(d, 'index.html')):
            return d
    return None


def skin():
    s = ((get().raw.get('ui') or {}).get('skin') or DEFAULT_SKIN)
    return s if s in SKINS else DEFAULT_SKIN



def build_id() -> str:
    """The install's build stamp (`BUILD`, written by `hub install`); '' in a source checkout."""
    try:
        with open(os.path.join(REPO_DIR, 'BUILD'), encoding='utf-8') as fh:
            return fh.read().strip()
    except OSError:
        return ''
