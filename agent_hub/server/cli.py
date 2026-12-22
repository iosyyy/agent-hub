"""Command line, same verbs and flags as the old hub.py, plus version, doctor and install.

  hub ensure                      start the hub (app 18800 + content 18801) and the live proxy if not running;
                                  replaces an old hub found on the app port; prints the URL, never opens a browser
  hub serve                       run the hub in the foreground
  hub register --id X --title T [--dir D] --session "<conversation name>" --model "<model>" [--session-id local_…] [--note "…"]
  hub owner --id X [--session …] [--model …] [--session-id …]
  hub keep | archive | release | unarchive  (--id X | --session-id local_…)
  hub unregister --id X
  hub live --dir D --upstream http://127.0.0.1:<port> [--source <repo>] [--commit <sha>] [--fallback <url>]...
           [--cmd "<start command>"] [--pid N] [--by <agent>] [--note "…"]
  hub live --dir D --stopped
  hub check (--id X | --dir D)    exit 0 = the live page is up and framable
  hub version                     print the version and where this copy runs from
  hub doctor                      print config, ports, proxy, data and tools; exit 1 when something is wrong
  hub install [--skin board-v2|material3] [--no-build]
                                  build the web app (pnpm), copy this checkout to ~/.local/share/agent-hub/<version>/,
                                  point `current` at it; --skin picks the deployed look
  hub issue new --title T [--body B] [--project ID] [--repo R]  |  hub issue list [--all]
  hub move --session SKEY --to issue:ID|project:ID|inbox|release
  hub doc add --title T --kind design|spec|report|note (--file PATH [--with-dir] | --stdin [--format html|md])
              [--issue ID | --project ID | --session SKEY | --session-id ID]   prints the doc id and URL
  hub doc link --id DOC (--issue … | --project … | --session …) [--unlink]  |  hub doc list
  hub dispatch | runs | stop | message …   (agent_hub.dispatch_cli, phase 2 track E)
  hub hook <claude|codex|antigravity|gemini> <event>   hook entry point (stdin = the hook JSON); never blocks, always exits 0
  hub claim [--session ID] (--issue HUB-1 | --requirement R | --new-requirement T) [--theme T] [--force]
  hub status [--session ID] --text "<one line>" [--state running|waiting|done]  |  hub release --session ID  |  hub claims
  hub meta [--session ID | --task HUB-1] [--category C] [--priority P] [--tags "a,b"]   (agent picks; yours win)
  hub agents install|uninstall [--claude] [--codex] [--antigravity [--replace-migrated]] [--gemini] [--dry-run]
  hub agents check

Environment: AGENT_HUB_DATA, AGENT_HUB_PORT (or LIVE_HUB_PORT), AGENT_HUB_CONTENT_PORT, LIVE_HUB_SESSIONS_ROOT,
LIVE_HUB_IDLE_EXIT_S. See agent_hub/config.py.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.request

from .. import __version__, config, legacy, live
from ..i18n import punct, tr
from ..legacy import listening, now

BIN_HUB = os.path.join(config.REPO_DIR, 'bin', 'hub')
INSTALL_ITEMS = ('agent_hub', 'bin', 'web', 'src', 'proxy', 'vendor', 'config', 'shim')


def parser():
    ap = argparse.ArgumentParser(prog='hub', description='Agent Hub', usage=__doc__)
    ap.add_argument('cmd')
    ap.add_argument('--id')
    ap.add_argument('--title')
    ap.add_argument('--dir')
    ap.add_argument('--session', default='')
    ap.add_argument('--upstream')
    ap.add_argument('--fallback', action='append')
    ap.add_argument('--source')
    ap.add_argument('--commit')
    ap.add_argument('--cmd', dest='start_cmd')
    ap.add_argument('--pid', type=int)
    ap.add_argument('--by')
    ap.add_argument('--note')
    ap.add_argument('--stopped', action='store_true')
    ap.add_argument('--model', default='')
    ap.add_argument('--session-id', dest='session_id', default='')
    ap.add_argument('--skin', choices=config.SKINS)
    ap.add_argument('--no-build', dest='no_build', action='store_true')
    return ap


# ---------------------------------------------------------------- ensure / serve


def hub_version(port, timeout=2.0):
    """The /api/version answer of whatever listens on port, or None (an old hub has no such endpoint)."""
    try:
        req = urllib.request.Request(f'http://127.0.0.1:{port}/api/version', headers={'Host': f'127.0.0.1:{port}'})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            j = json.loads(r.read().decode('utf-8'))
            return j if isinstance(j, dict) and j.get('name') == 'agent-hub' else None
    except Exception:
        return None


def listening_pids(port):
    try:
        out = subprocess.run(['lsof', '-tiTCP:%d' % port, '-sTCP:LISTEN'], capture_output=True, text=True,
                             timeout=5).stdout
    except Exception:
        return []
    return [int(x) for x in out.split() if x.strip().isdigit()]


def stop_port(port, wait=5.0):
    """Stop the process listening on port (found with lsof, never pkill; without lsof, as on many Linux machines, a hub
    says its own pid). True when the port is free."""
    pids = [p for p in listening_pids(port) or [(hub_version(port) or {}).get('pid')] if p and p != os.getpid()]
    for p in pids:
        try:
            os.kill(p, signal.SIGTERM)
        except Exception:
            pass
    end = time.time() + wait
    while time.time() < end:
        if not listening(port):
            return True
        time.sleep(0.1)
    return not listening(port)


def start_server(cfg):
    os.makedirs(cfg.data_dir, exist_ok=True)
    with open(os.path.join(cfg.data_dir, 'agent-hub.log'), 'a') as log:
        subprocess.Popen([sys.executable, BIN_HUB, 'serve'], stdout=log, stderr=log, stdin=subprocess.DEVNULL,
                         cwd=cfg.data_dir, start_new_session=True, env=os.environ.copy())
    for _ in range(50):
        if listening(cfg.app_port) and listening(cfg.content_port):
            return True
        time.sleep(0.1)
    return listening(cfg.app_port)


def cmd_ensure(a):
    cfg = config.get()
    if listening(cfg.app_port):
        v = hub_version(cfg.app_port)
        new_build = v is not None and v.get('version') == __version__ and config.build_id() \
            and v.get('build') != config.build_id()
        if new_build and v.get('busy'):
            print(tr('A new build {v0} is installed, but tasks or conversations are running; the next ensure switches once they finish', v0=config.build_id()), file=sys.stderr)
        elif v is None or v.get('version') != __version__ or new_build:
            what = tr('the old hub page') if v is None else f"agent-hub {v.get('version')} {v.get('build') or ''}".rstrip()
            print(tr('Port {app_port} has {what}; switching to agent-hub {v2} {v3}', app_port=cfg.app_port, what=what, v2=__version__, v3=config.build_id()).rstrip(),
                  file=sys.stderr)
            if not stop_port(cfg.app_port):
                sys.exit(tr('ensure: port {app_port} cannot be stopped; the new version was not started', app_port=cfg.app_port))
    if not listening(cfg.app_port):
        if listening(cfg.content_port) and hub_version(cfg.app_port) is None:
            print(tr('Note: content port {content_port} is already in use', content_port=cfg.content_port), file=sys.stderr)
        start_server(cfg)
    live.ensure_proxy()
    print(cfg.app_url)


def cmd_serve(a):
    from .run import serve
    serve()


# ---------------------------------------------------------------- registry commands (unchanged behaviour)


def cmd_register(a):
    cfg = config.get()
    if not a.id:
        sys.exit(tr('register: needs --id'))
    with legacy.edit_registry() as items:
        old = next((i for i in items if i['id'] == a.id), {})
        items[:] = [i for i in items if i['id'] != a.id]
        it = {**old, 'id': a.id, 'title': a.title or old.get('title') or a.id, 'session': a.session or old.get('session', ''),
              'added': old.get('added') or now(), 'touched': now(),
              'owner': {'session': a.session or (old.get('owner') or {}).get('session', ''),
                        'session_id': a.session_id or (old.get('owner') or {}).get('session_id', ''),
                        'model': a.model or (old.get('owner') or {}).get('model', '')}}
        if a.dir:
            it['dir'] = os.path.abspath(a.dir)
            it.pop('manual', None)
        elif not it.get('dir'):
            it['dir'] = None
            it['manual'] = True
        if a.note is not None:
            it['note'] = a.note
        items.append(it)
        legacy.assign_ports([i for i in items if i.get('dir')])
    live.ensure_proxy()
    it = next((i for i in legacy.load() if i['id'] == a.id), it)
    print(cfg.app_url + '#/' + a.id)
    if it.get('dir'):
        print(tr('Fixed live address http://127.0.0.1:{v0}  ← once the builder starts its page, run hub.py live --dir {v1} --upstream …', v0=it.get('live_port'), v1=it['dir']))
    else:
        print(tr('Registered by hand (no progress directory); register again to refresh --note and the time; keep / archive / release decide whether it stays'))


def cmd_unregister(a):
    with legacy.edit_registry() as items:
        items[:] = [i for i in items if i['id'] != a.id]


def cmd_override(a):
    with legacy.edit_overrides() as o:
        if a.cmd in ('release', 'unarchive'):
            o.pop(a.session_id, None)
        else:
            o[a.session_id] = a.cmd
    print('ok')


def cmd_item(a):
    with legacy.edit_registry() as items:
        it = next((i for i in items if i['id'] == a.id), None)
        if not it:
            sys.exit(tr('{cmd}: no such entry {id} (use --session-id for conversations)', cmd=a.cmd, id=a.id))
        if a.cmd == 'owner':
            o = dict(it.get('owner') or {'session': it.get('session', '')})
            if a.session:
                o['session'] = a.session
                it['session'] = a.session
            if a.model:
                o['model'] = a.model
            if a.session_id:
                o['session_id'] = a.session_id
            it['owner'] = o
        elif a.cmd == 'keep':
            it['keep'] = now()
            it.pop('archived', None)
        elif a.cmd == 'archive':
            it['archived'] = now()
            it.pop('keep', None)
        else:
            it.pop('archived', None)
            it.pop('keep', None)
    print('ok')


# ---------------------------------------------------------------- version / doctor / install


def cmd_version(a):
    print(f'agent-hub {__version__}  ({config.REPO_DIR})')


def _tool(name):
    return subprocess.run(['/bin/sh', '-lc', f'command -v {name}'], capture_output=True, text=True).stdout.strip()


def cmd_doctor(a):
    cfg = config.get()
    bad = []
    rows = [(tr('version'), f'{__version__}  {config.REPO_DIR}'),
            (tr('data dir'), cfg.data_dir + ('' if os.path.isdir(cfg.data_dir) else tr(' (missing)'))),
            (tr('config'), cfg.config_path + ('' if os.path.isfile(cfg.config_path) else tr(' (missing; defaults used)')))]
    for label, port in ((tr('board port'), cfg.app_port), (tr('content port'), cfg.content_port)):
        if not listening(port):
            rows.append((label, tr('{port} is not running (hub ensure starts it)', port=port)))
            continue
        v = hub_version(cfg.app_port) if label == tr('board port') else None
        if label == tr('board port'):
            if v is None:
                rows.append((label, tr('{port} runs the old hub page (hub ensure replaces it)', port=port)))
            else:
                rows.append((label, f"{port} agent-hub {v.get('version')} pid {v.get('pid')} {v.get('home')}"))
                if v.get('version') != __version__:
                    bad.append(tr('the version on the board port differs from this copy'))
        else:
            rows.append((label, tr('{port} running', port=port)))
    pid = live.proxy_pid()
    rows.append((tr('live proxy'), f'pid {pid}' if pid else tr('not running (hub ensure starts it)')))
    items = legacy.load()
    rows.append((tr('entries'), tr('{n_items}, {v1} with a fixed live port', n_items=len(items), v1=sum(1 for i in items if i.get("live_port")))))
    missing = [i['id'] for i in items if i.get('dir') and not os.path.isdir(i['dir'])]
    if missing:
        rows.append((tr('missing dir'), punct('list').join(missing)))
    sr = cfg.sessions_root
    rows.append((tr('Desktop sessions'), sr + ('' if os.path.isdir(sr) else tr(' (missing)'))))
    for t in ('gh', 'node', 'lsof'):
        p = _tool(t)
        rows.append((t, p or tr('not found')))
        if not p:
            bad.append(tr('{t} not found', t=t))
    warn = _doctor_extras(cfg, rows)
    w = max(len(k) for k, _ in rows)
    for k, v in rows:
        print(f'{k.ljust(w)}  {v}')
    for x in warn:
        print(tr('Note: ') + x)
    if bad:
        print(tr('Problem: ') + punct('semi').join(bad))
        sys.exit(1)
    print(tr('Verdict: OK') + (tr(' (with notes, see above)') if warn else ''))


def _settings_hooks(path):
    """PermissionRequest hooks in one Claude settings file: [(file, short description)]. Read only."""
    try:
        with open(path, encoding='utf-8') as fh:
            d = json.load(fh)
    except Exception:
        return []
    out = []
    for grp in ((d.get('hooks') or {}).get('PermissionRequest') or []):
        for h in (grp or {}).get('hooks') or []:
            what = h.get('url') or h.get('command') or h.get('type') or '?'
            out.append((path, str(what)[:80]))
    return out


def hook_warning(home):
    """One warning naming every PermissionRequest hook in home/settings.json and settings.local.json, or None."""
    hooks = _settings_hooks(os.path.join(home, 'settings.json')) + _settings_hooks(os.path.join(home, 'settings.local.json'))
    if not hooks:
        return None
    names = punct('semi').join(what + punct('lparen') + os.path.basename(f) + punct('rparen') for f, what in hooks)
    return (tr("There are {n_hooks} PermissionRequest hooks: {names}. They answer permission requests before Agent Hub's approval tool and may refuse tool calls in approval mode outright. Agent Hub does not change them; check them yourself if you use approval mode", n_hooks=len(hooks), names=names))


def _doctor_extras(cfg, rows):
    """Running build vs installed build, executors, blocked tiers, PermissionRequest hooks. Returns warnings."""
    warn = []
    v = hub_version(cfg.app_port)
    try:
        with open(os.path.join(install_root(), 'current', 'BUILD'), encoding='utf-8') as fh:
            installed = fh.read().strip()
    except OSError:
        installed = ''
    if v and installed:
        running = v.get('build') or ''
        rows.append((tr('build'), tr('running {v0}, installed {installed}', v0=running or "?", installed=installed)))
        if running and running != installed:
            warn.append(tr('The running build is not the latest installed one; ') + (tr('runs are going; once idle, ') if v.get('busy') else '') +
                        tr('the next hub ensure switches to the new build'))
    for ex in ('claude', 'codex'):
        p = shutil.which(ex)
        ver = ''
        if p:
            try:
                r = subprocess.run([p, '--version'], capture_output=True, text=True, timeout=10)
                ver = (r.stdout or r.stderr).strip().splitlines()[0][:40] if (r.stdout or r.stderr).strip() else ''
            except Exception:
                ver = ''
        rows.append((tr('executor {ex}', ex=ex), f'{p} {ver}'.strip() if p else tr("not installed (profile can't dispatch)")))
    try:
        from .. import health
        from ..store import Store
        st = Store(os.path.join(cfg.data_dir, 'hub.db'))
        for ex, b in health.blocked(st).items():
            mins = int((time.time() - b['at']) / 60)
            warn.append(tr('{ex} profile unavailable ({mins} min ago): {v2}; back after 6 h or the next success', ex=ex, mins=mins, v2=b["reason"][:80]))
    except Exception:
        pass
    hw = hook_warning(os.path.expanduser('~/.claude'))
    if hw:
        warn.append(hw)
    return warn


def install_root():
    return os.path.expanduser('~/.local/share/agent-hub')


def build_web(dest_dir):
    """Builds packages/web (static export) and copies out/ to dest_dir/web-dist. Returns a Chinese note."""
    web = os.path.join(config.REPO_DIR, 'packages', 'web')
    if not os.path.isfile(os.path.join(web, 'package.json')):
        return tr('No packages/web; the classic page was installed')
    pnpm = shutil.which('pnpm')
    if not pnpm:
        return tr('pnpm not found; skipped the front-end build and installed the classic page (install pnpm, then rerun hub install)')
    env = {**os.environ, 'NEXT_TELEMETRY_DISABLED': '1'}
    r = subprocess.run([pnpm, '--filter', '@agent-hub/web', 'build'], cwd=config.REPO_DIR, env=env,
                       capture_output=True, text=True, timeout=900)
    if r.returncode != 0:
        tail = (r.stdout + r.stderr).strip().splitlines()[-15:]
        raise SystemExit(tr('The front-end build failed; nothing installed:\n') + '\n'.join(tail))
    out = os.path.join(web, 'out')
    if not os.path.isfile(os.path.join(out, 'index.html')):
        raise SystemExit(tr('The front-end build made no packages/web/out/index.html; nothing installed'))
    shutil.copytree(out, os.path.join(dest_dir, 'web-dist'))
    return tr('Front end built (Next.js static export)')


def set_skin(skin):
    c = config.get()
    path = c.config_path
    try:
        with open(path, encoding='utf-8') as f:
            raw = json.load(f)
    except (OSError, ValueError):
        raw = {}
    raw.setdefault('ui', {})['skin'] = skin
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(raw, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)
    config.reset()


def _git_head():
    try:
        return subprocess.run(['git', '-C', config.REPO_DIR, 'rev-parse', '--short', 'HEAD'], capture_output=True,
                              text=True, timeout=5).stdout.strip() or 'nogit'
    except Exception:
        return 'nogit'


def cmd_install(a):
    root = install_root()
    dest = os.path.join(root, __version__)
    tmp = dest + f'.tmp-{os.getpid()}'
    os.makedirs(root, exist_ok=True)
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    ignore = shutil.ignore_patterns('__pycache__', '*.pyc', '.DS_Store', 'node_modules')
    for name in INSTALL_ITEMS:
        src = os.path.join(config.REPO_DIR, name)
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(tmp, name), ignore=ignore, symlinks=True)
    with open(os.path.join(tmp, 'BUILD'), 'w', encoding='utf-8') as fh:
        fh.write(f'{_git_head()}-{int(time.time())}\n')
    try:
        if getattr(a, 'no_build', False):
            # keep the web app the current install already has (else the page falls back to the classic board)
            prev = os.path.join(dest, 'web-dist')
            if os.path.isdir(prev):
                shutil.copytree(prev, os.path.join(tmp, 'web-dist'), symlinks=True)
                note = tr('Skipped the front-end build (--no-build); keeping the installed front end')
            else:
                note = tr('Skipped the front-end build (--no-build); no front end installed yet')
        elif os.path.isfile(os.path.join(config.REPO_DIR, 'web-dist', 'index.html')):
            # a release (install.sh puts its built web app here; a git checkout has no web-dist)
            shutil.copytree(os.path.join(config.REPO_DIR, 'web-dist'), os.path.join(tmp, 'web-dist'))
            note = tr('Front end taken from the release')
        else:
            note = build_web(tmp)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    if os.path.isdir(dest):
        old = dest + f'.old-{os.getpid()}'
        os.rename(dest, old)
        os.rename(tmp, dest)
        shutil.rmtree(old, ignore_errors=True)
    else:
        os.rename(tmp, dest)
    cur = os.path.join(root, 'current')
    link_tmp = cur + f'.tmp-{os.getpid()}'
    if os.path.lexists(link_tmp):
        os.unlink(link_tmp)
    os.symlink(__version__, link_tmp)
    os.replace(link_tmp, cur)
    print(dest)
    print(f'current -> {__version__}')
    print(note)
    if getattr(a, 'skin', None):
        set_skin(a.skin)
        print(tr('Skin: {skin}', skin=a.skin))
    v = hub_version(config.get().app_port)
    if v and os.path.realpath(str(v.get('home') or '')).startswith(os.path.realpath(root) + os.sep):
        # the hub running from THIS install root moves to the new build now (or says it waits for running tasks);
        # run the installed copy's ensure, which knows the new BUILD (this process runs from the source tree, which
        # has none). A hub from another root (a test's temporary home, another checkout) is never touched.
        subprocess.run([sys.executable, os.path.join(dest, 'bin', 'hub'), 'ensure'], timeout=120)


# ---------------------------------------------------------------- main


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    from . import cli_collab, cli_writes
    if argv and argv[0] in cli_writes.CMDS:
        return cli_writes.main(argv)
    if argv and argv[0] in cli_collab.CMDS:
        return cli_collab.main(argv)
    if argv and argv[0] == 'release' and not any(x in argv for x in ('--id', '--session-id')):
        return cli_collab.cmd_release(argv[1:])     # `hub release --session X`: drop an agent's claim
    a = parser().parse_args(argv)
    c = a.cmd
    if c == 'serve':
        return cmd_serve(a)
    if c == 'ensure':
        return cmd_ensure(a)
    if c == 'register':
        return cmd_register(a)
    if c == 'unregister':
        return cmd_unregister(a)
    if c in ('keep', 'archive', 'release', 'unarchive') and a.session_id and not a.id:
        return cmd_override(a)
    if c in ('owner', 'keep', 'archive', 'release', 'unarchive'):
        return cmd_item(a)
    if c == 'live':
        return live.cmd_live(a)
    if c == 'check':
        return live.cmd_check(a)
    if c == 'version':
        return cmd_version(a)
    if c == 'doctor':
        return cmd_doctor(a)
    if c == 'install':
        return cmd_install(a)
    sys.exit(__doc__)
