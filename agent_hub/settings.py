"""Settings page data (docs/api-v3.md § I): agent profiles, default profile, editor, terminal app, switches, and
per-repo workspace scripts. Read from the merged config (config/defaults.json + <data>/config.json); every change
is written to the user's copy <data>/config.json only (atomic replace), never to the defaults.

Switches change only through patch() (the settings page, a user click); no default is ever turned on here.
User errors raise SettingsError with a Chinese message and an HTTP status.
"""
from __future__ import annotations

import copy
import json
import os
import re
import shutil
import threading

from . import executors as E
from . import i18n as I
from .i18n import tr

PROFILE_RX = re.compile(r'^[A-Za-z0-9_-]{1,40}$')
ENV_RX = re.compile(r'^[A-Z_][A-Z0-9_]{0,63}$')
PROFILE_KEYS = ('label', 'executor', 'runner', 'model', 'cap', 'extra_args', 'mcp_config', 'use_for')
TOP_KEYS = ('profiles', 'default_profile', 'editor', 'terminal_app', 'switches', 'ui')
REPO_KEYS = ('path', 'setup_script', 'cleanup_script', 'dev_script', 'dev_port_env', 'copy_files')
MAX_SCRIPT = 4000
# Fields that make the hub run a program or copy files: file-only (<data>/config.json). patch() / repo_patch()
# refuse a change to them with 403 unless allow_locked (used by code and tests, never by the HTTP routes).
LOCKED_SETTINGS = ('editor', 'terminal_app')
LOCKED_PROFILE = ('mcp_config', 'extra_args')
LOCKED_REPO = ('path', 'setup_script', 'cleanup_script', 'dev_script', 'copy_files')
RESERVED_ENV = ('PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'TMPDIR', 'TERM', 'LANG', 'LC_ALL',
                'IFS', 'PS4', 'ENV', 'BASH_ENV', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONSTARTUP', 'NODE_OPTIONS',
                'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH',
                'DYLD_FRAMEWORK_PATH', 'GIT_DIR', 'GIT_WORK_TREE', 'SSH_AUTH_SOCK', 'HOST')
RESERVED_ENV_PREFIXES = ('AGENT_HUB_', 'CLAUDE', 'ANTHROPIC_', 'CODEX_', 'OPENAI_', 'LD_', 'DYLD_', 'GIT_')
# where the JetBrains Toolbox puts the `idea` launcher when the server's PATH is shorter than the login shell's
IDEA_FALLBACKS = ('~/Library/Application Support/JetBrains/Toolbox/scripts/idea', '/usr/local/bin/idea',
                  '/opt/homebrew/bin/idea')
_lock = threading.Lock()


def locked_error(field, cfg=None):
    return SettingsError(tr('{field}: this can only be changed in {v1} (so an agent cannot change scripts over the API)', field=field, v1=user_path(cfg)), 403)


def reserved_env(name):
    return name in RESERVED_ENV or name.startswith(RESERVED_ENV_PREFIXES)


class SettingsError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


# ---------------------------------------------------------------- config files

def _cfg():
    from .board import load_config
    return load_config()


def data_dir(cfg=None):
    return os.path.expanduser(os.environ.get('AGENT_HUB_DATA') or (cfg or {}).get('data_dir') or '~/.claude/live-hub')


def user_path(cfg=None):
    return os.path.join(data_dir(cfg), 'config.json')


def read_user(cfg=None) -> dict:
    try:
        with open(user_path(cfg), encoding='utf-8') as fh:
            j = json.load(fh)
        return j if isinstance(j, dict) else {}
    except (OSError, ValueError):
        return {}


def write_user(raw, cfg=None):
    p = user_path(cfg)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = p + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(raw, fh, ensure_ascii=False, indent=2)
        fh.write('\n')
    os.replace(tmp, p)
    try:                       # the server reads ui.skin and others through config.get(): drop its cache
        from . import config as C
        C.reset()
    except Exception:
        pass


def _defaults():
    from .board import ROOT
    try:
        with open(os.path.join(ROOT, 'config', 'defaults.json'), encoding='utf-8') as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def ws_conf(cfg) -> dict:
    return (cfg or {}).get('workspace') or {}


# ---------------------------------------------------------------- profiles

def profile_json(name, prof):
    prof = prof or {}
    ex = E.executor_of(prof)
    out = {'name': name, 'label': prof.get('label') or name, 'executor': ex, 'model': prof.get('model') or '',
           'cap': prof.get('cap'), 'extra_args': list(prof.get('extra_args') or []),
           'mcp_config': prof.get('mcp_config'), 'use_for': prof.get('use_for') or '',
           'locked': {k: True for k in LOCKED_PROFILE}}
    return out


def profiles(cfg) -> dict:
    """{name: profile} with removed (null) profiles left out."""
    return {k: profile_json(k, v) for k, v in (((cfg or {}).get('dispatch') or {}).get('profiles') or {}).items()
            if isinstance(v, dict)}


def _check_profile(name, p):
    if not isinstance(name, str) or not PROFILE_RX.match(name):
        raise SettingsError(tr('Profile names can only use letters, digits, - and _ (1-40 characters): {name}', name=name))
    if not isinstance(p, dict):
        raise SettingsError(tr('Profile {name} must be an object', name=name))
    for k in p:
        if k not in PROFILE_KEYS:
            raise SettingsError(tr('Profile {name} has an unknown field: {k}', name=name, k=k))
    ex = E.executor_of(p)
    if not E.known(ex):
        raise SettingsError(tr('Profile {name} has an unknown agent: {v1} (choose from {v2})', name=name, v1=ex or tr('(empty)'), v2=" / ".join(E.ORDER)))
    label = p.get('label') or name
    model = p.get('model') or ''
    use_for = p.get('use_for') or ''
    for k, v, n in (('label', label, 60), ('model', model, 100), ('use_for', use_for, 100)):
        if not isinstance(v, str) or len(v) > n:
            raise SettingsError(tr('Profile {name}: {k} must be text of at most {n} characters', name=name, k=k, n=n))
    cap = p.get('cap')
    if cap is not None:
        if isinstance(cap, bool) or not isinstance(cap, int) or not 1 <= cap <= 8:
            raise SettingsError(tr('Profile {name}: cap (how many run at once) must be an integer from 1 to 8', name=name))
    try:
        extra = E.check_extra_args(ex, p.get('extra_args') or [])
    except E.ExecutorError as e:
        raise SettingsError(tr('Profile {name}: {message}', name=name, message=e.message))
    mcp = p.get('mcp_config')
    if mcp not in (None, ''):
        mp = os.path.expanduser(str(mcp))
        if not isinstance(mcp, str) or not mp.endswith('.json') or not os.path.isfile(mp):
            raise SettingsError(tr('Profile {name}: mcp_config must be an existing .json file: {mcp}', name=name, mcp=mcp))
        mcp = mp
    else:
        mcp = None
    out = {'label': label, 'executor': ex, 'runner': E.EXECUTOR_RUNNER.get(ex, ex), 'model': model,
           'extra_args': extra, 'use_for': use_for}
    if cap is not None:
        out['cap'] = cap
    if mcp:
        out['mcp_config'] = mcp
    return out


# ---------------------------------------------------------------- editor

def resolve_editor(cfg):
    """{'kind': 'command'|'app', 'value'} or None. Setting null = the JetBrains `idea` launcher script when PATH has
    it. A value with '/' or a command on PATH (no '.app', no space) runs as a command; anything else is an app name
    for `open -a`."""
    ed = ws_conf(cfg).get('editor')
    if not ed:
        p = shutil.which('idea')
        if not p:
            p = next((x for x in (os.path.expanduser(f) for f in IDEA_FALLBACKS)
                      if os.path.isfile(x) and os.access(x, os.X_OK)), None)
        return {'kind': 'command', 'value': p} if p else None
    ed = str(ed)
    if '/' in ed and not ed.endswith('.app'):
        p = os.path.expanduser(ed)
        return {'kind': 'command', 'value': p}
    if ' ' not in ed and not ed.endswith('.app'):
        p = shutil.which(ed)
        if p:
            return {'kind': 'command', 'value': p}
    return {'kind': 'app', 'value': ed}


# ---------------------------------------------------------------- public: settings

def get(cfg=None) -> dict:
    cfg = cfg or _cfg()
    disp = cfg.get('dispatch') or {}
    profs = profiles(cfg)
    ws = ws_conf(cfg)
    return {
        'profiles': profs,
        'default_profile': disp.get('default_profile') or (next(iter(profs)) if profs else ''),
        'editor': ws.get('editor'),
        'editor_resolved': resolve_editor(cfg),
        'terminal_app': ws.get('terminal_app') or 'Terminal',
        'locked': {k: True for k in LOCKED_SETTINGS},
        'switches': {k: bool(v) for k, v in (cfg.get('switches') or {}).items() if not k.startswith('_')},
        'executors': E.list_executors(cfg),
        'ui': {'skin': ((cfg.get('ui') or {}).get('skin') or _default_skin()), 'skins': list(_skins()),
               'wip': _wip(cfg), 'lang': I.lang(cfg), 'langs': list(I.LANGS)},
        'config_path': _config_path(),
    }


def _wip(cfg):
    from .board import wip_limits
    return wip_limits(cfg)


def _check_wip(w):
    """{column: max cards | null}: column WIP limits like Jira's column constraints (null / 0 = no limit)."""
    from .model import COLUMNS
    if not isinstance(w, dict):
        raise SettingsError(tr('Write wip as {column: limit}'))
    out = {}
    for k, v in w.items():
        if k not in COLUMNS:
            raise SettingsError(tr('No such column: {k}', k=k))
        if v in (None, 0):
            continue
        if isinstance(v, bool) or not isinstance(v, int) or not (0 < v <= 999):
            raise SettingsError(tr('A column limit must be an integer from 1 to 999, or empty'))
        out[k] = v
    return out


def _skins():
    from . import config as C
    return C.SKINS


def _default_skin():
    from . import config as C
    return C.DEFAULT_SKIN


def _config_path():
    from . import config as C
    try:
        return C.get().config_path
    except Exception:
        return None


def _norm_locked(k, v):
    return list(v or []) if k == 'extra_args' else (os.path.expanduser(v) if v else None)


def patch(body, cfg=None, allow_locked=False) -> dict:
    """Validates everything first, then writes once. Returns get() after the write."""
    if not isinstance(body, dict):
        raise SettingsError(tr('The request body has to be a JSON object'))
    for k in body:
        if k not in TOP_KEYS:
            raise SettingsError(tr('Unknown setting: {k}', k=k))
    cfg = cfg or _cfg()
    with _lock:
        raw = read_user(cfg)
        new = copy.deepcopy(raw)
        merged_profiles = profiles(cfg)
        if 'profiles' in body:
            ps = body['profiles']
            if not isinstance(ps, dict) or not ps:
                raise SettingsError(tr('Keep at least one agent profile'))
            cur = (cfg.get('dispatch') or {}).get('profiles') or {}
            ps = {n: dict(p) if isinstance(p, dict) else p for n, p in ps.items()}
            for n, p in ps.items():
                if not isinstance(p, dict):
                    continue
                p.pop('locked', None)
                p.pop('name', None)
                old = cur.get(n) if isinstance(cur.get(n), dict) else {}
                for k in LOCKED_PROFILE:
                    if k not in p:
                        if old.get(k):
                            p[k] = old[k]            # omitted: keep the file's value
                    elif not allow_locked and _norm_locked(k, p[k]) != _norm_locked(k, old.get(k)):
                        raise locked_error(tr('{k} of profile {n}', n=n, k=k), cfg)
            clean = {n: _check_profile(n, p) for n, p in ps.items()}
            d = new.setdefault('dispatch', {})
            dprofs = {}
            for n in (((_defaults().get('dispatch') or {}).get('profiles')) or {}):
                if n not in clean:
                    dprofs[n] = None            # deep-merge would bring a removed default back otherwise
            dprofs.update(clean)
            d['profiles'] = dprofs
            merged_profiles = clean
        if 'default_profile' in body or 'profiles' in body:
            cur = (cfg.get('dispatch') or {}).get('default_profile') or next(iter(profiles(cfg)), '')
            dp = body.get('default_profile', cur)
            if dp not in merged_profiles:
                raise SettingsError(tr('The default profile {dp} is not in the profile list ({v1})', dp=dp, v1=" / ".join(merged_profiles)))
            if 'default_profile' in body:
                new.setdefault('dispatch', {})['default_profile'] = dp
        for k in LOCKED_SETTINGS:
            if k in body and not allow_locked and body[k] != ws_conf(cfg).get(k, 'Terminal' if k == 'terminal_app' else None):
                raise locked_error(k, cfg)
        if 'editor' in body:
            ed = body['editor']
            if ed not in (None, ''):
                if not isinstance(ed, str) or len(ed) > 200:
                    raise SettingsError(tr('The editor must be an app name or a command path (at most 200 characters)'))
                if '/' in ed and not ed.endswith('.app'):
                    p = os.path.expanduser(ed)
                    if not (os.path.isfile(p) and os.access(p, os.X_OK)):
                        raise SettingsError(tr('The editor command does not exist or cannot run: {ed}', ed=ed))
            new.setdefault('workspace', {})['editor'] = ed or None
        if 'terminal_app' in body:
            t = body['terminal_app']
            if not isinstance(t, str) or not t.strip() or len(t) > 100 or '/' in t:
                raise SettingsError(tr("Give the terminal app's name, like Terminal or iTerm"))
            new.setdefault('workspace', {})['terminal_app'] = t.strip()
        if 'ui' in body:
            ui = body['ui']
            if not isinstance(ui, dict) or set(ui) - {'skin', 'wip', 'lang'}:
                raise SettingsError(tr('ui can only change skin, wip (column limits) and lang'))
            if 'skin' in ui:
                if ui.get('skin') not in _skins():
                    raise SettingsError(tr('The skin can only be ') + ' / '.join(_skins()))
                new.setdefault('ui', {})['skin'] = ui['skin']
            if 'wip' in ui:
                new.setdefault('ui', {})['wip'] = _check_wip(ui['wip'])
            if 'lang' in ui:
                if ui.get('lang') not in I.LANGS:
                    raise SettingsError(tr('The language can only be ') + ' / '.join(I.LANGS))
                new.setdefault('ui', {})['lang'] = ui['lang']
        if 'switches' in body:
            sw = body['switches']
            if not isinstance(sw, dict):
                raise SettingsError(tr('switches must be an object'))
            have = {k for k in (cfg.get('switches') or {}) if not k.startswith('_')}
            for k, v in sw.items():
                if k not in have:
                    raise SettingsError(tr('No such switch: {k} (a new switch needs your agreement first)', k=k))
                if not isinstance(v, bool):
                    raise SettingsError(tr('Switch {k} can only be true / false', k=k))
                new.setdefault('switches', {})[k] = v
        write_user(new, cfg)
    return get(_cfg())


# ---------------------------------------------------------------- public: repo settings

def _repo_key(cfg, name):
    from .dispatch import repo_key
    key = repo_key(cfg, name)
    if not key:
        raise SettingsError(tr('No such repo: {name}', name=name), 404)
    return key


def repo_conf(cfg, key) -> dict:
    r = ((cfg or {}).get('repos') or {}).get(key) or {}
    files = r.get('copy_files') or []
    return {'setup_script': r.get('setup_script') or None, 'cleanup_script': r.get('cleanup_script') or None,
            'dev_script': r.get('dev_script') or None, 'dev_port_env': r.get('dev_port_env') or 'PORT',
            'copy_files': [f for f in files if isinstance(f, str)]}


def repo_get(name, cfg=None) -> dict:
    cfg = cfg or _cfg()
    key = _repo_key(cfg, name)
    r = (cfg.get('repos') or {}).get(key) or {}
    path = None
    try:
        from .dispatch import _store, repo_paths
        path = repo_paths(cfg, _store(cfg)).get(key)
    except Exception:
        p = os.path.expanduser(r.get('path') or '')
        path = p if p and os.path.isdir(p) else None
    return dict({'name': key, 'short': r.get('short') or key, 'side': r.get('side') or '', 'github': r.get('github'),
                 'path': path, 'path_configured': r.get('path') or None, 'locked': {k: True for k in LOCKED_REPO}},
                **repo_conf(cfg, key))


def repo_patch(name, body, cfg=None, allow_locked=False) -> dict:
    if not isinstance(body, dict):
        raise SettingsError(tr('The request body has to be a JSON object'))
    cfg = cfg or _cfg()
    key = _repo_key(cfg, name)
    cur = (cfg.get('repos') or {}).get(key) or {}
    upd = {}
    for k, v in body.items():
        if k not in REPO_KEYS:
            raise SettingsError(tr('{k} cannot be changed in repo settings (changeable: {v1})', k=k, v1=", ".join(REPO_KEYS)))
        if k in LOCKED_REPO and not allow_locked:
            now = cur.get(k)
            same = (list(v or []) == list(now or [])) if k == 'copy_files' else (
                (os.path.abspath(os.path.expanduser(v)) if k == 'path' and v else (v or None)) ==
                (os.path.abspath(os.path.expanduser(now)) if k == 'path' and now else (now or None)))
            if not same:
                raise locked_error(tr('{k} of repo {key}', key=key, k=k), cfg)
            continue
        if k == 'path':
            if v in (None, ''):
                upd[k] = None
            else:
                p = os.path.abspath(os.path.expanduser(str(v)))
                if not os.path.isdir(p):
                    raise SettingsError(tr('Repo directory not found: {v}', v=v))
                upd[k] = p
        elif k in ('setup_script', 'cleanup_script', 'dev_script'):
            if v in (None, ''):
                upd[k] = None
            elif not isinstance(v, str) or len(v) > MAX_SCRIPT:
                raise SettingsError(tr('{k} must be a command of at most {MAX_SCRIPT} characters', k=k, MAX_SCRIPT=MAX_SCRIPT))
            else:
                upd[k] = v
        elif k == 'dev_port_env':
            v = v or 'PORT'
            if not isinstance(v, str) or not ENV_RX.match(v):
                raise SettingsError(tr('dev_port_env must be an environment variable name (capital letters, digits, underscores), like PORT'))
            if reserved_env(v):
                raise SettingsError(tr('dev_port_env cannot be the reserved variable {v}', v=v))
            upd[k] = v
        elif k == 'copy_files':
            if v is None:
                v = []
            if not isinstance(v, list) or len(v) > 50 or not all(isinstance(x, str) and x.strip() for x in v):
                raise SettingsError(tr('copy_files must be a list of file paths (at most 50)'))
            for x in v:
                if os.path.isabs(x) or x.startswith('~'):
                    raise SettingsError(tr('copy_files can only hold paths relative to the repo: {x}', x=x))
                if '..' in x.replace('\\', '/').split('/'):
                    raise SettingsError(tr('copy_files cannot use ..: {x}', x=x))
            upd[k] = [x.strip() for x in v]
    with _lock:
        raw = read_user(cfg)
        r = raw.setdefault('repos', {}).setdefault(key, {})
        if not isinstance(r, dict):
            r = raw['repos'][key] = {}
        r.update(upd)
        write_user(raw, cfg)
    return repo_get(key)
