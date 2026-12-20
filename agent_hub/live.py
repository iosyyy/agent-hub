"""live.json and the live proxy (fixed, framable ports 18810-18889), same contract as the old hub.

The building agent runs `hub live --dir D --upstream http://127.0.0.1:<port>` every time it starts, restarts or
moves its build server; `hub check` tells the coordinator whether the fixed live URL answers and can be framed.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from . import config, legacy
from .legacy import listening, now, read_json

_head_cache = {}


def git_head(src):
    if not src:
        return None
    hit = _head_cache.get(src)
    if hit and time.time() - hit[0] < 20:
        return hit[1]
    try:
        h = subprocess.run(['git', '-C', src, 'rev-parse', '--short=9', 'HEAD'], capture_output=True, text=True,
                           timeout=3).stdout.strip() or None
    except Exception:
        h = None
    _head_cache[src] = (time.time(), h)
    return h


def live_status(it):
    """State of the page's live build: none | stopped | up | fallback | down (+ stale info)."""
    d = it.get('dir') or '/nonexistent'
    j = read_json(os.path.join(d, 'live.json'))
    port = it.get('live_port')
    out = {'url': f'http://127.0.0.1:{port}' if port else None, 'proxy': bool(port and listening(port)), 'live': j}
    if not j:
        out['state'] = 'none'
        return out
    try:
        out['updated'] = os.path.getmtime(os.path.join(d, 'live.json'))
    except Exception:
        pass
    if j.get('state') == 'stopped':
        out['state'] = 'stopped'
        return out
    ups = [j.get('upstream')] + [f if isinstance(f, str) else (f or {}).get('upstream') for f in (j.get('fallbacks') or [])]
    out['state'] = 'down'
    out['used'] = None
    for n, u in enumerate(ups):
        try:
            p = urllib.parse.urlparse(u or '')
        except Exception:
            continue
        if p.hostname in ('127.0.0.1', 'localhost') and listening(p.port or 80, p.hostname, 0.5):
            out['state'] = 'up' if n == 0 else 'fallback'
            out['used'] = f'{p.scheme}://{p.netloc}'
            break
    head = git_head(j.get('source'))
    if head and j.get('commit') and not head.startswith(j['commit'][:7]) and not j['commit'].startswith(head[:7]):
        out['stale'] = {'built': j['commit'], 'head': head}
    if not out['proxy']:
        out['state_note'] = '固定地址的代理没有在跑：运行 hub.py ensure'
    return out


def pid_alive(f):
    try:
        with open(f) as fh:
            pid = int(fh.read().strip())
        os.kill(pid, 0)
        return pid
    except Exception:
        return None


def proxy_script():
    for rel in ('proxy/live-proxy.cjs', 'src/live-proxy.cjs'):
        p = os.path.join(config.REPO_DIR, rel)
        if os.path.isfile(p):
            return p
    return os.path.join(config.REPO_DIR, 'src', 'live-proxy.cjs')


def ensure_proxy():
    cfg = config.get()
    with legacy.edit_registry() as items:
        legacy.assign_ports(items)
    with legacy.locked('proxy'):          # two CLIs at once must not start two proxies
        if proxy_pid():
            return
        _start_proxy(cfg)


def _start_proxy(cfg):
    node = subprocess.run(['/bin/sh', '-lc', 'command -v node'], capture_output=True, text=True).stdout.strip() or 'node'
    os.makedirs(cfg.data_dir, exist_ok=True)
    env = {**os.environ, 'AGENT_HUB_DATA': cfg.data_dir,
           'AGENT_HUB_RESERVED_PORTS': f'{cfg.app_port},{cfg.content_port}'}
    with open(os.path.join(cfg.data_dir, 'live-proxy.log'), 'a') as log:
        subprocess.Popen([node, proxy_script()], stdout=log, stderr=log, start_new_session=True, env=env)
    for _ in range(30):
        if proxy_pid():
            break
        time.sleep(0.1)
    time.sleep(0.4)


def proxy_pid():
    """The live proxy of this data dir, or None. A pid file copied from another data dir (a dev copy of
    ~/.claude/live-hub) or a reused pid does not count, so stop_proxy never stops someone else's proxy."""
    cfg = config.get()
    pid = pid_alive(cfg.proxy_pid_path)
    if not pid:
        return None
    try:
        cmd = subprocess.run(['ps', 'eww', '-o', 'command=', '-p', str(pid)], capture_output=True, text=True,
                             timeout=5).stdout
    except Exception:
        return pid
    if 'live-proxy.cjs' not in cmd:
        return None
    if 'AGENT_HUB_DATA=' in cmd:
        return pid if (' AGENT_HUB_DATA=' + cfg.data_dir + ' ') in (' ' + cmd.strip() + ' ') else None
    return pid if cfg.is_default_data_dir else None     # started by the old hub: it reads the default dir


def stop_proxy():
    pid = proxy_pid()
    if pid:
        try:
            os.kill(pid, 15)
        except Exception:
            pass


def find(a):
    items = legacy.load()
    if a.id:
        return next((i for i in items if i['id'] == a.id), None)
    d = os.path.abspath(a.dir) if a.dir else None
    return next((i for i in items if i.get('dir') == d), None)


def append_progress(d, status, text):
    try:
        with open(os.path.join(d, 'progress.jsonl'), 'a', encoding='utf-8') as f:
            f.write(json.dumps({'ts': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'step': '实时页面',
                                'status': status, 'text': text}, ensure_ascii=False) + '\n')
    except Exception:
        pass


def reserved_upstream(urls):
    """The first URL that points at the hub's app / content port or at a live-proxy port, else None."""
    import urllib.parse
    cfg = config.get()
    own = {cfg.app_port, cfg.content_port} | {int(i['live_port']) for i in legacy.load() if i.get('live_port')}
    for u in urls:
        try:
            p = urllib.parse.urlsplit(u)
            port = p.port or (443 if p.scheme == 'https' else 80)
        except ValueError:
            continue
        if port in own:
            return u
    return None


def cmd_live(a):
    if not a.dir:
        sys.exit('live: --dir 是必填（进度目录）')
    d = os.path.abspath(a.dir)
    f = os.path.join(d, 'live.json')
    old = read_json(f) or {}
    if a.stopped:
        j = {**old, 'state': 'stopped', 'updated_at': now()}
    else:
        if not a.upstream:
            sys.exit('live: 需要 --upstream http://127.0.0.1:<port>（或 --stopped）')
        bad = reserved_upstream([a.upstream] + list(a.fallback or []))
        if bad:
            sys.exit(f'live: {bad} 是统筹页或实时代理自己的端口，不能当构建地址（会把统筹页的接口暴露给实时页面）')
        commit, dirty = a.commit, None
        if a.source:
            commit = commit or git_head(a.source)
            try:
                dirty = bool(subprocess.run(['git', '-C', a.source, 'status', '--porcelain', '-uno'], capture_output=True,
                                            text=True, timeout=20).stdout.strip())
            except Exception:
                dirty = None
        j = {'state': 'running', 'upstream': a.upstream.rstrip('/'), 'fallbacks': [x.rstrip('/') for x in (a.fallback or [])],
             'source': os.path.abspath(a.source) if a.source else old.get('source'), 'commit': commit, 'dirty': dirty,
             'command': a.start_cmd, 'pid': a.pid, 'by': a.by, 'note': a.note, 'started_at': now(), 'updated_at': now()}
    ensure_proxy()
    it = next((i for i in legacy.load() if i.get('dir') == d), None)
    stable = f"http://127.0.0.1:{it['live_port']}" if it and it.get('live_port') else None
    j['url'] = stable   # the fixed, framable address; config.json "actual" paths resolve against it
    tmp = f + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(j, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, f)
    if a.stopped:
        append_progress(d, 'DONE', '实时页面已停止（构建者主动停止）')
    else:
        extra = f"，提交 {j['commit']}{'（含未提交改动）' if j.get('dirty') else ''}" if j.get('commit') else ''
        append_progress(d, 'PASS', f"实时页面登记到 {j['upstream']}{extra}；固定地址 {stable or '（目录未登记到统筹页）'}")
    print(stable or 'live.json 已写入，但这个目录没有登记到统筹页：先运行 hub.py register')


def cmd_check(a):
    ensure_proxy()
    it = find(a)
    if not it:
        sys.exit('check: 没有这个登记项')
    st = live_status(it)
    ok = st['state'] in ('up', 'fallback') and st['proxy']
    print(json.dumps({k: v for k, v in st.items() if k != 'live'}, ensure_ascii=False))
    cfg = read_json(os.path.join(it.get('dir') or '/nonexistent', 'config.json')) or {}
    seen = set()
    for v in cfg.get('views', []):
        u = v.get('actual') or ''
        if u.startswith('/') and st.get('url'):
            u = st['url'] + u
        if not u or u in seen:
            continue
        seen.add(u)
        try:
            r = urllib.request.urlopen(urllib.request.Request(u, headers={'Accept': 'text/html'}), timeout=15)
            code, xfo, csp = r.status, r.headers.get('x-frame-options'), r.headers.get('content-security-policy') or ''
        except urllib.error.HTTPError as e:
            code, xfo, csp = e.code, e.headers.get('x-frame-options'), e.headers.get('content-security-policy') or ''
        except Exception as e:
            code, xfo, csp = str(e), None, ''
        blocked = bool(xfo) or ("frame-ancestors" in csp and '127.0.0.1:*' not in csp)
        if code != 200 or blocked:
            ok = False
        print(f"{'OK ' if code == 200 and not blocked else 'BAD'} {code} {'嵌入被拦 ' if blocked else ''}{u}")
    print('结论：' + ('实时页面可用（仍需截图确认页面内容正确）' if ok else '实时页面不可用'))
    sys.exit(0 if ok else 1)
