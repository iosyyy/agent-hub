"""The worktrees page (docs/api-v3.md § I): every linked git worktree of the repos the hub knows, whoever made it,
with its maker, task, size and state, and the clean-up.

Listing. For every known repo (config `repos` plus the main checkout of every workspace directory on the board) the
scan runs `git worktree list --porcelain`. The main checkout is never a row. The scan runs in a background thread;
a request serves the last result with a `scanning` flag and waits at most WAIT_S for a scan that is under way. Sizes
(`du -sk`) are computed by their own workers and cached; a row has `size_kb: null` until its size is known.

Who made it (`maker`), by path: `hub` (a run's recorded worktree, `<repo>/.claude/worktrees/hub-*`, the hub's
workspaces dir), `antigravity` (`<antigravity root>/worktrees/…`), `codex` (`$CODEX_HOME/worktrees/…`), `claude`
(`<repo>/.claude/worktrees/…`, `~/.claude-worktrees/…`), else `other`. A path that says nothing takes the agent of
the session working in it (`maker_by: 'session'`).

State, first match wins:
  in_use     a live session or an active hub run works in it, a process has its cwd inside it, git has it locked,
             or it holds the running hub (its code, data dir or working directory)
  keep       (reason `unchecked`) git could not tell whether it is clean, or the process list could not be read
  dirty      `git status --porcelain` is not empty (untracked files count; ignored files do not)
  unpushed   HEAD has commits reachable from no remote-tracking ref and not from the default branch
  cleanable  its task is done or archived; or it has no task and nothing touched it for KEEP_DAYS days
  keep       (reason `task_open` / `recent`) everything else

Clean-up. Only paths of the current scan are accepted. A dry run re-checks every path and returns what would go
(with sizes) and what is skipped and why. The real run needs `confirm`, re-checks again, then runs
`git worktree remove <path>` (never `--force`) and `git worktree prune`. Branches are never deleted. Nothing here
runs on its own: every removal starts from a request.
"""
from __future__ import annotations

import os
import re
import queue
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from . import runs as R
from .i18n import tr

MAKERS = ('hub', 'claude', 'antigravity', 'codex', 'other')
STATES = ('cleanable', 'dirty', 'unpushed', 'in_use', 'keep')
SOURCE_MAKER = {'desktop': 'claude', 'claude-cli': 'claude', 'codex': 'codex', 'antigravity': 'antigravity'}
KEEP_DAYS = 7
IDLE_DAYS = 30           # untouched this long and nothing uncommitted: can be cleaned up whatever its task says
SCAN_TTL = 60.0          # a listing older than this starts a new scan
SIZE_TTL = 900.0
WAIT_S = 1.5             # the longest a request waits for a scan
LIST_TIMEOUT = 8.0       # `git worktree list` per repo
CHECK_TIMEOUT = 15.0     # `git status` / `git rev-list` per worktree
REMOVE_TIMEOUT = 120.0
DU_TIMEOUT = 180.0
CWD_TIMEOUT = 20.0
MAX_PATHS = 500
SCAN_WORKERS = 8         # worktrees checked at once (git status / rev-list)
SIZE_WORKERS = 4         # `du` at once
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INSTALL_ROOT = '~/.local/share/agent-hub'
ONEOFF_ID = 'i_codex_oneoff'
# Ignored files a build or an install puts back: `git worktree remove` deletes ignored files without a word, so the dry
# run names all the others (.env, notes, a local database).
REBUILT = re.compile(r'^(?:node_modules|\.next.*|\.nuxt|\.turbo|\.swc|\.vite|\.cache|\.parcel-cache|out|dist|build|target|bin|'
                     r'\.gradle|\.kotlin|__pycache__|\.venv|venv|\.(?:pytest|ruff|mypy)_cache|.*\.egg-info|coverage|'
                     r'test-results|playwright-report|\.DS_Store|next-env\.d\.ts|install-state\.gz|\.pnp\.c?js|.*\.tsbuildinfo|.*\.py[co])$')
LOCAL_SHOWN = 8


class WorktreeError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def _cfg():
    from .board import load_config
    return load_config()


def _store(cfg):
    from .dispatch import _store as st
    return st(cfg)


def _key(cfg):
    """The cache key of a hub: its database path (no connection is opened for it)."""
    from .discover import _util as U
    return os.path.join(U.data_dir(cfg), 'hub.db')


def _real(p):
    return os.path.realpath(os.path.expanduser(p))


def _under(p, root):
    return p == root or p.startswith(root.rstrip(os.sep) + os.sep)


def _git(args, cwd, timeout):
    env = dict(os.environ, GIT_OPTIONAL_LOCKS='0', GIT_TERMINAL_PROMPT='0', LC_ALL='C')
    try:
        return subprocess.run(['git', '-C', cwd] + list(args), capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL, env=env)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(args, 124, '', 'timeout')
    except Exception as e:
        return subprocess.CompletedProcess(args, 127, '', str(e))


def _last_line(r):
    return ((r.stderr or r.stdout or '').strip().splitlines()[-1:] or [''])[0][:200]


# ---------------------------------------------------------------- repos

def _git_file(p):
    """(admin dir, common dir) named by a linked worktree's `.git` file; (None, None) when it is not one."""
    try:
        with open(os.path.join(p, '.git'), encoding='utf-8', errors='replace') as fh:
            line = fh.readline().strip()
    except OSError:
        return None, None
    if not line.startswith('gitdir:'):
        return None, None
    admin = line[len('gitdir:'):].strip()
    if not os.path.isabs(admin):
        admin = os.path.normpath(os.path.join(p, admin))
    try:
        with open(os.path.join(admin, 'commondir'), encoding='utf-8', errors='replace') as fh:
            common = fh.read().strip()
    except OSError:
        return admin, None
    if not os.path.isabs(common):
        common = os.path.normpath(os.path.join(admin, common))
    return admin, common


def main_checkout(d):
    """The main checkout of the repo a directory is in, read from the files (no git process). None outside a repo,
    in a bare repo and in a submodule."""
    p = _real(d)
    while True:
        g = os.path.join(p, '.git')
        if os.path.isdir(g):
            return p
        if os.path.isfile(g):
            common = _git_file(p)[1]
            if common and os.path.basename(common.rstrip(os.sep)) == '.git':
                return os.path.realpath(os.path.dirname(common.rstrip(os.sep)))
            return None
        up = os.path.dirname(p)
        if up == p:
            return None
        p = up


_mains = {}          # directory -> its main checkout (a directory does not move to another repo)


def _main_cached(d):
    if d not in _mains:
        _mains[d] = main_checkout(d) if os.path.isdir(d) else None
    return _mains[d]


def _ws_dirs(w):
    run = w.get('run') if isinstance(w.get('run'), dict) else {}
    out = []
    for d in [w.get('worktree'), w.get('cwd'), run.get('worktree')] + list(w.get('dirs') or []):
        if isinstance(d, str) and d and os.path.isabs(os.path.expanduser(d)):
            out.append(os.path.expanduser(d))
    return out


def known_repos(config_paths, board):
    """{main checkout (real path): name} for the config repos and the repos of every workspace on the board."""
    out = {}
    for key, p in sorted((config_paths or {}).items()):
        if p and os.path.isdir(os.path.expanduser(p)):
            out.setdefault(_main_cached(_real(p)) or _real(p), key)
    for i in (board or {}).get('issues') or []:
        for w in i.get('workspaces') or []:
            for d in _ws_dirs(w):
                m = _main_cached(d)
                if m and os.path.isdir(m):
                    out.setdefault(m, os.path.basename(m))
    return out


def git_worktrees(repo):
    """Linked worktrees of a main checkout: [{path, head, branch, locked}] (the main checkout, bare entries and
    entries whose directory is gone are left out). None when git did not answer."""
    r = _git(['worktree', 'list', '--porcelain'], repo, LIST_TIMEOUT)
    if r.returncode != 0:
        return None
    entries, cur = [], {}
    for line in (r.stdout or '').splitlines() + ['']:
        if not line.strip():
            if cur.get('worktree'):
                entries.append(cur)
            cur = {}
            continue
        k, _, v = line.partition(' ')
        cur[k] = v or True
    main, out = _real(repo), []
    for n, e in enumerate(entries):
        path = e['worktree']
        if n == 0 or e.get('bare') or _real(path) == main or not os.path.isdir(path):
            continue
        branch = e['branch'].replace('refs/heads/', '', 1) if isinstance(e.get('branch'), str) else ''
        out.append({'path': path, 'head': e.get('HEAD') if isinstance(e.get('HEAD'), str) else '',
                    'branch': branch, 'locked': bool(e.get('locked'))})
    return out


def default_ref(repo):
    """The local default branch as a full ref: origin/HEAD's branch, else init.defaultBranch, main, master."""
    names = []
    r = _git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], repo, LIST_TIMEOUT)
    if r.returncode == 0 and '/' in r.stdout.strip():
        names.append(r.stdout.strip().split('/', 1)[1])
    r = _git(['config', '--get', 'init.defaultBranch'], repo, LIST_TIMEOUT)
    if r.returncode == 0 and r.stdout.strip():
        names.append(r.stdout.strip())
    for name in names + ['main', 'master']:
        ref = 'refs/heads/' + name
        if _git(['show-ref', '--verify', '--quiet', ref], repo, LIST_TIMEOUT).returncode == 0:
            return ref
    return None


# ---------------------------------------------------------------- who made it

def workspaces_dir(cfg):
    from .workspace_ops import workspaces_dir as wd
    return wd(cfg)


def _maker_roots(cfg):
    from .discover import antigravity as AG
    codex_home = os.environ.get('CODEX_HOME') or '~/.codex'
    return {'antigravity': [_real(AG.worktrees_dir(cfg))],
            'codex': [_real(os.path.join(codex_home, 'worktrees'))],
            'claude': [_real('~/.claude-worktrees'), _real('~/.claude/worktrees')],
            'hub': [_real(workspaces_dir(cfg))]}


def maker_by_path(path, repo, roots, hub_paths=()):
    """'hub' | 'claude' | 'antigravity' | 'codex' | 'other' from where the worktree is."""
    p = _real(path)
    local = os.path.join(_real(repo), '.claude', 'worktrees')
    if p in hub_paths or any(_under(p, r) and p != r for r in roots['hub']):
        return 'hub'
    if _under(p, local) and os.path.basename(p).startswith('hub-'):
        return 'hub'
    for who in ('antigravity', 'codex'):
        if any(_under(p, r) and p != r for r in roots[who]):
            return who
    if (_under(p, local) and p != local) or any(_under(p, r) and p != r for r in roots['claude']):
        return 'claude'
    return 'other'


# ---------------------------------------------------------------- in use

def process_cwds():
    """[(pid, parent pid, command, cwd)] of the processes this user can see: /proc on Linux, lsof elsewhere.
    None when the list could not be read (this process itself must be in it), so the caller can refuse to guess."""
    out = []
    if sys.platform.startswith('linux') and os.path.isdir('/proc'):
        for name in os.listdir('/proc'):
            if not name.isdigit():
                continue
            try:
                cwd = os.readlink(f'/proc/{name}/cwd')
                with open(f'/proc/{name}/stat', encoding='utf-8', errors='replace') as fh:
                    stat = fh.read()
                cmd = stat[stat.index('(') + 1:stat.rindex(')')]
                ppid = int(stat[stat.rindex(')') + 2:].split()[1])
            except (OSError, ValueError):
                continue
            out.append((int(name), ppid, cmd, cwd))
    else:
        try:
            lsof = shutil.which('lsof') or '/usr/sbin/lsof'
            r = subprocess.run([lsof, '-w', '-a', '-d', 'cwd', '-F', 'pRcn'], capture_output=True, text=True,
                               timeout=CWD_TIMEOUT, stdin=subprocess.DEVNULL)
        except Exception:
            return None
        pid = ppid = 0
        cmd = ''
        for line in (r.stdout or '').splitlines():
            tag, val = line[:1], line[1:]
            if tag == 'p':
                pid, ppid, cmd = int(val) if val.isdigit() else 0, 0, ''
            elif tag == 'R':
                ppid = int(val) if val.isdigit() else 0
            elif tag == 'c':
                cmd = val
            elif tag == 'n' and pid:
                out.append((pid, ppid, cmd, val))
    return out if any(p[0] == os.getpid() for p in out) else None


def _busy_dirs(cwds=None):
    """Real cwds of running processes, without this process's own git / du helpers. None when unknown."""
    if cwds is None:
        cwds = process_cwds()
    if cwds is None:
        return None
    me = os.getpid()
    out = set()
    for _pid, ppid, cmd, cwd in cwds:
        if ppid == me and os.path.basename(cmd) in ('git', 'du', 'lsof'):
            continue
        if cwd and os.path.isabs(cwd):
            out.add(os.path.realpath(cwd))
    return out


def protected_reason(path, repo, cfg):
    """Why a path may never be removed: 'main' (the repo's main checkout) or 'hub' (it holds the running hub's code,
    data dir or working directory, or sits in the hub's install or data dir). None otherwise."""
    from .discover import _util as U
    p = _real(path)
    if p == _real(repo):
        return 'main'
    data = _real(U.data_dir(cfg))
    for d in (ROOT, data, os.getcwd()):
        if _under(_real(d), p):
            return 'hub'
    if _under(p, data):
        return 'hub'
    if _under(p, _real(INSTALL_ROOT)) and not _under(p, _real(workspaces_dir(cfg))):
        return 'hub'
    return None


# ---------------------------------------------------------------- rows

def task_label(i):
    """SPACE-seq, else the ticket key, else the hub's own #num ('' for a card that is not a stored task)."""
    if i.get('space') and i.get('seq') is not None:
        return f"{i['space']}-{i['seq']}"
    key = i.get('key') or ''
    if key and key != '\u2014':
        return key
    return f"#{i['num']}" if i.get('num') else ''


def _context(cfg, runs, board, tracked=(), cwds=None):
    hub_paths, active, preparing, run_issue = {}, set(), {}, {}
    for run in runs or []:
        if run.get('deleted_at'):
            continue
        reps = run.get('repos') or [{'worktree': run.get('worktree')}]
        for e in reps:
            if e.get('worktree'):
                p = _real(e['worktree'])
                hub_paths[p] = run
                if run.get('state') in R.ACTIVE:
                    active.add(p)
        if run.get('state') in ('queued', 'starting') and run.get('slug'):
            preparing[run['slug']] = run         # may be between `git worktree add` and recording it
    issues, sessions = {}, []
    for i in (board or {}).get('issues') or []:
        iid = i.get('id') if i.get('id') != ONEOFF_ID else None      # the folded one-off card is not a task
        if iid:
            issues[iid] = i
        for w in i.get('workspaces') or []:
            for d in _ws_dirs(w):
                sessions.append((os.path.realpath(d), iid, w))
    busy = _busy_dirs(cwds)                      # None: the process list could not be read
    for p in tracked or []:
        if p.get('cwd') and busy is not None:
            busy.add(_real(p['cwd']))
    return {'cfg': cfg, 'roots': _maker_roots(cfg), 'hub_paths': hub_paths, 'active': active, 'preparing': preparing,
            'issues': issues, 'sessions': sessions, 'busy': busy, 'defaults': {}, 'lock': threading.Lock()}


def _preparing_owner(ctx, path):
    base = os.path.basename(path.rstrip('/'))
    if base.startswith('hub-') and base[4:] in ctx['preparing']:
        return ctx['preparing'][base[4:]]
    parent = os.path.dirname(_real(path))
    if os.path.dirname(parent) == _real(workspaces_dir(ctx['cfg'])):
        return ctx['preparing'].get(os.path.basename(parent))
    return None


def _default_ref(ctx, repo):
    with ctx['lock']:
        if repo in ctx['defaults']:
            return ctx['defaults'][repo]
    ref = default_ref(repo)
    with ctx['lock']:
        ctx['defaults'][repo] = ref
    return ref


def short_path(path, repo):
    """The path as the page shows it: `<repo folder>/…` inside the repo, relative to the repo's parent for a sibling
    directory, `~/…` under the home directory, else as it is."""
    p, home = os.path.abspath(path), os.path.expanduser('~')
    for base in (repo, _real(repo)):
        if _under(p, base) and p != base:
            return os.path.basename(base) + p[len(base):]
    for base in (os.path.dirname(repo), os.path.dirname(_real(repo))):
        if base not in ('/', home) and _under(p, base) and p != base:
            return p[len(base.rstrip(os.sep)) + 1:]
    if _under(p, home) and p != home:
        return '~' + p[len(home):]
    return p


def last_touched(path):
    """The newest of the worktree directory, its HEAD and its reflog (git's own admin files, not the index)."""
    admin = _git_file(path)[0]
    files = [path] + ([os.path.join(admin, 'HEAD'), os.path.join(admin, 'logs', 'HEAD')] if admin else [])
    times = []
    for f in files:
        try:
            times.append(os.path.getmtime(f))
        except OSError:
            pass
    return max(times) if times else 0.0


def check_git(path, ref):
    """{checked, dirty, unpushed, note}: uncommitted paths and commits that exist nowhere else. checked False when
    git could not tell (the row is then never cleanable)."""
    st = _git(['status', '--porcelain'], path, CHECK_TIMEOUT)
    if st.returncode != 0:
        return {'checked': False, 'dirty': None, 'unpushed': None, 'note': _last_line(st)}
    dirty = len([x for x in st.stdout.splitlines() if x.strip()])
    rl = _git(['rev-list', '--count', 'HEAD', '--not', '--remotes'] + ([ref] if ref else []), path, CHECK_TIMEOUT)
    try:
        unpushed = int(rl.stdout.strip()) if rl.returncode == 0 else None
    except ValueError:
        unpushed = None
    if unpushed is None:
        return {'checked': False, 'dirty': dirty, 'unpushed': None, 'note': _last_line(rl)}
    return {'checked': True, 'dirty': dirty, 'unpushed': unpushed, 'note': ''}


def local_files(path):
    """(names, count) of ignored files and folders a clean-up would delete for good, without what a build puts back;
    (None, 0) when git could not tell."""
    r = _git(['status', '--porcelain', '-z', '--ignored=matching'], path, CHECK_TIMEOUT)
    if r.returncode != 0:
        return None, 0
    found = [x[3:] for x in r.stdout.split('\0') if x.startswith('!! ')]
    names = [x for x in found if not any(REBUILT.match(s) for s in x.rstrip('/').split('/'))]
    return names[:LOCAL_SHOWN], len(names)


def decide(f, now):
    """(state, reason) from a row's facts."""
    if f.get('protected'):
        return 'in_use', 'hub'
    if f.get('live'):
        return 'in_use', 'session'
    if f.get('proc'):
        return 'in_use', 'process'
    if f.get('locked'):
        return 'in_use', 'locked'
    if not f.get('checked'):
        return 'keep', 'unchecked'
    if f.get('dirty'):
        return 'dirty', ''
    # Long unused: nothing is lost with the folder. Commits that were never pushed stay on the local branch, which a
    # clean-up keeps; without a branch (detached HEAD) nothing would hold them, so those stay.
    idle = now - (f.get('touched_at') or now) >= IDLE_DAYS * 86400
    if f.get('unpushed'):
        return ('cleanable', 'idle') if idle and f.get('branch') else ('unpushed', '')
    if f.get('issue_id'):
        if f.get('task_done'):
            return 'cleanable', ''
        return ('cleanable', 'idle') if idle else ('keep', 'task_open')
    if now - (f.get('touched_at') or now) >= KEEP_DAYS * 86400:
        return 'cleanable', ''
    return 'keep', 'recent'


def _row(ctx, repo, name, e, now):
    path = e['path']
    p = _real(path)
    hits = [(iid, w) for d, iid, w in ctx['sessions'] if _under(d, p)]
    run = ctx['hub_paths'].get(p) or _preparing_owner(ctx, path)
    hits.sort(key=lambda h: (not h[1].get('live'), -(h[1].get('last_at') or 0)))
    ids = list(dict.fromkeys(iid for iid, _ in hits if iid))
    if run and run.get('issue_id') in ctx['issues'] and run['issue_id'] not in ids:
        ids.append(run['issue_id'])
    lead = ctx['issues'].get(ids[0]) if ids else None
    maker = maker_by_path(path, repo, ctx['roots'], ctx['hub_paths'])
    by = 'path'
    if maker == 'other' and hits and SOURCE_MAKER.get(hits[0][1].get('source')):
        maker, by = SOURCE_MAKER[hits[0][1]['source']], 'session'
    git = check_git(path, _default_ref(ctx, repo))
    if ctx['busy'] is None and git['checked']:   # nobody can say whether a process sits in it: never cleanable
        git = dict(git, checked=False, note='process list unavailable')
    facts = {
        'protected': protected_reason(path, repo, ctx['cfg']),
        'live': any(w.get('live') or w.get('state') in ('running', 'waiting') for _, w in hits)
        or p in ctx['active'] or bool(run and run.get('state') in R.ACTIVE),
        'proc': any(_under(d, p) for d in ctx['busy'] or ()),
        'locked': e.get('locked'),
        'checked': git['checked'], 'dirty': git['dirty'], 'unpushed': git['unpushed'],
        'issue_id': lead['id'] if lead else None,
        'task_done': bool(ids) and all(ctx['issues'][i].get('column') == 'done' or ctx['issues'][i].get('archived')
                                       for i in ids),
        'branch': e.get('branch') or '', 'touched_at': last_touched(path),
    }
    state, reason = decide(facts, now)
    return {'path': path, 'short': short_path(path, repo), 'repo': name, 'repo_path': repo,
            'branch': e.get('branch') or '', 'head': e.get('head') or '', 'maker': maker, 'maker_by': by,
            'issue_id': facts['issue_id'], 'task': task_label(lead) if lead else '',
            'task_title': (lead.get('title') or '') if lead else '', 'task_done': facts['task_done'],
            'wid': hits[0][1].get('id') if hits else (R.workspace_id(run['id']) if run else None),
            'run_id': run['id'] if run else None, 'state': state, 'reason': reason,
            'dirty': git['dirty'], 'unpushed': git['unpushed'], 'note': git['note'],
            'touched_at': facts['touched_at'], 'size_kb': None, 'size_pending': False}


def scan_with(cfg, config_paths, runs, board, tracked=(), now=None, cwds=None, only=None, failed=None):
    """The rows, from plain inputs (config repo paths, run rows, the board, tracked process rows). `only`: (real
    path, repo) pairs to look at (a re-check before a clean-up); None = all. Rows of a repo git did not answer for
    are absent; its path is appended to `failed` when a list is given."""
    now = now or time.time()
    ctx = _context(cfg, runs, board, tracked, cwds)
    jobs = []
    for repo, name in sorted(known_repos(config_paths, board).items(), key=lambda kv: (kv[1], kv[0])):
        if only is not None and not any(r == repo for _, r in only):
            continue
        listed = git_worktrees(repo)
        if listed is None and failed is not None:
            failed.append(repo)
        for e in listed or []:
            if only is None or (_real(e['path']), repo) in only:
                jobs.append((repo, name, e))
    with ThreadPoolExecutor(max_workers=SCAN_WORKERS) as ex:
        rows = list(ex.map(lambda j: _row(ctx, j[0], j[1], j[2], now), jobs))
    rows.sort(key=lambda r: (r['repo'], r['path']))
    return rows


def scan(cfg, store, board, now=None, only=None, failed=None):
    from .dispatch import repo_paths
    return scan_with(cfg, repo_paths(cfg, store), R.all_runs(store), board,
                     tracked=R.processes(store, states=('running',)), now=now, only=only, failed=failed)


# ---------------------------------------------------------------- sizes

_sizes = {}              # real path -> (kb or None, measured at)
_size_wanted = set()
_size_q = queue.Queue()
_size_lock = threading.Lock()
_size_workers = []


def du_kb(path, timeout=DU_TIMEOUT):
    try:
        r = subprocess.run(['du', '-sk', path], capture_output=True, text=True, timeout=timeout,
                           stdin=subprocess.DEVNULL)
        return int(r.stdout.split()[0]) if r.stdout.split() else None     # du exits 1 on an unreadable file
    except Exception:
        return None


def _size_loop():
    while True:
        p = _size_q.get()
        kb = du_kb(p) if os.path.isdir(p) else None
        with _size_lock:
            _sizes[p] = (kb, time.time())
            _size_wanted.discard(p)


def want_sizes(paths, force=False):
    """Queues `du` for the paths with no fresh size (all of them with force)."""
    now = time.time()
    with _size_lock:
        for path in paths:
            p = _real(path)
            have = _sizes.get(p)
            if p in _size_wanted or (have and not force and now - have[1] < SIZE_TTL):
                continue
            _size_wanted.add(p)
            _size_q.put(p)
        while len(_size_workers) < SIZE_WORKERS:
            t = threading.Thread(target=_size_loop, name='worktree-sizes', daemon=True)
            _size_workers.append(t)
            t.start()


def with_sizes(rows):
    out = []
    with _size_lock:
        for r in rows:
            p = _real(r['path'])
            have = _sizes.get(p)
            out.append(dict(r, size_kb=have[0] if have else None, size_pending=p in _size_wanted or not have))
    return out


def size_now(path):
    """The cached size, measured here when there is none yet (clean-up dry run)."""
    p = _real(path)
    with _size_lock:
        have = _sizes.get(p)
    if have and have[0] is not None:
        return have[0]
    kb = du_kb(p, timeout=60)
    with _size_lock:
        _sizes[p] = (kb, time.time())
    return kb


# ---------------------------------------------------------------- the cached listing

_caches = {}             # store path -> {'rows', 'at', 'scanning', 'took_ms', 'error'}
_cv = threading.Condition()


def _cache(key):
    c = _caches.get(key)
    if c is None:
        c = _caches[key] = {'rows': None, 'at': 0.0, 'scanning': False, 'took_ms': None, 'error': ''}
    return c


def reset():             # tests
    with _cv:
        _caches.clear()
    with _size_lock:
        _sizes.clear()
    _mains.clear()


def _board(board):
    if board is None:
        from .server.writes import get_board
        board = get_board
    return board() if callable(board) else board


def _scan_job(cfg, key, board):
    t0 = time.time()
    rows, err, failed = None, '', []
    try:
        rows = scan(cfg, _store(cfg), _board(board), failed=failed)
        want_sizes([r['path'] for r in rows])
        if failed:
            err = tr('git did not answer in {n} of the repos; their worktrees are missing here', n=len(failed))
    except Exception as e:                     # a failed scan keeps the last rows and says why
        err = f'{type(e).__name__}: {e}'[:200]
    finally:
        try:
            _store(cfg).close()                # this thread's connections
            from .server import writes
            writes.close_thread()
        except Exception:
            pass
        with _cv:
            c = _cache(key)
            if rows is not None:
                c['rows'] = rows
            c.update(at=time.time(), scanning=False, took_ms=int((time.time() - t0) * 1000), error=err)
            _cv.notify_all()


def listing(cfg=None, refresh=False, wait=WAIT_S, board=None):
    """{worktrees, scanning, scanned_at, took_ms, sizes_pending, error}. Starts a scan when there is none, the last
    one is older than SCAN_TTL, or refresh is set; waits at most `wait` seconds for it and serves what is there.
    A size is measured again once it is older than SIZE_TTL."""
    cfg = cfg or _cfg()
    key = _key(cfg)
    with _cv:
        c = _cache(key)
        if not c['scanning'] and (refresh or c['rows'] is None or time.time() - c['at'] > SCAN_TTL):
            c['scanning'] = True
            threading.Thread(target=_scan_job, args=(cfg, key, board), name='worktree-scan',
                             daemon=True).start()
        if wait:
            _cv.wait_for(lambda: not c['scanning'], timeout=wait)
        rows = with_sizes(c['rows'] or [])
        return {'worktrees': rows, 'scanning': c['scanning'], 'scanned_at': c['at'] or None,
                'took_ms': c['took_ms'], 'sizes_pending': sum(1 for r in rows if r['size_pending']),
                'error': c['error']}


def _listed(cfg, paths):
    """The rows of the current scan the request names, in the request's order. Any other path is refused."""
    if not isinstance(paths, list) or not paths or not all(isinstance(p, str) and p for p in paths):
        raise WorktreeError(tr('paths must be a list of worktree paths'))
    if len(paths) > MAX_PATHS:
        raise WorktreeError(tr('Too many paths (at most {n})', n=MAX_PATHS))
    with _cv:
        rows = _cache(_key(cfg))['rows']
    if rows is None:
        raise WorktreeError(tr('Load the worktree list first'), 409)
    by_path = {r['path']: r for r in rows}
    out = []
    for p in dict.fromkeys(paths):
        if p not in by_path:
            raise WorktreeError(tr('Not a worktree in the current list: {p}', p=p[:300]))
        out.append(by_path[p])
    return out


# ---------------------------------------------------------------- open, clean up

def open_in(path, app, cfg=None):
    """Opens a listed worktree in the editor / terminal / Finder (the same commands as a workspace's open)."""
    from . import workspace_ops as WO
    cfg = cfg or _cfg()
    row = _listed(cfg, [path])[0]
    if not os.path.isdir(row['path']):
        raise WorktreeError(tr('The worktree is gone'), 404)
    try:
        argv = WO.open_argv(cfg, app, row['path'])
        r = subprocess.run(argv, capture_output=True, text=True, timeout=20, stdin=subprocess.DEVNULL)
    except WO.WorkspaceError as e:
        raise WorktreeError(e.message, e.status)
    except Exception as e:
        raise WorktreeError(tr('Cannot open: {v0}: {e}', v0=type(e).__name__, e=e), 500)
    if r.returncode != 0:
        raise WorktreeError(tr('Cannot open (exit code {returncode}): {v1}', returncode=r.returncode,
                               v1=_last_line(r)), 500)
    return {'opened': app, 'dir': row['path'], 'argv': argv}


def _recheck(cfg, store, board, listed):
    """{listed path: fresh row or None (no longer a worktree)}: the same checks as the scan, run now."""
    only = {(_real(r['path']), r['repo_path']) for r in listed}
    fresh = {_real(r['path']): r for r in scan(cfg, store, board, only=only)}
    return {r['path']: fresh.get(_real(r['path'])) for r in listed}


def _skip(row, why, note=''):
    return dict(row, why=why, note=note or row.get('note') or '')


def _sorted_out(cfg, old, row):
    """(row to remove, None) or (None, skipped row) for a listed row and its fresh re-check."""
    if row is None:
        return None, _skip(old, 'gone')
    if protected_reason(row['path'], row['repo_path'], cfg) or not os.path.isabs(row['path']):
        return None, _skip(row, 'in_use')
    if row['state'] != 'cleanable':
        return None, _skip(row, row['state'])
    return row, None


def cleanup(paths, dry_run=True, confirm=False, cfg=None, board=None):
    """Dry run: {would_remove, skipped, freed_kb} for the named paths, nothing touched; each row to remove
    names the ignored files that go with it (local, local_count). Real run (needs confirm):
    each path is checked again right before its turn and only a cleanable one is removed with `git worktree
    remove` (no --force), then `git worktree prune`. Branches stay.
    skipped[].why: gone | in_use | dirty | unpushed | keep | failed."""
    cfg = cfg or _cfg()
    listed = _listed(cfg, paths)
    if not dry_run and not confirm:
        raise WorktreeError(tr('Cleaning up needs confirmation (confirm: true)'))
    store = _store(cfg)
    go, skipped, removed, repos = [], [], [], set()
    try:
        if dry_run:
            fresh = _recheck(cfg, store, _board(board), listed)
            for old in listed:
                row, skip = _sorted_out(cfg, old, fresh[old['path']])
                (go if row else skipped).append(row or skip)
            with ThreadPoolExecutor(max_workers=SIZE_WORKERS) as ex:
                local = list(ex.map(lambda r: local_files(r['path']), go))
                sizes = list(ex.map(lambda r: size_now(r['path']), go))
            go = [dict(r, size_kb=kb, size_pending=False, local=names, local_count=n)
                  for r, kb, (names, n) in zip(go, sizes, local)]
            return {'dry_run': True, 'would_remove': go, 'removed': [], 'skipped': with_sizes(skipped),
                    'freed_kb': sum(r['size_kb'] or 0 for r in go)}
        for old in listed:                             # one at a time: the check is never older than its removal
            row, skip = _sorted_out(cfg, old, _recheck(cfg, store, _board(board), [old])[old['path']])
            if skip:
                skipped.append(skip)
                continue
            kb = size_now(row['path'])
            r = _git(['worktree', 'remove', row['path']], row['repo_path'], REMOVE_TIMEOUT)
            if r.returncode != 0:
                skipped.append(_skip(row, 'failed', _last_line(r)))
                continue
            repos.add(row['repo_path'])
            removed.append(dict(row, size_kb=kb, size_pending=False))
        for repo in sorted(repos):
            _git(['worktree', 'prune'], repo, LIST_TIMEOUT)
    finally:
        store.close()                                  # this thread's connection (a request thread ends here)
    gone = {r['path'] for r in removed}
    with _cv:
        c = _cache(_key(cfg))
        if c['rows'] is not None:
            c['rows'] = [r for r in c['rows'] if r['path'] not in gone]
        c['at'] = 0.0                                  # the next listing scans again
    return {'dry_run': False, 'would_remove': [], 'removed': removed, 'skipped': with_sizes(skipped),
            'freed_kb': sum(r['size_kb'] or 0 for r in removed)}
