"""Spaces (Jira-style projects) and per-space task numbers.

  space of a task   the space of the git repos its sessions EDIT (Write / Edit / MultiEdit / apply_patch paths, read
                    from the transcripts by agent_hub.doc_scan into edit_file / session_edit; a linked worktree, a
                    removed one included, counts as its main checkout), counted per space; else the space of its
                    sessions' cwd / worktree repo (a folder that is no repo but holds a space's repos, glob
                    ~/code/acme/* for cwd ~/code/acme, counts as that space; several folders vote); else (hand-made tasks) the repo named on the task, then the space
                    of its requirement; else MISC ("Other").
  space of a        the space most of its tasks changed files in (a tie: the one with more changes). Tasks placed
  requirement       only by a working directory or a repo name count when no task of the requirement changed files:
                    a conversation that merely ran in another project's folder does not move the requirement there.
  space of a repo   config `spaces`: [{key, name, color, repos: [globs on the main checkout path]}], first match wins;
                    any other repo becomes its own space (key from its name, unique, remembered in config_kv
                    'spaces.auto' so it never changes).
  numbers           issue_seq (store v5): (issue, space) -> seq, seq = max + 1 in that space the first time the issue
                    is seen there (existing issues backfilled in created_at order). Never renumbered. A task that
                    moves keeps its old number as an alias and gets a new one in the new space (moving back reuses
                    the old one). The ID shown is "<space>-<seq>" of the current space.
"""
from __future__ import annotations

import fnmatch
import os
import re
import time

from .discover import _util as U
from .i18n import N_, tr

MISC = {'key': 'MISC', 'name': N_('Other'), 'color': '#8c8f94'}
# No spaces are configured out of the box: every repo becomes its own space (key from its name). Add
# [{key, name, color, repos: [globs]}] under config `spaces` (or on the settings page) to group several repos.
DEFAULT_SPACES = []
KEY_RX = re.compile(r'^[A-Z][A-Z0-9]{1,9}$')
COLOR_RX = re.compile(r'^#[0-9a-fA-F]{6}$')
MAX_SPACES = 50


def copy_dirs():                      # dirs holding agents' own checkouts of the user's repos
    return [os.path.realpath(os.path.expanduser('~/.codex/worktrees'))]


def under(p, root):
    return p == root or p.startswith(root.rstrip('/') + '/')
MAX_GLOBS = 40


# ---------------------------------------------------------------- config

def configured(cfg):
    """The configured spaces (user config `spaces`, else the defaults), cleaned."""
    raw = (cfg or {}).get('spaces')
    if not isinstance(raw, list):
        raw = DEFAULT_SPACES
    out, seen = [], set()
    for s in raw:
        if not isinstance(s, dict):
            continue
        key = str(s.get('key') or '').strip().upper()
        if not KEY_RX.match(key) or key in seen or key == MISC['key']:
            continue
        seen.add(key)
        repos = [r for r in (s.get('repos') or []) if isinstance(r, str) and r.strip()]
        color = s.get('color') if isinstance(s.get('color'), str) and COLOR_RX.match(s.get('color')) else _color(key)
        out.append({'key': key, 'name': str(s.get('name') or key).strip() or key, 'color': color, 'repos': repos})
    return out


def _color(key):
    from .grouping import color_for
    return color_for(key)


def validate(spaces):
    """PUT /api/v2/settings/spaces body -> the list to store. Raises ValueError (Chinese)."""
    if not isinstance(spaces, list):
        raise ValueError(tr('spaces must be a list'))
    if len(spaces) > MAX_SPACES:
        raise ValueError(tr('At most {MAX_SPACES} projects', MAX_SPACES=MAX_SPACES))
    out, seen = [], set()
    for n, s in enumerate(spaces, 1):
        if not isinstance(s, dict):
            raise ValueError(tr('Item {n} must be an object', n=n))
        key = s.get('key')
        if not isinstance(key, str) or not KEY_RX.match(key.strip().upper()):
            raise ValueError(tr('Item {n}: key must be 2–10 capital letters or digits, starting with a letter', n=n))
        key = key.strip().upper()
        if key == MISC['key']:
            raise ValueError(tr('MISC is kept for tasks without a repo and cannot be used'))
        if key in seen:
            raise ValueError(tr('key {key} is used twice', key=key))
        seen.add(key)
        name = s.get('name')
        if not isinstance(name, str) or not name.strip() or len(name) > 60:
            raise ValueError(tr('{key}: name cannot be empty and is at most 60 characters', key=key))
        color = s.get('color')
        if color is not None and not (isinstance(color, str) and COLOR_RX.match(color)):
            raise ValueError(tr('{key}: write color as #rrggbb', key=key))
        repos = s.get('repos')
        if not isinstance(repos, list) or len(repos) > MAX_GLOBS:
            raise ValueError(tr('{key}: repos must be a list of paths (at most {MAX_GLOBS})', key=key, MAX_GLOBS=MAX_GLOBS))
        clean = []
        for r in repos:
            if not isinstance(r, str) or not r.strip():
                raise ValueError(tr('{key}: repos has an empty entry', key=key))
            r = r.strip()
            if not (r.startswith('/') or r.startswith('~/')):
                raise ValueError(tr('{key}: {r} must be an absolute path (~/ and * are fine)', key=key, r=r))
            clean.append(r)
        item = {'key': key, 'name': name.strip(), 'repos': clean}
        if color:
            item['color'] = color
        out.append(item)
    return out


def _expand(g):
    return os.path.normpath(os.path.expanduser(g))


# ---------------------------------------------------------------- repo -> space

def auto_key(name, taken):
    """Key for a repo no configured space claims: the first word's first 3–6 letters (gardenplan-replica -> GARDEN),
    or the words' initials when the first word is shorter; made unique with a number."""
    words = [w for w in re.split(r'[^A-Za-z0-9]+', name or '') if w]
    first = re.sub(r'[^A-Za-z]', '', words[0]) if words else ''
    if len(first) >= 3:
        base = first[:6].upper()
    else:
        ini = ''.join(w[0] for w in words if w[0].isalpha()).upper()
        base = (ini if len(ini) >= 2 else (first + ''.join(words[1:])).upper()[:6]) or 'REPO'
        base = re.sub(r'[^A-Z0-9]', '', base) or 'REPO'
        if not base[0].isalpha():
            base = 'R' + base
        if len(base) < 2:
            base = (base + 'X')[:2]
    key, n = base[:10], 2
    while key in taken or key == MISC['key']:
        key = f'{base[:8]}{n}'
        n += 1
    return key


class Mapper:
    """repo (main checkout path or a bare repo name) -> space key. Auto spaces are remembered in the store."""

    def __init__(self, cfg, store=None):
        self.spaces = configured(cfg)
        self.store = store
        self.globs = [(s['key'], [_expand(g) for g in s['repos']]) for s in self.spaces]
        self.auto = {}
        if store is not None:
            try:
                self.auto = dict(store.kv_get('spaces.auto', {}) or {})
            except Exception:
                self.auto = {}
        self.dirty = False
        self.cache = {}

    def taken(self):
        return {s['key'] for s in self.spaces} | {v['key'] for v in self.auto.values()}

    def configured_key(self, repo):
        real = os.path.realpath(repo) if repo.startswith('/') else repo
        # a Codex workspace copy (~/.codex/worktrees/<id>/<repo>) is its own checkout: match it by the repo's name
        by_name = not repo.startswith('/') or any(under(real, c) for c in copy_dirs())
        name = os.path.basename(repo.rstrip('/'))
        for key, globs in self.globs:
            for g in globs:
                if repo.startswith('/') and (fnmatch.fnmatchcase(repo, g) or fnmatch.fnmatchcase(real, g)):
                    return key
                if by_name and fnmatch.fnmatchcase(name, os.path.basename(g)):
                    return key
        return None

    def folder_key(self, d):
        """Space of a folder that is not a git repo: a configured space whose glob matches it, or whose glob is
        "<d>/*" (every repo under this folder). None otherwise; such a folder never gets an auto space."""
        if not d or not d.startswith('/'):
            return None
        d = os.path.normpath(d)
        real = os.path.realpath(d)
        for key, globs in self.globs:
            for g in globs:
                if fnmatch.fnmatchcase(d, g) or fnmatch.fnmatchcase(real, g):
                    return key
                parent, base = os.path.split(g)
                if base in ('*', '**') and not any(c in parent for c in '*?[') and parent in (d, real):
                    return key
        return None

    def key(self, repo):
        """Space key of a repo, or None for no repo."""
        if not repo:
            return None
        if repo in self.cache:
            return self.cache[repo]
        k = self.configured_key(repo)
        if not k and repo.startswith('/'):
            hit = self.auto.get(repo)
            if hit:
                k = hit['key']
            else:
                name = os.path.basename(repo.rstrip('/'))
                k = auto_key(name, self.taken())
                self.auto[repo] = {'key': k, 'name': name}
                self.dirty = True
        elif not k:                    # a bare name: an auto space of a repo with that name
            k = next((v['key'] for p, v in self.auto.items() if os.path.basename(p) == repo), None)
        self.cache[repo] = k
        return k

    def save(self):
        if self.dirty and self.store is not None:
            self.store.kv_set('spaces.auto', self.auto)
            self.dirty = False

    def info(self):
        """{key: {key, name, color, repos, auto}} for every space known, MISC included."""
        out = {s['key']: {**s, 'auto': False} for s in self.spaces}
        for repo, v in sorted(self.auto.items()):
            if v['key'] not in out:
                out[v['key']] = {'key': v['key'], 'name': v.get('name') or v['key'], 'color': _color(v['key']),
                                 'repos': [repo], 'auto': True}
        out[MISC['key']] = {**MISC, 'repos': [], 'auto': False}
        return out


def repo_of_file(path, cache, known=None):
    """Main checkout of the git repo holding path. A path in a removed worktree (no .git any more) is matched by name:
    an ancestor dir named like a known repo, or <repo>-<something> (agent-hub-wt/spaces -> agent-hub)."""
    from .doc_scan import git_repo
    d = os.path.dirname(path)
    if d in cache:
        return cache[d]
    r = git_repo(d)                  # also folds .claude/worktrees/<name>/, removed or not
    if r is not None and not os.path.isdir(r):
        r = None
    if r is None and not os.path.isdir(d):
        r = _by_name(d, known or {})
    cache[d] = r
    return r


def _by_name(d, known):
    """known: {basename: main checkout path}."""
    home = os.path.realpath(U.HOME)
    p = d
    while p and p != os.path.dirname(p) and p != home:
        b = os.path.basename(p)
        if b in known:
            return known[b]
        for name, repo in known.items():
            if len(name) >= 3 and b.startswith(name + '-'):
                return repo
        p = os.path.dirname(p)
    return None


# ---------------------------------------------------------------- tasks -> spaces

def session_edits(store):
    """{board session key: {repo: edit count}} from the last docs scan."""
    out = {}
    try:
        for r in store.db.execute('SELECT key, repo, n FROM session_edit'):
            out.setdefault(r['key'], {})[r['repo']] = (out.get(r['key'], {}).get(r['repo'], 0)) + int(r['n'] or 0)
    except Exception:
        pass
    return out


def _pick(counter, order):
    """Key with the highest count; ties go to the earliest in `order`."""
    if not counter:
        return None
    rank = {k: n for n, k in enumerate(order)}
    return min(counter, key=lambda k: (-counter[k], rank.get(k, 1e9), k))


def issue_space(issue, edits, mapper, order):
    """(space key or None, evidence)."""
    k, ev, _ = issue_space_weight(issue, edits, mapper, order)
    return k, ev


def issue_space_weight(issue, edits, mapper, order):
    """(space key or None, evidence, weight). weight: how many times the task's sessions changed files in that
    space's repos; 0 when the space comes from a weaker sign (a working directory, the repo named on the task)."""
    by_space = {}
    for w in issue.get('workspaces') or []:
        for repo, n in (edits.get(f"{w.get('source')}:{w.get('native_id')}") or {}).items():
            k = mapper.key(repo)
            if k:
                by_space[k] = by_space.get(k, 0) + n
    k = _pick(by_space, order)
    if k:
        return k, tr("changed files ({v0} times in this project's repos)", v0=by_space[k]), by_space[k]
    by_cwd = {}
    for w in issue.get('workspaces') or []:
        k = workspace_space(w, mapper, order)
        if k:
            by_cwd[k] = by_cwd.get(k, 0) + 1
    k = _pick(by_cwd, order)
    if k:
        return k, tr("the conversation's working directory is in this project's repos"), 0
    if issue.get('repo'):
        k = mapper.key(issue['repo'])
        if k:
            return k, tr("the task's repo {v0}", v0=issue['repo']), 0
    return None, '', 0


def requirement_space(votes, order):
    """A requirement's space from its tasks' (space, weight) pairs: the space most of its tasks changed files in.
    Tasks that changed files decide among themselves (a tie goes to the space with more changes); tasks known only
    by a working directory or a repo name vote only when no task changed files. So a conversation that merely ran
    in another project's folder does not pull the requirement there."""
    strong, changes, weak = {}, {}, {}
    for k, weight in votes:
        if not k:
            continue
        if weight > 0:
            strong[k] = strong.get(k, 0) + 1
            changes[k] = changes.get(k, 0) + weight
        else:
            weak[k] = weak.get(k, 0) + 1
    if strong:
        top = max(strong.values())
        return _pick({k: changes[k] for k, n in strong.items() if n == top}, order)
    return _pick(weak, order)


def dir_space(d, mapper):
    """Space of a working directory: its git repo's space; else, for a folder that is no repo, a configured space
    that names it or whose repo glob is "<this folder>/*" (a folder holding a space's repos, ~/code/acme for
    ~/code/acme/*)."""
    from .doc_scan import git_repo
    if not d:
        return None
    repo = git_repo(d)
    if repo:
        return mapper.key(repo)
    return mapper.folder_key(d)


def workspace_space(w, mapper, order=()):
    """Space of a workspace's directories: the one most of them agree on (an Antigravity conversation may list
    several folders); ties go to the first directory's."""
    dirs = [d for d in (w.get('dirs') or []) if d] or [w.get('worktree') or w.get('cwd') or '']
    if w.get('worktree') and w['worktree'] not in dirs:
        dirs = [w['worktree']] + dirs
    cnt, first = {}, []
    for d in dirs:
        k = dir_space(d, mapper)
        if k:
            cnt[k] = cnt.get(k, 0) + 1
            first.append(k)
    if not cnt:
        return None
    return min(cnt, key=lambda k: (-cnt[k], first.index(k)))


def assign(issues, projects, store, cfg, now=None):
    """Set space / seq / space_aliases on every issue and space on every project (in place). Returns the board's
    `spaces` list."""
    mapper = Mapper(cfg, store)
    order = [s['key'] for s in mapper.spaces]
    edits = session_edits(store)
    by_id, weight = {}, {}
    for i in issues:
        k, ev, weight[i['id']] = issue_space_weight(i, edits, mapper, order)
        by_id[i['id']] = k
        i['space_evidence'] = ev
    proj_space = {}
    for p in projects:
        proj_space[p['id']] = requirement_space(
            [(by_id[i['id']], weight[i['id']]) for i in issues if i.get('project_id') == p['id']], order)
    for i in issues:
        if not by_id[i['id']]:
            k = proj_space.get(i.get('project_id'))
            by_id[i['id']] = k or MISC['key']
            i['space_evidence'] = tr('follows its requirement') if k else tr('no repo')
        i['space'] = by_id[i['id']]
    for p in projects:
        p['space'] = proj_space.get(p['id']) or MISC['key']
    mapper.save()
    number(store, issues, now)
    return spaces_json(mapper, issues)


# A space's own logo (trial): the first icon file found in its
# repos, svg first. Cached per process; only image files, at most 256 KB.
LOGO_NAMES = ('favicon.svg', 'icon.svg', 'logo.svg', 'favicon.png', 'icon.png', 'apple-touch-icon.png', 'logo.png')
LOGO_SKIP = {'node_modules', '.git', '.next', '.worktrees', 'dist', 'build', 'out', '.claude', 'vendor', 'test',
             'tests', '__tests__', 'fixtures'}
_logos: dict = {}


def find_logo(repo_globs, depth=5):
    import glob as _g
    key = tuple(repo_globs)
    if key in _logos:
        return _logos[key]
    best = None
    for g in repo_globs:
        for root in sorted(_g.glob(_expand(g)))[:6]:
            if '/.worktrees/' in root or '/.claude/worktrees/' in root or not os.path.isdir(root):
                continue
            base = root.rstrip('/').count('/')
            for dp, dns, fns in os.walk(root):
                if dp.count('/') - base >= depth:
                    dns[:] = []
                dns[:] = sorted(d for d in dns if d not in LOGO_SKIP and not d.startswith('.'))
                for fn in fns:
                    low = fn.lower()
                    if low in LOGO_NAMES and 'placeholder' not in dp.lower():
                        f = os.path.join(dp, fn)
                        try:
                            if os.path.getsize(f) > 256 * 1024:
                                continue
                        except OSError:
                            continue
                        rank = (LOGO_NAMES.index(low), dp.count('/'))
                        if best is None or rank < best[0]:
                            best = (rank, f)
    _logos[key] = best[1] if best else None
    return _logos[key]


def logo_for(mapper, key):
    """The repo's own icon, else the one Codex drew for this space (agent_hub.logo_gen), else None."""
    from . import logo_gen
    for s in mapper.spaces:
        if s['key'] == key:
            return find_logo(s.get('repos') or []) or logo_gen.existing(key)
    i = (mapper.info() or {}).get(key) or {}
    return (find_logo(i.get('repos') or []) if i.get('repos') else None) or logo_gen.existing(key)


def _logo_flag(key, name, repos):
    """True when the space has a logo to show; with none, ask Codex for one in the background (not for Other)."""
    from . import logo_gen
    if (repos and find_logo(repos)) or logo_gen.existing(key):
        return True
    if key != MISC['key']:
        try:
            logo_gen.ensure_async(key, name, repos=repos)
        except Exception:
            pass
    return False


def spaces_json(mapper, issues):
    info = mapper.info()
    counts = {}
    for i in issues:
        c = counts.setdefault(i['space'], {'issue_count': 0, 'waiting': 0, 'running': 0})
        c['issue_count'] += 1
        c['waiting'] += i.get('column') == 'attention'
        c['running'] += i.get('column') == 'running'
    out = []
    for s in mapper.spaces:
        out.append({'key': s['key'], 'name': s['name'], 'color': s['color'], 'logo': _logo_flag(s['key'], s['name'], s.get('repos') or []),
                    **counts.get(s['key'], {'issue_count': 0, 'waiting': 0, 'running': 0})})
    auto = sorted((k for k in counts if k not in {s['key'] for s in mapper.spaces} and k != MISC['key']),
                  key=lambda k: (-counts[k]['issue_count'], k))
    for k in auto:
        s = info.get(k) or {'name': k, 'color': _color(k)}
        out.append({'key': k, 'name': s['name'], 'color': s['color'],
                    'logo': _logo_flag(k, s['name'], s.get('repos') or []), **counts[k]})
    if MISC['key'] in counts:
        out.append({'key': MISC['key'], 'name': tr(MISC['name']), 'color': MISC['color'], **counts[MISC['key']]})
    return out


# ---------------------------------------------------------------- numbers

def number(store, issues, now=None):
    """issue['seq'] and issue['space_aliases'] from issue_seq; new (issue, space) pairs get max + 1, oldest first."""
    now = now or time.time()
    rows = store.db.execute('SELECT issue_id, space, seq, created_at FROM issue_seq').fetchall()
    have = {}
    seen = {}                                # first time the board saw the issue (its first number)
    for r in rows:
        have.setdefault(r['issue_id'], {})[r['space']] = r['seq']
        if r['created_at'] and (r['issue_id'] not in seen or r['created_at'] < seen[r['issue_id']]):
            seen[r['issue_id']] = r['created_at']
    created = {r['id']: r['created_at'] or 0 for r in store.db.execute('SELECT id, created_at FROM issue')}
    need = [i for i in issues if i['space'] not in have.get(i['id'], {})]
    if need:
        need.sort(key=lambda i: (created.get(i['id']) or i.get('last_at') or now, i['id']))
        with store.tx() as db:
            for i in need:
                hit = db.execute('SELECT seq FROM issue_seq WHERE issue_id=? AND space=?', (i['id'], i['space'])).fetchone()
                if hit:                      # another process numbered it meanwhile
                    have.setdefault(i['id'], {})[i['space']] = hit['seq']
                    continue
                seq = (db.execute('SELECT MAX(seq) FROM issue_seq WHERE space=?', (i['space'],)).fetchone()[0] or 0) + 1
                db.execute('INSERT INTO issue_seq(issue_id, space, seq, created_at) VALUES (?,?,?,?)',
                           (i['id'], i['space'], seq, now))
                have.setdefault(i['id'], {})[i['space']] = seq
                seen.setdefault(i['id'], now)
    cur = {r['issue_id']: r['space'] for r in store.db.execute('SELECT issue_id, space FROM issue_space')}
    moved = [i for i in issues if cur.get(i['id']) != i['space']]
    if moved:
        with store.tx() as db:
            for i in moved:
                db.execute('INSERT INTO issue_space(issue_id, space, since) VALUES (?,?,?) ON CONFLICT(issue_id) DO '
                           'UPDATE SET space=excluded.space, since=excluded.since', (i['id'], i['space'], now))
    for i in issues:
        mine = have.get(i['id'], {})
        i['seq'] = mine[i['space']]
        i['space_aliases'] = [f'{s}-{n}' for s, n in sorted(mine.items(), key=lambda kv: kv[1]) if s != i['space']]
        # Created on the task page: the stored row's time (hand-made, or first edited), else when it was first numbered
        i['created_at'] = created.get(i['id']) or seen.get(i['id']) or None


def display_id(issue):
    return f"{issue.get('space')}-{issue.get('seq')}" if issue.get('space') and issue.get('seq') else ''


# ---------------------------------------------------------------- settings

def settings_json(cfg, store):
    mapper = Mapper(cfg, store)
    user = (cfg or {}).get('spaces')
    auto = [{'key': v['key'], 'name': v.get('name') or v['key'], 'repo': repo, 'color': _color(v['key'])}
            for repo, v in sorted(mapper.auto.items(), key=lambda kv: kv[1]['key'])]
    return {'spaces': mapper.spaces, 'auto': auto, 'misc': {**MISC, 'name': tr(MISC['name']), 'repos': []}, 'defaults': DEFAULT_SPACES,
            'is_default': not isinstance(user, list)}


def write_settings(cfg, spaces):
    from . import settings as ST
    clean = validate(spaces)
    raw = ST.read_user(cfg)
    raw['spaces'] = clean
    ST.write_user(raw, cfg)
    return clean
