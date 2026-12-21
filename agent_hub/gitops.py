"""Git and GitHub operations for one workspace directory (docs/api-v3.md § G).

Every git command is `git -C <dir> <args…>` from an argument list (no shell), with a timeout, stdin closed and
GIT_TERMINAL_PROMPT=0 so nothing ever waits for a password. `gh` runs the same way with cwd=<dir>. Push and PR
calls happen only when the user clicks (the routes call them); nothing here force-pushes or merges.

Errors are GitOpError(status, '<message>'); the routes turn them into WriteError.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time

from .i18n import punct, tr

READ_TIMEOUT = 20
WRITE_TIMEOUT = 120
NET_TIMEOUT = 90
GH_TIMEOUT = 30
MAX_DIFF_BYTES = 2 * 1024 * 1024
MAX_DIFF_LINES = 20000
COUNT_MAX_BYTES = 256 * 1024     # untracked files above this are listed without a line count (adds: null)
PR_TTL = 30.0
BINARY_SNIFF = 8000


class GitOpError(Exception):
    def __init__(self, status, msg):
        super().__init__(msg)
        self.status = status
        self.msg = msg


# ---------------------------------------------------------------- running git / gh

def _env():
    env = dict(os.environ)
    env.update(GIT_TERMINAL_PROMPT='0', GIT_EDITOR='true', GIT_SEQUENCE_EDITOR='true', GIT_MERGE_AUTOEDIT='no',
               GIT_LITERAL_PATHSPECS='1', GH_PROMPT_DISABLED='1', GH_NO_UPDATE_NOTIFIER='1', LC_ALL='C')
    env.pop('GIT_DIR', None)
    env.pop('GIT_WORK_TREE', None)
    return env


def _killpg(p):
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def _run(argv, cwd=None, timeout=None, text=True, input=None):
    """subprocess.run in its own process group: on timeout the whole group is killed (hook grandchildren
    included), then TimeoutExpired is raised."""
    p = subprocess.Popen(argv, cwd=cwd, env=_env(), start_new_session=True, text=text,
                         errors='replace' if text else None, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         stdin=subprocess.PIPE if input is not None else subprocess.DEVNULL)
    try:
        out, err = p.communicate(input=input, timeout=timeout)
    except subprocess.TimeoutExpired:
        _killpg(p)
        try:
            p.communicate(timeout=5)
        except subprocess.TimeoutExpired:      # a grandchild left the group and still holds the pipes
            for f in (p.stdout, p.stderr):
                try:
                    f.close()
                except OSError:
                    pass
        raise
    return subprocess.CompletedProcess(argv, p.returncode, out, err)


def git(d, *args, timeout=None, text=True, input=None):
    """Never raises: a timeout comes back with returncode -9 and `timed_out` set (see _must)."""
    timeout = READ_TIMEOUT if timeout is None else timeout
    try:
        return _run(['git', '-C', d, *args], timeout=timeout, text=text, input=input)
    except subprocess.TimeoutExpired:
        r = subprocess.CompletedProcess(args, -9, '' if text else b'', tr('timed out') if text else b'timeout')
        r.timed_out = True
        return r
    except OSError as e:
        return subprocess.CompletedProcess(args, 127, '' if text else b'', str(e) if text else str(e).encode())


def _must(r, what):
    """A read whose result decides something: a timeout is 504, a failure 502 — never an empty "clean" answer."""
    if getattr(r, 'timed_out', False):
        raise GitOpError(504, tr('git timed out: {what}', what=what))
    if r.returncode != 0:
        raise GitOpError(502, tr('git {what} failed: {v1}', what=what, v1=_last_err(r)))
    return r


def _ok(r):
    return r.returncode == 0


def _out(r):
    return (r.stdout or '').strip()


def _last_err(r, n=300):
    se, so = r.stderr or '', r.stdout or ''
    se = se.decode('utf-8', 'replace') if isinstance(se, bytes) else se
    so = so.decode('utf-8', 'replace') if isinstance(so, bytes) else so
    lines = [x for x in (se + '\n' + so).strip().splitlines() if x.strip()]
    return (lines[-1] if lines else '').strip()[:n]


def gh_bin():
    found = shutil.which('gh')
    if found:
        return found
    for p in ('/opt/homebrew/bin/gh', '/usr/local/bin/gh'):
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


def gh(d, *args, timeout=GH_TIMEOUT, input=None):
    b = gh_bin()
    if not b:
        raise GitOpError(501, tr('gh (GitHub CLI) is not installed on this computer, so PRs cannot be handled'))
    try:
        return _run([b, *args], cwd=d, timeout=timeout, input=input)
    except subprocess.TimeoutExpired:
        raise GitOpError(504, tr('gh did not answer in time'))
    except OSError as e:
        raise GitOpError(500, tr('gh failed to start: {e}', e=e))


# ---------------------------------------------------------------- per-directory write lock

_locks = {}
_locks_guard = threading.Lock()


class busy:
    """`with busy(key):` — one write per directory (or other key) at a time; a second request gets 409 instead of
    waiting. Re-entrant in the same thread, so a route can hold it across several steps that take it again."""

    def __init__(self, key, msg=None):
        self.msg = msg or tr('Another git operation is running in this workspace; try again shortly')
        with _locks_guard:
            self.lock = _locks.setdefault(key, threading.RLock())

    def __enter__(self):
        if not self.lock.acquire(blocking=False):
            raise GitOpError(409, self.msg)
        return self

    def __exit__(self, *a):
        self.lock.release()


# ---------------------------------------------------------------- repo, branch, base

def repo_root(path):
    """Top level of the checkout `path` is in; 400 when it is not inside a git checkout."""
    if not path or not isinstance(path, str) or not os.path.isdir(path):
        raise GitOpError(400, tr("This workspace's directory does not exist or is not in a git repo"))
    r = git(path, 'rev-parse', '--show-toplevel')
    top = _out(r)
    if not _ok(r) or not top:
        raise GitOpError(400, tr("This workspace's directory is not in a git repo"))
    return os.path.realpath(top)


def repo_name(d):
    """Name of the main checkout (a linked worktree resolves to the repo it belongs to)."""
    common = _out(git(d, 'rev-parse', '--path-format=absolute', '--git-common-dir'))
    if common and os.path.basename(common.rstrip('/')) == '.git':
        return os.path.basename(os.path.dirname(common.rstrip('/')))
    if common.endswith('.git'):
        return os.path.basename(common)[:-4]
    return os.path.basename(d.rstrip('/'))


def current_branch(d):
    r = git(d, 'symbolic-ref', '--quiet', '--short', 'HEAD')
    return _out(r) if _ok(r) else None


def has_remote(d):
    return _ok(git(d, 'remote', 'get-url', 'origin'))


def _ref_exists(d, ref):
    return _ok(git(d, 'rev-parse', '--verify', '--quiet', ref + '^{commit}'))


def default_branch(d):
    r = git(d, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')
    if _ok(r) and _out(r).startswith('origin/'):
        return _out(r)[len('origin/'):]
    for b in ('main', 'master', 'dev'):
        if _ref_exists(d, f'refs/remotes/origin/{b}') or _ref_exists(d, f'refs/heads/{b}'):
            return b
    return None


def _base_ref(d, name):
    if _ref_exists(d, f'refs/remotes/origin/{name}'):
        return f'origin/{name}'
    if _ref_exists(d, f'refs/heads/{name}'):
        return name
    return None


def _norm_base(name):
    name = (name or '').strip()
    return name[len('origin/'):] if name.startswith('origin/') else name


def valid_branch_name(d, name):
    if not name or name.startswith('-') or len(name) > 200:
        return False
    return _ok(git(d, 'check-ref-format', '--branch', name))


def check_target(d, base):
    """A user-chosen target branch -> (name, ref). 400 when the name is malformed or no such branch exists."""
    name = _norm_base(base if isinstance(base, str) else '')
    if not valid_branch_name(d, name):
        raise GitOpError(400, tr('Invalid branch name: {base}', base=base))
    ref = _base_ref(d, name)
    if not ref:
        raise GitOpError(400, tr('Target branch {name} not found (neither locally nor on origin)', name=name))
    return name, ref


def resolve_base(d, stored=None):
    """(base name, ref to compare against): the stored target when it still exists, else origin's default branch."""
    for cand in (_norm_base(stored) if stored else None, default_branch(d)):
        if cand:
            ref = _base_ref(d, cand)
            if ref:
                return cand, ref
    raise GitOpError(400, tr('No target branch found (no origin default branch, main or master)'))


def merge_base(d, ref):
    r = git(d, 'merge-base', ref, 'HEAD')
    if getattr(r, 'timed_out', False):
        raise GitOpError(504, tr('git timed out: merge-base'))
    if not _ok(r):
        raise GitOpError(400, tr('{ref} has no common ancestor with the current branch', ref=ref))
    return _out(r)


# ---------------------------------------------------------------- status

def _git_dir(d):
    return _out(_must(git(d, 'rev-parse', '--absolute-git-dir'), 'rev-parse'))


def rebase_in_progress(d):
    gd = _git_dir(d)
    return bool(gd) and (os.path.isdir(os.path.join(gd, 'rebase-merge')) or os.path.isdir(os.path.join(gd, 'rebase-apply')))


def conflicts(d):
    r = _must(git(d, 'diff', '--name-only', '--diff-filter=U', '-z'), tr('diff (conflict list)'))
    return sorted({p for p in (r.stdout or '').split('\0') if p})


def dirty(d):
    r = _must(git(d, 'status', '--porcelain=v1', '-z', '--untracked-files=all'), 'status')
    parts = (r.stdout or '').split('\0')
    out, i = [], 0
    while i < len(parts):
        e = parts[i]
        i += 1
        if len(e) < 4:
            continue
        xy, path = e[:2], e[3:]
        if xy[0] in 'RC':
            i += 1                                   # the original path follows a rename / copy
        out.append({'path': path, 'status': xy if xy == '??' else xy.replace(' ', '')})
    return out


def ahead_behind(d, ref):
    r = _must(git(d, 'rev-list', '--left-right', '--count', f'{ref}...HEAD'), tr('rev-list (ahead / behind)'))
    try:
        behind, ahead = (int(x) for x in _out(r).split())
        return ahead, behind
    except ValueError:
        raise GitOpError(502, tr('Cannot read the git rev-list output: {v0}', v0=_out(r)[:100]))


def status(d, stored_base=None, pr_lookup=None):
    branch = current_branch(d)
    remote = has_remote(d)
    try:
        base, ref = resolve_base(d, stored_base)
    except GitOpError:
        base, ref = (_norm_base(stored_base) or None), None
    ahead, behind = ahead_behind(d, ref) if ref else (0, 0)
    dl = dirty(d)
    rip = rebase_in_progress(d)
    pr = None
    if pr_lookup is None:
        pr_lookup = pr_for_branch
    if branch and remote:
        try:
            pr = pr_lookup(d, branch)
        except GitOpError:
            pr = None
    tracked_dirty = any(x['status'] != '??' for x in dl)
    remote_branch = bool(branch) and _ref_exists(d, f'refs/remotes/origin/{branch}')
    on_base = bool(branch) and branch == base
    can_push = bool(remote and branch and not rip and not on_base)
    pr_open = bool(pr) and pr.get('state') == 'OPEN'
    return {
        'repo': repo_name(d), 'dir': d, 'branch': branch, 'base': base, 'base_ref': ref,
        'ahead': ahead, 'behind': behind, 'dirty': dl, 'rebase_in_progress': rip, 'conflicts': conflicts(d) if rip else [],
        'remote': remote, 'remote_branch': remote_branch, 'pr': pr,
        'can': {'push': can_push,
                'pr_create': bool(can_push and not pr_open and ahead > 0 and gh_bin()),
                'pr_update': bool(can_push and pr_open),
                'rebase': bool(ref and branch and not rip and not tracked_dirty),
                'merge': False},
    }


# ---------------------------------------------------------------- diff

def safe_rel(d, path):
    if not isinstance(path, str) or not path or '\0' in path or os.path.isabs(path) or len(path) > 4096:
        raise GitOpError(400, tr('Invalid file path: {path!r}', path=path))
    parts = path.replace('\\', '/').split('/')
    if any(p == '..' for p in parts):
        raise GitOpError(400, tr('Invalid file path: {path}', path=path))
    full = os.path.realpath(os.path.join(d, path))
    if os.path.commonpath([full, os.path.realpath(d)]) != os.path.realpath(d) and not os.path.islink(os.path.join(d, path)):
        raise GitOpError(400, tr('The file path is outside the repo: {path}', path=path))
    return path


def _untracked(d, path=None):
    args = ['ls-files', '--others', '--exclude-standard', '-z']
    if path:
        args += ['--', path]
    return [p for p in (_must(git(d, *args), 'ls-files').stdout or '').split('\0') if p]


def _read_worktree(d, path):
    """Bytes of an untracked file as git would store it (a symlink is its target text), capped."""
    full = os.path.join(d, path)
    if os.path.islink(full):
        return os.readlink(full).encode()
    try:
        with open(full, 'rb') as fh:
            return fh.read(MAX_DIFF_BYTES + 1)
    except OSError:
        return b''


def _read_head(d, path, n=BINARY_SNIFF):
    try:
        with open(os.path.join(d, path), 'rb') as fh:
            return fh.read(n)
    except OSError:
        return b''


def _size(d, path):
    """Size git would see: a symlink is its target text; 0 when unreadable."""
    full = os.path.join(d, path)
    try:
        return len(os.readlink(full)) if os.path.islink(full) else os.stat(full).st_size
    except OSError:
        return 0


def _is_binary(data):
    return b'\0' in data[:BINARY_SNIFF]


def _count_lines(data):
    if not data:
        return 0
    return data.count(b'\n') + (0 if data.endswith(b'\n') else 1)


def diff_files(d, base_ref):
    mb = merge_base(d, base_ref)
    ns = (_must(git(d, 'diff', '-M', '--name-status', '-z', mb, '--'), 'diff').stdout or '').split('\0')
    files, i = [], 0
    while i < len(ns):
        code = ns[i]
        i += 1
        if not code:
            continue
        st = code[0]
        if st in 'RC':
            old, new = ns[i], ns[i + 1]
            i += 2
        else:
            old = new = ns[i]
            i += 1
        files.append({'path': new, 'old_path': old if st in 'RC' else None,
                      'status': 'R' if st == 'R' else ('A' if st == 'C' else (st if st in 'AMD' else 'M')),
                      'adds': 0, 'dels': 0, 'binary': False})
    counts = {}
    num = (_must(git(d, 'diff', '-M', '--numstat', '-z', mb, '--'), 'diff').stdout or '').split('\0')
    i = 0
    while i < len(num):
        e = num[i]
        i += 1
        if not e:
            continue
        a, dl, path = (e.split('\t', 2) + ['', ''])[:3]
        if not path:                                  # rename: "adds\tdels\t" then old\0new\0
            path = num[i + 1] if i + 1 < len(num) else ''
            i += 2
        counts[path] = (a, dl)
    for f in files:
        a, dl = counts.get(f['path'], ('0', '0'))
        if a == '-':
            f['binary'] = True
        else:
            f['adds'], f['dels'] = int(a or 0), int(dl or 0)
    tracked = {f['path'] for f in files}
    for p in _untracked(d):
        if p in tracked:
            continue
        if _size(d, p) > COUNT_MAX_BYTES:            # too big to count: sniff the head only
            b, adds = _is_binary(_read_head(d, p)), None
        else:
            data = _read_worktree(d, p)
            b = _is_binary(data)
            adds = 0 if b else _count_lines(data)
        files.append({'path': p, 'old_path': None, 'status': 'A', 'adds': adds, 'dels': 0, 'binary': b})
    files.sort(key=lambda f: f['path'])
    return files


HUNK_RX = re.compile(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@')


def parse_hunks(text):
    hunks, cur, a, b = [], None, 0, 0
    for line in text.split('\n'):
        m = HUNK_RX.match(line)
        if m:
            a, b = int(m.group(1)), int(m.group(3))
            cur = {'header': line, 'lines': []}
            hunks.append(cur)
            continue
        if cur is None or not line or line.startswith('\\'):
            continue
        t, body = line[0], line[1:]
        if t == ' ':
            cur['lines'].append({'t': ' ', 'a': a, 'b': b, 'text': body})
            a += 1
            b += 1
        elif t == '-':
            cur['lines'].append({'t': '-', 'a': a, 'b': None, 'text': body})
            a += 1
        elif t == '+':
            cur['lines'].append({'t': '+', 'a': None, 'b': b, 'text': body})
            b += 1
    return hunks


def _too_large(path, binary=False):
    return {'path': path, 'hunks': [], 'binary': binary, 'too_large': True}


def diff_file(d, base_ref, path, context=3):
    path = safe_rel(d, path)
    try:
        context = max(0, min(100, int(context)))
    except (TypeError, ValueError):
        context = 3
    mb = merge_base(d, base_ref)
    if path in _untracked(d, path):
        if _size(d, path) > MAX_DIFF_BYTES:
            return _too_large(path, binary=_is_binary(_read_head(d, path)))
        data = _read_worktree(d, path)
        if _is_binary(data):
            return {'path': path, 'hunks': [], 'binary': True, 'too_large': False}
        if len(data) > MAX_DIFF_BYTES:
            return _too_large(path)
        text = data.decode('utf-8', 'replace')
        lines = text.split('\n')
        if lines and lines[-1] == '':
            lines.pop()
        if len(lines) > MAX_DIFF_LINES:
            return _too_large(path)
        hunk = {'header': f'@@ -0,0 +1,{len(lines)} @@',
                'lines': [{'t': '+', 'a': None, 'b': i + 1, 'text': s} for i, s in enumerate(lines)]}
        return {'path': path, 'hunks': [hunk] if lines else [], 'binary': False, 'too_large': False}
    paths = [path]
    for f in diff_files_for(d, mb, path):
        if f.get('old_path') and f['path'] == path:
            paths = [f['old_path'], path]
    big = _precheck(d, mb, paths)
    if big:
        return big
    r = _must(git(d, 'diff', '-M', f'-U{context}', '--no-color', '--no-ext-diff', mb, '--', *paths, text=False), 'diff')
    raw = r.stdout or b''
    if len(raw) > MAX_DIFF_BYTES:
        return _too_large(path)
    text = raw.decode('utf-8', 'replace')
    if re.search(r'^Binary files .* differ$', text, re.M) or 'GIT binary patch' in text:
        return {'path': path, 'hunks': [], 'binary': True, 'too_large': False}
    if text.count('\n') > MAX_DIFF_LINES:
        return _too_large(path)
    return {'path': path, 'hunks': parse_hunks(text), 'binary': False, 'too_large': False}


def _precheck(d, mb, paths):
    """Refuse a per-file diff that would be too large before its text is read: the working-tree file, the
    merge-base blob and the numstat line counts are checked first."""
    path = paths[-1]
    full = os.path.join(d, path)
    if os.path.isfile(full) and not os.path.islink(full) and os.stat(full).st_size > MAX_DIFF_BYTES:
        return _too_large(path, binary=_is_binary(_read_head(d, path)))
    r = git(d, 'cat-file', '-s', f'{mb}:{paths[0]}')
    if _ok(r) and _out(r).isdigit() and int(_out(r)) > MAX_DIFF_BYTES:
        return _too_large(path)
    num = _out(_must(git(d, 'diff', '-M', '--numstat', mb, '--', *paths), 'diff --numstat'))
    adds = dels = 0
    for line in num.splitlines():
        a, dl = (line.split('\t') + ['', ''])[:2]
        if a == '-':
            return {'path': path, 'hunks': [], 'binary': True, 'too_large': False}
        adds, dels = adds + int(a or 0), dels + int(dl or 0)
    if adds + dels > MAX_DIFF_LINES:
        return _too_large(path)
    return None


def diff_files_for(d, mb, path):
    """Renames that end at `path` (so the per-file diff can show the old side)."""
    ns = (_must(git(d, 'diff', '-M', '--name-status', '-z', mb, '--'), 'diff').stdout or '').split('\0')
    out, i = [], 0
    while i < len(ns):
        code = ns[i]
        i += 1
        if not code:
            continue
        if code[0] in 'RC':
            if i + 1 < len(ns) and ns[i + 1] == path:
                out.append({'path': ns[i + 1], 'old_path': ns[i]})
            i += 2
        else:
            i += 1
    return out


def line_text(d, base_ref, path, line, side='new'):
    """The text of one line: the working-tree file (side new) or the merge-base version (side old). '' when unknown."""
    try:
        path = safe_rel(d, path)
        line = int(line)
    except (GitOpError, TypeError, ValueError):
        return ''
    if line < 1:
        return ''
    if side == 'old':
        try:
            mb = merge_base(d, base_ref)
        except GitOpError:
            return ''
        r = git(d, 'show', f'{mb}:{path}', text=False)
        data = r.stdout if r.returncode == 0 else b''
    else:
        full = os.path.join(d, path)
        if os.path.islink(full) or not os.path.isfile(full):
            return ''
        try:
            with open(full, 'rb') as fh:
                data = fh.read(MAX_DIFF_BYTES)
        except OSError:
            return ''
    if _is_binary(data or b''):
        return ''
    lines = (data or b'').decode('utf-8', 'replace').split('\n')
    return lines[line - 1].rstrip('\r') if line <= len(lines) else ''


# ---------------------------------------------------------------- actions

def commit(d, message):
    msg = (message or '').strip() if isinstance(message, str) else ''
    if not msg:
        raise GitOpError(400, tr('The commit message cannot be empty'))
    if len(msg) > 5000:
        raise GitOpError(400, tr('The commit message is too long (at most 5000 characters)'))
    with busy(d):
        if rebase_in_progress(d):
            raise GitOpError(409, tr('A rebase is not finished; resolve the conflicts or abort the rebase first'))
        _must(git(d, 'add', '-A', timeout=WRITE_TIMEOUT), 'add')
        if _ok(git(d, 'diff', '--cached', '--quiet')):
            raise GitOpError(400, tr('Nothing to commit'))
        r = git(d, 'commit', '-q', '-F', '-', input=msg, timeout=WRITE_TIMEOUT)
        if getattr(r, 'timed_out', False):
            raise GitOpError(504, tr('git commit timed out (a commit hook may be slow)'))
        if not _ok(r):
            raise GitOpError(500, tr('Commit failed: {v0}', v0=_last_err(r)))
    sha = _out(git(d, 'rev-parse', 'HEAD'))
    return {'commit': sha, 'summary': msg.splitlines()[0][:200]}


def push(d, base=None):
    """`git push -u origin <branch>`; never forced. Refuses the target branch itself and a detached HEAD."""
    with busy(d):
        branch = current_branch(d)
        if not branch:
            raise GitOpError(400, tr('Not on any branch (detached HEAD); cannot push'))
        if not has_remote(d):
            raise GitOpError(400, tr('This repo has no origin remote'))
        if base and branch == _norm_base(base):
            raise GitOpError(400, tr('You are on the target branch {branch}; not pushing to it directly — create your own branch first', branch=branch))
        if rebase_in_progress(d):
            raise GitOpError(409, tr('A rebase is not finished; resolve the conflicts or abort the rebase first'))
        r = git(d, 'push', '--porcelain', '-u', 'origin', f'refs/heads/{branch}:refs/heads/{branch}', timeout=NET_TIMEOUT)
        if getattr(r, 'timed_out', False):
            raise GitOpError(504, tr('git push timed out'))
        if not _ok(r):
            raise _push_error(r)
        return {'branch': branch, 'remote': 'origin', 'head': _out(git(d, 'rev-parse', 'HEAD'))}


def _push_error(r):
    """Only a non-fast-forward rejection is 409 (rebase, then push again); anything else — a protected branch,
    a hook, auth, network — is 502 with git's own words."""
    out, err = r.stdout or '', r.stderr or ''
    refs = [ln.split('\t')[-1].strip() for ln in out.splitlines() if ln.startswith('!')]
    text = ' '.join(refs) + '\n' + err
    if '[remote rejected]' not in text and ('[rejected]' in text or 'non-fast-forward' in text or 'fetch first' in text):
        return GitOpError(409, tr('The remote branch has commits that are not here, so the push was refused (the board never force-pushes); rebase, then push'))
    remote = [ln[len('remote:'):].strip() for ln in err.splitlines() if ln.startswith('remote:') and ln[7:].strip()]
    detail = punct('semi').join(dict.fromkeys(remote + refs)) or _last_err(r)
    return GitOpError(502, tr('Push failed: {v0}', v0=detail[:600]))


def rebase(d, base_name, base_ref):
    with busy(d):
        if rebase_in_progress(d):
            raise GitOpError(409, tr('A rebase is already unfinished; resolve the conflicts or abort it first'))
        if any(x['status'] != '??' for x in dirty(d)):
            raise GitOpError(409, tr('There are uncommitted changes; commit them before rebasing'))
        if not current_branch(d):
            raise GitOpError(400, tr('Not on any branch (detached HEAD); cannot rebase'))
        note = ''
        if base_ref.startswith('origin/') and has_remote(d):
            f = git(d, 'fetch', '--quiet', 'origin', base_name, timeout=NET_TIMEOUT)
            if not _ok(f):
                note = tr('Could not fetch origin/{base_name}; using the local version: {v1}', base_name=base_name, v1=_last_err(f, 120))
        r = git(d, 'rebase', base_ref, timeout=WRITE_TIMEOUT)
    if getattr(r, 'timed_out', False):
        raise GitOpError(504, tr('git rebase timed out; check whether the workspace stopped in the middle of a rebase'))
    if _ok(r):
        return {'ok': True, 'head': _out(git(d, 'rev-parse', 'HEAD')), 'onto': base_ref, 'note': note}
    if rebase_in_progress(d):
        cs = conflicts(d)
        return {'ok': False, 'conflicts': cs, 'onto': base_ref, 'note': note,
                'error': tr('Rebasing onto {base_ref} hit conflicts in {n_cs} files and stopped in the middle: let an agent resolve them, or abort the rebase', base_ref=base_ref, n_cs=len(cs))}
    raise GitOpError(500, tr('Rebase failed: {v0}', v0=_last_err(r)))


def rebase_abort(d):
    with busy(d):
        if not rebase_in_progress(d):
            raise GitOpError(409, tr('No rebase in progress'))
        r = git(d, 'rebase', '--abort', timeout=WRITE_TIMEOUT)
    if not _ok(r):
        raise GitOpError(500, tr('Could not abort the rebase: {v0}', v0=_last_err(r)))
    return {'head': _out(git(d, 'rev-parse', 'HEAD'))}


def log_oneline(d, base_ref, limit=100):
    r = git(d, 'log', '--oneline', '--no-decorate', f'--max-count={limit}', f'{base_ref}..HEAD')
    return _out(r) if _ok(r) else ''


# ---------------------------------------------------------------- GitHub (gh)

_pr_cache = {}
_pr_lock = threading.Lock()
PR_FIELDS = 'number,url,state,isDraft,reviewDecision,statusCheckRollup,title,headRefName'


def reset_caches():
    with _pr_lock:
        _pr_cache.clear()


def forget_pr(d, branch=None):
    with _pr_lock:
        for k in [k for k in _pr_cache if k[0] == d and (branch is None or k[1] == branch)]:
            _pr_cache.pop(k, None)


def _pr_json(j):
    from .github import ci_counts
    return {'url': j.get('url') or '', 'number': j.get('number') or 0, 'state': j.get('state') or '',
            'draft': bool(j.get('isDraft')), 'title': j.get('title') or '',
            'ci': ci_counts(j.get('statusCheckRollup') or []), 'review': j.get('reviewDecision') or ''}


def pr_for_branch(d, branch, ttl=PR_TTL):
    """The newest PR whose head is `branch` (any state), cached for `ttl` seconds; None when there is none or gh
    cannot answer."""
    key = (d, branch)
    with _pr_lock:
        hit = _pr_cache.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
    if not gh_bin():
        return None
    try:
        r = gh(d, 'pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', PR_FIELDS, timeout=15)
        items = json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else []
        pr = _pr_json(items[0]) if items else None
    except (GitOpError, ValueError):
        pr = None
    with _pr_lock:
        _pr_cache[key] = (time.time(), pr)
    return pr


def _pr_url(text):
    m = re.findall(r'https://\S+/pull/(\d+)', text or '')
    url = re.findall(r'https://\S+/pull/\d+', text or '')
    return (url[-1], int(m[-1])) if url else (None, 0)


def pr_create(d, base, branch, title, body):
    r = gh(d, 'pr', 'create', '--draft', '--base', base, '--head', branch, '--title', title, '--body-file', '-',
           input=body, timeout=60)
    if r.returncode != 0:
        raise GitOpError(502, tr('gh could not create the PR: {v0}', v0=_last_err(r)))
    url, number = _pr_url(r.stdout)
    forget_pr(d, branch)
    return {'url': url or _out(r), 'number': number, 'draft': True, 'state': 'OPEN'}


def pr_edit(d, number, title=None, body=None):
    if title is None and body is None:
        return None
    args = ['pr', 'edit', str(int(number))]
    if title is not None:
        args += ['--title', title]
    if body is not None:
        args += ['--body-file', '-']
    r = gh(d, *args, input=body if body is not None else None, timeout=60)
    if r.returncode != 0:
        raise GitOpError(502, tr('gh could not edit the PR: {v0}', v0=_last_err(r)))
    forget_pr(d)
    return True


def _json_stream(text):
    """`gh api --paginate` prints one JSON array per page; read them all."""
    out, dec, i, text = [], json.JSONDecoder(), 0, (text or '').strip()
    while i < len(text):
        while i < len(text) and text[i].isspace():
            i += 1
        if i >= len(text):
            break
        v, i = dec.raw_decode(text, i)
        out += v if isinstance(v, list) else [v]
    return out


def pr_comments(d, number):
    n = int(number)
    out = []
    for kind in ('pulls', 'issues'):
        r = gh(d, 'api', '--paginate', f'repos/{{owner}}/{{repo}}/{kind}/{n}/comments', timeout=45)
        if r.returncode != 0:
            raise GitOpError(502, tr('gh could not read the PR comments: {v0}', v0=_last_err(r)))
        try:
            items = _json_stream(r.stdout)
        except ValueError:
            raise GitOpError(502, tr('The PR comments gh returned are not JSON'))
        for c in items:
            if not isinstance(c, dict):
                continue
            row = {'author': ((c.get('user') or {}).get('login')) or '', 'body': c.get('body') or '',
                   'url': c.get('html_url') or '', 'created_at': c.get('created_at') or ''}
            if kind == 'pulls':
                row['path'] = c.get('path')
                row['line'] = c.get('line') if c.get('line') is not None else c.get('original_line')
            out.append(row)
    out.sort(key=lambda c: c['created_at'])
    return out
