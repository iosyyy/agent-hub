"""Dispatch (phase 2, track E): send an issue to a coding agent that runs on this Mac.

A run is one `claude -p` (stream-json) or `codex exec --json` process started detached in its own git worktree,
with a progress dir and a prompt built from config/runner-prompt.md. State lives in the `run` table (agent_hub.runs);
a scheduler thread reaps finished processes, writes events and starts queued runs when the caps allow.
Contract: docs/api-v2.md "Dispatch (track E)".

Public API (track D calls these): capabilities, start, stop, message, new_session, get, runs_for_issue, list_runs,
ensure_scheduler.

Wave 3 (docs/api-v3.md § I): repo setup / cleanup scripts run as tracked processes before / after the agent
(agent_hub.workspace_ops), copy_files from the main checkout, `.live-progress/` in the repo's local exclude file,
multi-repo runs (one worktree per repo under workspace.workspaces_dir/<slug>/<repo>, the others in --add-dir),
executors other than claude / codex (agent_hub.executors), profile extra_args (allow-listed), permission mode
`approve` (Claude asks agent_hub.approvals through --permission-prompt-tool), and new sessions in the same worktree. User errors raise DispatchError with a Chinese message and an HTTP-style status.

Never: push, open a PR, merge, --dangerously-skip-permissions / bypassPermissions.
"""
from __future__ import annotations

import collections
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid

from . import executors as E
from . import health as H
from . import locale_zh_matchers as ZHM
from . import runs as R
from . import settings as S
from . import workspace_ops as W
from .i18n import lang, punct, tr, write_progress_page
from .store import Store

REPO_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PERMISSION_MODES = ('default', 'acceptEdits', 'plan', 'auto', 'approve')
# `auto` (Claude Code's automated safety check on each tool call) is the dispatch default since 2026-12-20: a real run
# under acceptEdits + --permission-prompts none had every Bash call denied, so agents could not commit or test.
FRONT_SIDES = ('frontend', 'fe', 'web') + ZHM.FRONT_SIDES   # repos.<name>.side values that mean a UI repo
BASE_MODES = ('default', 'acceptEdits', 'plan', 'auto')
APPROVE_TOOL = 'mcp__agent_hub__approve'
PLACEHOLDERS = ('key', 'title', 'project', 'repo', 'worktree', 'branch', 'base', 'body', 'progress_dir',
                'open_pr_rule', 'budget_usd', 'title_rule')
NEEDS_RX = re.compile(rf'^\s*({ZHM.NEEDS_YOU}|needs you)\s*[:{ZHM.COLON}]?\s*', re.I)  # the runner prompt's marker, both languages
DEFAULT_TEMPLATE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src', 'progress-page.html')
FALLBACK_BINS = {'claude-print': ('~/.local/bin/claude', '/opt/homebrew/bin/claude', '/usr/local/bin/claude'),
                 'codex-exec': ('~/.claude/bin/codex', '/opt/homebrew/bin/codex', '/usr/local/bin/codex')}
ENV_BINS = {'claude-print': 'AGENT_HUB_CLAUDE_BIN', 'codex-exec': 'AGENT_HUB_CODEX_BIN'}
CFG_BINS = {'claude-print': 'claude_bin', 'codex-exec': 'codex_bin'}
# Variables that tie a process to the Claude / Codex session that started the hub. A dispatched run is its own
# session, so they are dropped from its environment. Auth variables (ANTHROPIC_*, the keep list) are passed as is.
SESSION_ENV_PREFIXES = ('CLAUDE_CODE_', 'CLAUDE_AGENT_SDK_', 'CODEX_COMPANION_')
SESSION_ENV_NAMES = ('CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_PLUGIN_DATA', 'CLAUDE_PREVIEW_CLASSIFIER_FLOOR')
ENV_KEEP = ('CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
            'CLAUDE_CODE_SKIP_VERTEX_AUTH', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'CLAUDE_CODE_API_KEY_HELPER_TTL_MS',
            'CLAUDE_CODE_GIT_BASH_PATH')


class DispatchError(Exception):
    """A user-facing error. `status` is the HTTP code track D replies with (400 / 404 / 409 / 501)."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


# ---------------------------------------------------------------- config / store

def _load_cfg():
    from .board import load_config
    return load_config()


def _data_dir(cfg):
    return os.path.expanduser(os.environ.get('AGENT_HUB_DATA') or (cfg or {}).get('data_dir') or '~/.claude/live-hub')


_stores = {}


def _store(cfg) -> Store:
    path = os.path.join(_data_dir(cfg), 'hub.db')
    st = _stores.get(path)
    if st is None:
        st = _stores[path] = Store(path)
    R.ensure(st)
    return st


def _disp(cfg) -> dict:
    return (cfg or {}).get('dispatch') or {}


def _caps(cfg):
    caps = _disp(cfg).get('caps') or {}
    g = int(caps.get('global') or 2)
    per = caps.get('per_repo_writer', caps.get('per_repo_writers'))
    return max(1, g), max(1, int(per or 1))


def _max_budget(cfg):
    return float(_disp(cfg).get('max_budget_usd') or 20)


# ---------------------------------------------------------------- runner binaries

def runner_bin(cfg, runner):
    """Absolute path of the runner binary, or None. Env AGENT_HUB_CLAUDE_BIN / AGENT_HUB_CODEX_BIN, then
    dispatch.claude_bin / codex_bin, then PATH, then the usual install places (the server may run with a short PATH)."""
    name = {'claude-print': 'claude', 'codex-exec': 'codex'}.get(runner)
    if not name:
        return None
    cands = [os.environ.get(ENV_BINS[runner]), _disp(cfg).get(CFG_BINS[runner])]
    for c in cands:
        if c:
            p = os.path.expanduser(c)
            if not os.path.isabs(p):
                p = shutil.which(p) or ''
            return p if p and os.path.isfile(p) and os.access(p, os.X_OK) else None
    p = shutil.which(name)
    if p:
        return p
    for c in FALLBACK_BINS[runner]:
        p = os.path.expanduser(c)
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


_help_cache = {}


def _help(binary, args):
    """`<binary> <args>` output, cached per binary path + mtime. Only --help is ever run here."""
    try:
        key = (binary, tuple(args), os.path.getmtime(binary))
    except OSError:
        return ''
    if key not in _help_cache:
        try:
            r = subprocess.run([binary] + list(args), capture_output=True, text=True, timeout=20,
                               stdin=subprocess.DEVNULL, env=_child_env())
            _help_cache[key] = (r.stdout or '') + (r.stderr or '')
        except Exception:
            _help_cache[key] = ''
    return _help_cache[key]


def claude_features(binary):
    h = _help(binary, ['--help'])
    m = re.search(r'--permission-mode <mode>.*?\(choices:([^)]*)\)', h, re.S)
    modes = re.findall(r'"([A-Za-z]+)"', m.group(1)) if m else []
    pp = re.search(r'--permission-prompts\b(.*?)(?:\n  -|\Z)', h, re.S)
    return {'permission_prompts_none': bool(pp and '"none"' in pp.group(1)),
            'permission_prompts_host': bool(pp and '"host"' in pp.group(1)), 'modes': modes}


def codex_features(binary):
    h = _help(binary, ['exec', '--help'])
    return {'resume': bool(re.search(r'^\s+resume\b', h, re.M))}


def _cli_mode(mode, feats):
    """Our three modes -> the CLI's names. Claude 2.1.336 has no "default" choice; its prompt-asking mode is
    "manual" (and with --permission-prompts none anything that would prompt is denied)."""
    modes = feats.get('modes') or []
    if mode == 'default' and modes and 'default' not in modes and 'manual' in modes:
        return 'manual'
    if mode == 'auto' and modes and 'auto' not in modes:
        return 'acceptEdits'            # an older CLI without auto mode
    return mode


def _child_env(run=None):
    env = {k: v for k, v in os.environ.items()
           if k in ENV_KEEP or not (k.startswith(SESSION_ENV_PREFIXES) or k in SESSION_ENV_NAMES)}
    if run:
        env['AGENT_HUB_RUN_ID'] = run['id']
        env['AGENT_HUB_RUN_TURN'] = str(run.get('turn') or 1)
    return env


def approvals_module():
    """agent_hub.approvals (track H) when installed, else None."""
    import importlib
    try:
        return importlib.import_module('agent_hub.approvals')     # honours sys.modules (tests hide or stub it)
    except ImportError:
        return None


def approve_args(cfg, run):
    """Claude arguments for permission mode `approve`: agent_hub.approvals.claude_args(run id) returns
    ['--permission-prompt-tool', 'mcp__agent_hub__approve', '--mcp-config', '<data>/runs/<id>/mcp.json'] and writes
    that mcp.json (track H)."""
    ap = approvals_module()
    if ap is None or not hasattr(ap, 'claude_args'):
        raise DispatchError(tr('Approval mode is not installed yet (agent_hub.approvals)'), 501)
    args = [str(x) for x in (ap.claude_args(run['id']) or [])]
    if '--permission-prompt-tool' not in args:
        raise DispatchError(tr('The approval mode arguments were not made (no --permission-prompt-tool)'), 500)
    return args


def uploads_dir(cfg):
    return os.path.join(_data_dir(cfg), 'uploads')


def check_images(cfg, images):
    """Absolute paths of uploaded images (agent_hub.uploads stores them in <data>/uploads/); anything outside that
    dir is refused."""
    if not images:
        return []
    if not isinstance(images, (list, tuple)) or len(images) > 20:
        raise DispatchError(tr('images must be a list of image paths (at most 20)'))
    root = os.path.realpath(uploads_dir(cfg))
    out = []
    for p in images:
        if not isinstance(p, str) or not os.path.isabs(p):
            raise DispatchError(tr('The image is not in the uploads directory'))
        real = os.path.realpath(p)
        if not real.startswith(root + os.sep):
            raise DispatchError(tr('The image is not in the uploads directory'))
        if not os.path.isfile(real):
            raise DispatchError(tr('Image not found: {v0}', v0=os.path.basename(p)))
        out.append(real)
    return out


def image_lines(images):
    """One "Attached image: <path>" line per image; Claude Code reads local image paths named in the prompt."""
    return '\n'.join(tr('Attached image: {p}', p=p) for p in images or [])


# ---------------------------------------------------------------- repos

def _git(args, cwd, timeout=15):
    try:
        return subprocess.run(['git', '-C', cwd] + list(args), capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(args, 124, '', 'timeout')
    except Exception as e:
        return subprocess.CompletedProcess(args, 127, '', str(e))


def _gh_slug(url):
    m = re.search(r'github\.com[:/]+([^/\s]+)/([^/\s]+?)(?:\.git)?/*$', (url or '').strip())
    return f'{m.group(1)}/{m.group(2)}'.lower() if m else ''


def repo_key(cfg, name):
    """Config repo key for a key, short name or owner/name; None when unknown."""
    if not name:
        return None
    n = str(name).strip().lower()
    for key, r in ((cfg or {}).get('repos') or {}).items():
        r = r or {}
        if n in (key.lower(), (r.get('short') or '').lower(), (r.get('github') or '').lower(),
                 (r.get('github') or '').split('/')[-1].lower()):
            return key
    return None


def _main_checkout(cwd):
    """The main working tree of the repo cwd belongs to (a linked worktree resolves to its main checkout)."""
    r = _git(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd, timeout=5)
    if r.returncode != 0:
        return None
    common = r.stdout.strip()
    if os.path.basename(common.rstrip('/')) != '.git':
        return None
    return os.path.dirname(common.rstrip('/'))


def infer_repo_paths(cfg, records, limit=80):
    """{repo key: main checkout path} from discovered session cwds whose origin matches config repos[].github (repos
    without github match by directory name)."""
    want = {}
    for key, r in ((cfg or {}).get('repos') or {}).items():
        want[key] = ((r or {}).get('github') or '').lower()
    cwds = []
    for rec in records or []:
        for c in (getattr(rec, 'cwd', ''), getattr(rec, 'worktree', '')):
            if c and c not in cwds and os.path.isdir(c):
                cwds.append(c)
    found, mains = {}, set()
    for c in cwds[:limit]:
        main = _main_checkout(c)
        if not main or main in mains:
            continue
        mains.add(main)
        slug = _gh_slug(_git(['remote', 'get-url', 'origin'], main, timeout=5).stdout)
        for key, gh in want.items():
            if key in found:
                continue
            if (gh and slug == gh) or (not gh and os.path.basename(main) == key):
                found[key] = main
    return found


INFER_EVERY_S = 600
_inferred_at = {}


def repo_paths(cfg, store=None, records=None, infer=False):
    """{repo key: local path or None}: config repos[].path, else the cache in config_kv, else (with records, or
    infer=True which runs discovery) inferred from session cwds and cached."""
    store = store or _store(cfg)
    cache = store.kv_get('dispatch.repo_paths', {}) or {}
    out = {}
    for key, r in ((cfg or {}).get('repos') or {}).items():
        p = os.path.expanduser((r or {}).get('path') or '')
        if p and os.path.isdir(p):
            out[key] = p
        elif cache.get(key) and os.path.isdir(cache[key]):
            out[key] = cache[key]
        else:
            out[key] = None
    missing = [k for k, v in out.items() if not v]
    if missing and records is not None and not infer:
        # the board passes its records on every poll: look again at most every INFER_EVERY_S
        if time.time() - _inferred_at.get(store.path, 0) < INFER_EVERY_S:
            return out
    if missing and (records is not None or infer):
        _inferred_at[store.path] = time.time()
        if records is None:
            from .discover import discover_all
            records, _ = discover_all(cfg)
        found = infer_repo_paths(cfg, records)
        if found:
            cache.update(found)
            store.kv_set('dispatch.repo_paths', cache)
            for k in missing:
                out[k] = found.get(k)
    return out


# ---------------------------------------------------------------- issue

def _issue_info(store, cfg, issue_id, board_fallback=True):
    """Title / key / body / project / repo of an issue from the issue table (body and repo columns are optional);
    with board_fallback the board is built once when the row is missing or lacks a title or repo."""
    db = store.db
    row = db.execute('SELECT * FROM issue WHERE id=?', (issue_id,)).fetchone()
    info = {'id': issue_id, 'key': '', 'title': '', 'body': '', 'project_id': None, 'repo': '', 'parent_id': None}
    if row:
        keys = row.keys()
        for k in ('key', 'title', 'body', 'project_id', 'repo', 'parent_id'):
            if k in keys and row[k] is not None:
                info[k] = row[k]
        if 'title_manual' in keys and row['title_manual']:
            info['title'] = row['title_manual']
    if board_fallback and (not row or not info['title'] or not info['repo']):
        try:          # the issue may exist only on the board (not snapshotted yet), or its repo only there
            from .board import build
            b = build(cfg, store=store, block_prs=None)
            bi = next((i for i in b['issues'] if i['id'] == issue_id), None)
            if bi:
                row = row or True
                for k in ('key', 'title', 'project_id', 'repo', 'body'):
                    if not info.get(k) and bi.get(k):
                        info[k] = bi[k]
        except Exception:
            pass
    if not row:
        return None
    info['project'] = ''
    if info['project_id']:
        p = db.execute('SELECT key, title, title_manual FROM project WHERE id=?', (info['project_id'],)).fetchone()
        if p:
            info['project'] = p['title_manual'] or p['title'] or p['key'] or ''
    return info


# ---------------------------------------------------------------- worktree / progress / prompt

def _slugify(s, n=24):
    s = re.sub(r'[^a-z0-9]+', '-', (s or '').lower()).strip('-')
    return s[:n].strip('-')


def _default_branch(repo):
    r = _git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], repo)
    if r.returncode == 0 and r.stdout.strip().startswith('origin/'):
        return r.stdout.strip()[len('origin/'):]
    for b in ('main', 'master', 'dev'):
        if _git(['rev-parse', '--verify', '--quiet', f'refs/remotes/origin/{b}'], repo).returncode == 0:
            return b
    return None


def parent_branch(store, issue, repo):
    """Sub-issue branch inheritance (docs/api-v3.md § H): the newest branch of a hub run of the issue's parent in the
    same repo, when that branch still exists; else None."""
    parent = (issue or {}).get('parent_id')
    if not parent:
        return None
    for run in reversed(R.all_runs(store, issue_id=parent)):
        if run.get('deleted_at'):
            continue
        for e in W.run_repos(run):
            if e.get('repo') == repo and e.get('branch') and e.get('path'):
                if _git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + e['branch']], e['path']).returncode == 0:
                    return e['branch']
    return None


def prepare_worktree(repo, slug, fetch_timeout=90, wt=None, base_ref=None, take=None):
    """Creates <repo>/.claude/worktrees/hub-<slug> (or `wt`) on hub/<slug> from origin/<default> after a fetch (a
    repo without origin: its local default branch; base_ref: that local branch, for sub-issues; take: another agent's
    work, {commit, tree, base, branch} of agent_hub.handover). Returns (worktree, branch, base, note)."""
    wt = wt or os.path.join(repo, '.claude', 'worktrees', 'hub-' + slug)
    branch = 'hub/' + slug
    note = ''
    if take:
        from .handover import apply_tree
        os.makedirs(os.path.dirname(wt), exist_ok=True)
        r = _git(['worktree', 'add', '--no-track', '-b', branch, wt, take['commit']], repo, timeout=120)
        if r.returncode != 0:
            last = (r.stderr or r.stdout or '').strip().splitlines()[-1:] or ['']
            raise DispatchError(tr("Couldn't create the worktree: {v0}", v0=last[0][:200]))
        if take.get('tree'):
            apply_tree(wt, take['tree'])
        return wt, branch, take.get('base') or take['commit'], tr('Continuing {branch} at {commit}', branch=take.get('branch') or 'HEAD', commit=take['commit'][:10])
    if base_ref:
        if _git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + base_ref], repo).returncode != 0:
            raise DispatchError(tr("The parent task's branch {base_ref} is gone", base_ref=base_ref))
        os.makedirs(os.path.dirname(wt), exist_ok=True)
        r = _git(['worktree', 'add', '--no-track', '-b', branch, wt, base_ref], repo, timeout=120)
        if r.returncode != 0:
            last = (r.stderr or r.stdout or '').strip().splitlines()[-1:] or ['']
            raise DispatchError(tr("Couldn't create the worktree: {v0}", v0=last[0][:200]))
        return wt, branch, base_ref, tr("Starting from the parent task's branch {base_ref}", base_ref=base_ref)
    if _git(['remote', 'get-url', 'origin'], repo).returncode == 0:
        default = _default_branch(repo)
        if not default:
            _git(['fetch', 'origin'], repo, timeout=fetch_timeout)
            default = _default_branch(repo)
        if not default:
            raise DispatchError(tr('No default branch on origin (none of main / master / dev)'))
        f = _git(['fetch', 'origin', default], repo, timeout=fetch_timeout)
        if f.returncode != 0:
            note = tr("Couldn't fetch origin/{default}; using the local copy", default=default)
        base = f'origin/{default}'
        if _git(['rev-parse', '--verify', '--quiet', f'refs/remotes/{base}'], repo).returncode != 0:
            raise DispatchError(tr("Couldn't get {base}", base=base))
    else:
        base = next((b for b in ('main', 'master', 'dev')
                     if _git(['rev-parse', '--verify', '--quiet', f'refs/heads/{b}'], repo).returncode == 0), None)
        if not base:
            r = _git(['symbolic-ref', '--short', 'HEAD'], repo)
            base = r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else 'HEAD'
    os.makedirs(os.path.dirname(wt), exist_ok=True)
    r = _git(['worktree', 'add', '--no-track', '-b', branch, wt, base], repo, timeout=120)
    if r.returncode != 0:
        last = (r.stderr or r.stdout or '').strip().splitlines()[-1:] or ['']
        raise DispatchError(tr("Couldn't create the worktree: {v0}", v0=last[0][:200]))
    return wt, branch, base, note


def _exclude_worktrees_dir(repo, wt):
    """A worktree under <repo>/.claude/worktrees/ would show as `?? .claude/` in the user's own checkout: list that
    directory in the repo's local exclude file unless the repo already ignores it. Local only, never committed."""
    base = os.path.join(os.path.realpath(repo), '.claude', 'worktrees')
    if not os.path.realpath(wt).startswith(base + os.sep):
        return False
    rel = os.path.relpath(os.path.realpath(wt), os.path.realpath(repo))
    if _git(['check-ignore', '-q', rel], repo, timeout=10).returncode == 0:
        return False
    return W.ensure_excluded(repo, '/.claude/worktrees/')


def prepare_progress(wt, title, kind, template=None):
    d = os.path.join(wt, '.live-progress')
    os.makedirs(d, exist_ok=True)
    tpl = os.path.expanduser(template or DEFAULT_TEMPLATE)
    if os.path.isfile(tpl) and not os.path.exists(os.path.join(d, 'index.html')):
        write_progress_page(tpl, os.path.join(d, 'index.html'))
    cj = os.path.join(d, 'config.json')
    if not os.path.exists(cj):
        with open(cj, 'w', encoding='utf-8') as fh:
            json.dump({'title': title, 'kind': kind, 'views': []}, fh, ensure_ascii=False, indent=1)
    open(os.path.join(d, 'progress.jsonl'), 'a').close()
    return d


def _template_text(cfg):
    p = _disp(cfg).get('prompt_template') or 'config/runner-prompt.md'
    p = os.path.expanduser(p)
    if not os.path.isabs(p):
        p = os.path.join(REPO_DIR, p)
    zh = os.path.splitext(p)[0] + '.zh.md'
    if lang(cfg) == 'zh' and os.path.isfile(zh):     # ui.lang = zh: the Chinese template next to the configured one
        p = zh
    with open(p, encoding='utf-8') as fh:
        text = fh.read()
    return re.sub(r'\A\s*<!--.*?-->\s*', '', text, flags=re.S)


def fill_prompt(template, values):
    """Fills only the known {placeholders}; other braces (the JSON example in the template) stay as written."""
    rx = re.compile(r'\{(' + '|'.join(PLACEHOLDERS) + r')\}')
    return rx.sub(lambda m: str(values.get(m.group(1), '')), template)


def budget_text(budget):
    """'cap $3' for a run with a budget cap, 'no cap' for one without (budget_usd null), in the interface language."""
    return tr('cap ${v0:g}', v0=float(budget)) if has_budget(budget) else tr('no cap')


def has_budget(budget):
    return isinstance(budget, (int, float)) and not isinstance(budget, bool) and budget > 0


def title_rule(run):
    """The prompt line asking the agent to name a task created without a title (empty when it has one)."""
    if (run.get('title') or '').strip():
        return ''
    ref = run.get('issue_key') or run.get('issue_id') or ''
    hub = os.path.join(REPO_DIR, 'bin', 'hub')
    return (tr('\nThis task has no title yet. After reading the description, first give it a short title (at most 20 characters) and write it back with the MCP tool set_meta (task={ref}, title=<title>; without MCP run {hub} meta --task {ref} --title "<title>"), then start the work.', ref=ref, hub=hub))


def build_prompt(cfg, run, issue_body):
    open_pr = _disp(cfg).get('open_pr_needs_approval', True)
    body = (issue_body or '').strip() or tr('(No more description; work from the title. If anything is unclear, stop and ask as rule 5 says.)')
    if (run.get('handover') or {}).get('brief'):
        body += '\n\n' + run['handover']['brief']
    if run.get('note'):
        body += tr('\n\nMore details:') + run['note'].strip()
    if run.get('images'):
        body += '\n\n' + image_lines(run['images'])
    values = {
        'key': run.get('issue_key') or tr('(none)'), 'title': run.get('title') or '', 'project': run.get('project') or tr('Unsorted'),
        'repo': run.get('repo') or '', 'worktree': run.get('worktree') or '', 'branch': run.get('branch') or '',
        'base': run.get('base') or '', 'body': body,
        'progress_dir': os.path.join(run.get('worktree') or '', '.live-progress'),
        'open_pr_rule': tr("Settings for this run: pushing and opening a PR both wait for a person's approval") if open_pr else tr('Settings for this run: once the tests pass you may push and open a PR yourself, but never merge'),
        'budget_usd': budget_text(run.get('budget_usd')),
        'title_rule': title_rule(run),
    }
    return fill_prompt(_template_text(cfg), values)


# ---------------------------------------------------------------- command lines

def _arg_roots(cfg, run):
    """Directories a profile's --add-dir may point into: the run's repos, its worktrees and the workspaces dir."""
    out = [W.workspaces_dir(cfg)]
    for e in W.run_repos(run):
        out += [e.get('path'), e.get('worktree')]
    return [x for x in out if x]


def _add_dirs(run):
    """Worktrees of a multi-repo run other than the first (cwd)."""
    return [e['worktree'] for e in (run.get('repos') or [])[1:] if e.get('worktree')]


def build_argv(cfg, run, binary, resume=False, prompt=''):
    """The agent's command line. resume = continue the stored session; a fresh session in a later turn (new-session)
    starts a new one with the budget that is left. Profile extra_args were allow-listed when saved and are checked
    again here."""
    extra = E.check_extra_args(run.get('executor') or E.RUNNER_EXECUTOR.get(run['runner'], ''),
                               run.get('extra_args') or [], roots=_arg_roots(cfg, run))
    later = int(run.get('turn') or 1) > 1
    if run['runner'] == 'claude-print':
        feats = claude_features(binary)
        approve = run['permission_mode'] == 'approve'
        argv = [binary, '-p']
        argv += ['--resume', run['session_id']] if resume else ['--session-id', run['session_id']]
        argv += ['--output-format', 'stream-json', '--verbose', '--model', run['model'],
                 '--permission-mode', _cli_mode('default' if approve else run['permission_mode'], feats)]
        if has_budget(run.get('budget_usd')):           # no budget = no limit: no --max-budget-usd at all
            budget = float(run['budget_usd'])
            if resume or later:
                budget = max(0.01, budget - float(run.get('cost_usd') or 0))
            argv += ['--max-budget-usd', f'{budget:.2f}']
        if feats['permission_prompts_none'] and not approve:
            argv += ['--permission-prompts', 'none']
        elif approve and feats.get('permission_prompts_host'):
            # say "host" explicitly so prompts go to the approve tool whatever the CLI's default. (A user
            # PermissionRequest hook still runs first and can deny headless sessions outright — see chat.HOOK_DENY.)
            argv += ['--permission-prompts', 'host']
        for d in _add_dirs(run):
            argv += ['--add-dir', d]
        own = run.get('profile_mcp_config')
        if approve:
            ap = list(run.get('_approve_args') or [])
            if own and '--mcp-config' in ap:          # one --mcp-config flag carries both files
                i = ap.index('--mcp-config') + 2
                ap = ap[:i] + [own] + ap[i:]
                own = None
            argv += ap
        if own:
            argv += ['--mcp-config', own]
        return argv + extra
    if run['runner'] == 'codex-exec':
        last = os.path.join(run['run_dir'], 'last.md')
        if resume:
            return [binary, 'exec', 'resume', '--json', '-m', run['model'], '-o', last, run['session_id'], '-']
        sandbox = 'read-only' if run['permission_mode'] == 'plan' else 'workspace-write'
        argv = [binary, 'exec', '--json', '-m', run['model'], '-C', run['worktree'], '-s', sandbox, '-o', last]
        for d in _add_dirs(run):
            argv += ['--add-dir', d]
        return argv + extra + ['-']
    return E.build_argv(run.get('executor') or run['runner'], binary, model=run.get('model') or '', prompt=prompt,
                        session=run.get('session_id'), resume=resume, add_dirs=_add_dirs(run), extra_args=extra)


# ---------------------------------------------------------------- stream reading

class Scan:
    """What one turn of a run's stream has said so far. Fed incrementally (pos = bytes consumed)."""

    def __init__(self, start=0):
        self.pos = start
        self.session_id = ''
        self.model = ''
        self.last_text = ''
        self.result = None
        self.failed = ''
        self.errors = []
        self.tokens = None

    def feed(self, j):
        t = j.get('type')
        if (t == 'system' and j.get('subtype') in ('init', 'session_start')) or t == 'init':
            self.session_id = j.get('session_id') or self.session_id
            self.model = j.get('model') or self.model
        elif t == 'assistant':
            texts = [b.get('text') or '' for b in _content(j) if b.get('type') == 'text' and b.get('text')]
            if texts:
                self.last_text = '\n'.join(texts).strip()
            self.session_id = self.session_id or j.get('session_id') or ''
        elif t == 'result':
            self.result = j
            self.session_id = j.get('session_id') or self.session_id
            if isinstance(j.get('result'), str) and j['result'].strip():
                self.last_text = j['result'].strip()
        elif t == 'thread.started':                       # codex exec --json
            self.session_id = j.get('thread_id') or self.session_id
        elif t in ('item.completed', 'item.updated'):
            it = j.get('item') or {}
            if it.get('type') in ('agent_message', 'assistant_message') and it.get('text'):
                self.last_text = it['text'].strip()
        elif t == 'turn.completed':
            self.tokens = j.get('usage') or self.tokens
        elif t == 'turn.failed':
            self.failed = ((j.get('error') or {}).get('message') if isinstance(j.get('error'), dict) else str(j.get('error') or '')) or 'turn.failed'
        elif t == 'error':
            self.errors.append(str(j.get('message') or j.get('error') or '')[:300])


def _content(j):
    m = j.get('message') if isinstance(j.get('message'), dict) else {}
    c = m.get('content')
    return [b for b in c if isinstance(b, dict)] if isinstance(c, list) else []


_scans = {}


def scan_run(run):
    """Scan of the run's current turn, read incrementally from stream.jsonl."""
    path = os.path.join(run.get('run_dir') or '', 'stream.jsonl')
    key = (run['id'], run.get('turn') or 1)
    sc = _scans.get(key)
    if sc is None:
        for k in [k for k in _scans if k[0] == run['id']]:
            _scans.pop(k, None)
        sc = _scans[key] = Scan(int(run.get('stream_offset') or 0))
    try:
        with open(path, 'rb') as fh:
            fh.seek(sc.pos)
            data = fh.read()
    except OSError:
        return sc
    end = data.rfind(b'\n')
    if end < 0:
        return sc
    for line in data[:end].splitlines():
        try:
            j = json.loads(line)
        except Exception:
            continue
        if isinstance(j, dict):
            sc.feed(j)
    sc.pos += end + 1
    return sc


def _needs_of(text):
    t = (text or '').strip()
    if NEEDS_RX.match(t):
        return NEEDS_RX.sub('', t, count=1).strip()[:400] or t[:400]
    return ''


def _progress_needs(wt):
    """The last progress.jsonl line, when it starts with the needs-you marker and the run has not written DONE after it."""
    p = os.path.join(wt or '', '.live-progress', 'progress.jsonl')
    try:
        with open(p, 'rb') as fh:
            lines = [x for x in fh.read().splitlines() if x.strip()]
    except OSError:
        return ''
    if not lines:
        return ''
    try:
        j = json.loads(lines[-1])
    except Exception:
        return ''
    if not isinstance(j, dict) or j.get('status') == 'DONE':
        return ''
    return _needs_of(j.get('text') or '')


def _short(s, n=400):
    s = ' '.join(str(s or '').split())
    return s if len(s) <= n else s[:n - 1] + '…'


def _tool_input(name, inp):
    if not isinstance(inp, dict):
        return _short(inp, 160)
    for k in ('command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt'):
        if inp.get(k):
            return _short(inp[k], 160)
    return _short(json.dumps(inp, ensure_ascii=False), 160)


def summarize_line(j, ts=None):
    """One stream event -> a list of log entries {ts, kind, text} (text ≤ 400 chars, never raw tool output)."""
    t = j.get('type')
    ts = j.get('timestamp') or ts
    out = []
    if t == 'hub':
        out.append({'ts': j.get('ts') or ts, 'kind': 'system', 'text': _short(j.get('text'))})
    elif t == 'system' and j.get('subtype') == 'init':
        out.append({'ts': ts, 'kind': 'system', 'text': _short(tr('Session started · model {v0} · permissions {v1}', v0=j.get('model') or '?', v1=j.get('permissionMode') or '?'))})
    elif t == 'assistant':
        for b in _content(j):
            if b.get('type') == 'text' and (b.get('text') or '').strip():
                out.append({'ts': ts, 'kind': 'text', 'text': _short(b['text'])})
            elif b.get('type') == 'tool_use':
                out.append({'ts': ts, 'kind': 'tool', 'text': _short(tr('{v0} · {v1}', v0=b.get('name') or tr('Tool'), v1=_tool_input(b.get('name'), b.get('input'))))})
    elif t == 'user':
        for b in _content(j):
            if b.get('type') == 'tool_result' and b.get('is_error'):
                c = b.get('content')
                if isinstance(c, list):
                    c = ' '.join(x.get('text') or '' for x in c if isinstance(x, dict))
                out.append({'ts': ts, 'kind': 'error', 'text': _short(tr('Tool error: ') + str(c or ''), 300)})
    elif t == 'result':
        cost = j.get('total_cost_usd')
        bits = [tr('error ') + str(j.get('subtype') or '') if j.get('is_error') else tr('done')]
        if isinstance(cost, (int, float)):
            bits.append(tr('cost ${cost:.2f}', cost=cost))
        if j.get('num_turns'):
            bits.append(tr('{v0} turns', v0=j['num_turns']))
        if j.get('duration_ms'):
            bits.append(tr('{v0} s', v0=int(j['duration_ms']) // 1000))
        out.append({'ts': ts, 'kind': 'result' if not j.get('is_error') else 'error', 'text': _short(tr('Finished: ') + punct('comma').join(bits))})
    elif t == 'thread.started':
        out.append({'ts': ts, 'kind': 'system', 'text': _short(tr('Codex session started · {v0}', v0=j.get('thread_id') or ''))})
    elif t == 'item.completed':
        it = j.get('item') or {}
        ty = it.get('type')
        if ty in ('agent_message', 'assistant_message'):
            out.append({'ts': ts, 'kind': 'text', 'text': _short(it.get('text'))})
        elif ty == 'command_execution':
            out.append({'ts': ts, 'kind': 'tool', 'text': _short(tr('Command · {v0}', v0=it.get('command') or '') +
                                                                 (tr(' (exit code {v0})', v0=it['exit_code']) if it.get('exit_code') else ''))})
        elif ty == 'file_change':
            paths = [c.get('path') for c in it.get('changes') or [] if isinstance(c, dict)]
            out.append({'ts': ts, 'kind': 'tool', 'text': _short(tr('Edit files · ') + ', '.join(p for p in paths if p))})
        elif ty == 'mcp_tool_call':
            out.append({'ts': ts, 'kind': 'tool', 'text': _short(f"{it.get('server') or ''} {it.get('tool') or ''}".strip())})
        elif ty == 'web_search':
            out.append({'ts': ts, 'kind': 'tool', 'text': _short(tr('Search · ') + str(it.get('query') or ''))})
        elif ty == 'error':
            out.append({'ts': ts, 'kind': 'error', 'text': _short(it.get('message'))})
    elif t == 'turn.completed':
        u = j.get('usage') or {}
        out.append({'ts': ts, 'kind': 'result', 'text': _short(tr('Finished: done, {v0} input tokens, {v1} output tokens', v0=u.get('input_tokens', 0), v1=u.get('output_tokens', 0)))})
    elif t in ('turn.failed', 'error'):
        e = j.get('error')
        msg = e.get('message') if isinstance(e, dict) else (e or j.get('message'))
        out.append({'ts': ts, 'kind': 'error', 'text': _short(tr('Error: ') + str(msg or ''))})
    return out


def summarize_stream(path, max_bytes=8 << 20):
    entries = []
    try:
        size = os.path.getsize(path)
        with open(path, 'rb') as fh:
            if size > max_bytes:
                fh.seek(size - max_bytes)
                fh.readline()
            data = fh.read()
    except OSError:
        return entries
    ts = None
    for line in data.splitlines():
        if not line.strip():
            continue
        try:
            j = json.loads(line)
        except Exception:
            entries.append({'ts': ts, 'kind': 'system', 'text': _short(line.decode('utf-8', 'replace'))})
            continue
        if not isinstance(j, dict):
            continue
        if j.get('type') == 'hub':
            ts = j.get('ts') or ts
        entries.extend(summarize_line(j, ts))
    return entries


_STDERR_NOISE = re.compile(r'\bWARN(ING)?\b|codex_mcp_startup|failed to load skill|^- To |approval', re.I)


def _stderr_tail(run, n=5):
    p = os.path.join(run.get('run_dir') or '', 'stderr.log')
    try:
        with open(p, 'rb') as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - 8192))
            lines = fh.read().decode('utf-8', 'replace').splitlines()
    except OSError:
        return []
    return [x for x in lines if x.strip()][-n:]


# ---------------------------------------------------------------- processes

_lock = threading.RLock()
_procs = {}            # run id -> Popen (runs this process started)

# A run's state says "ended" a moment before its cleanup script is started (the state is the claim that stops two
# threads closing the same run, so it has to come first). Whoever removes the worktree must not act in that moment:
# it would find no cleanup process to wait for, and the script would then be skipped or run in a half-removed tree.
_closing = collections.Counter()      # run id -> threads between "state written" and "cleanup started"
_closing_cv = threading.Condition()


class _Closing:
    def __init__(self, run_id):
        self.run_id = run_id

    def __enter__(self):
        with _closing_cv:
            _closing[self.run_id] += 1

    def __exit__(self, *exc):
        with _closing_cv:
            _closing[self.run_id] -= 1
            if _closing[self.run_id] <= 0:
                del _closing[self.run_id]
            _closing_cv.notify_all()


def wait_closed(run_id, timeout=60):
    """Returns once no thread is in the middle of closing this run (ended state written, cleanup script not yet
    started). True when it is settled, False when the wait ran out."""
    end = time.time() + timeout
    with _closing_cv:
        while _closing.get(run_id):
            left = end - time.time()
            if left <= 0:
                return False
            _closing_cv.wait(left)
    return True
_recovered = set()     # db paths whose running runs were re-checked in this process


def _alive(run):
    pid = run.get('pid')
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:
        return not run.get('pgid') or os.getpgid(pid) == run['pgid']
    except OSError:
        return False


def _group_alive(pgid):
    try:
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _kill_group(run, grace=3.0):
    pgid = run.get('pgid') or run.get('pid')
    if not pgid:
        return
    try:
        os.killpg(pgid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        return
    deadline = time.time() + grace
    p = _procs.get(run['id'])
    while time.time() < deadline:
        if p is not None:
            p.poll()
        if not _group_alive(pgid):
            break
        time.sleep(0.05)
    else:
        try:
            os.killpg(pgid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
    if p is not None:
        try:
            p.wait(timeout=2)
        except Exception:
            pass


def _event(store, kind, run, text, major=False, tag='', detail=''):
    store.add_event(kind, f"issue:{run['issue_id']}", text, major=major, data={'detail': detail} if detail else None,
                    dedupe=f"run|{run['id']}|{run.get('turn') or 1}|{tag or kind}")


def _title(run, n=40):
    t = (run.get('title') or run.get('issue_key') or run['id']).strip()
    return t if len(t) <= n else t[:n - 1] + '…'


def _fail(store, run, error, only_state=('starting', 'running')):
    if R.update(store, run['id'], only_state=only_state, state='failed', error=error, ended_at=time.time()):
        _event(store, 'run_failed', run, tr('Failed · {v0}: {error}', v0=_title(run), error=error)[:200],
               detail=_short(error, 160))


def _bin(cfg, run):
    if run['runner'] in ('claude-print', 'codex-exec'):
        return runner_bin(cfg, run['runner'])
    return E.find_bin(cfg, run.get('executor') or run['runner'])


def _bin_name(run):
    return {'claude-print': 'claude', 'codex-exec': 'codex'}.get(run['runner']) or run.get('executor') or run['runner']


def _hub_line(rd, text, **kw):
    with open(os.path.join(rd, 'stream.jsonl'), 'ab') as fh:
        fh.write((json.dumps(dict({'type': 'hub', 'ts': time.time(), 'text': text}, **kw), ensure_ascii=False) + '\n').encode())


def _prepare(store, cfg, run, rd):
    """Turn 1: worktree(s), local exclude, copy_files, progress dir, prompt. Multi-repo runs get one worktree per
    repo under workspaces_dir/<slug>/<repo>; the first is the agent's cwd."""
    entries = list(run.get('repos') or []) or [{'repo': run['repo'], 'path': run['repo_path']}]
    multi = len(entries) > 1
    notes = []
    issue = _issue_info(store, cfg, run['issue_id'], board_fallback=False) or {}
    for n, e in enumerate(entries):
        target = (os.path.join(W.workspaces_dir(cfg), run['slug'], e['repo']) if multi
                  else os.path.join(e['path'], '.claude', 'worktrees', 'hub-' + run['slug']))
        e['worktree'] = target
        _record_worktrees(store, run, entries, multi)      # owned before `git worktree add`: orphan clean-up skips it
        wt, branch, base, note = prepare_worktree(e['path'], run['slug'], wt=target,
                                                  base_ref=run.get('base_from') or parent_branch(store, issue, e['repo']),
                                                  take=((run.get('handover') or {}).get('repos') or {}).get(e['repo']))
        e.update(worktree=wt, branch=branch, base=base)
        _record_worktrees(store, run, entries, multi)
        if note:
            notes.append(note)
        W.ensure_excluded(wt)
        _exclude_worktrees_dir(e['path'], wt)
        files = S.repo_conf(cfg, e['repo']).get('copy_files') or []
        if files:
            written = []
            copied, missing, failed = W.copy_files(e['path'], wt, files, copied_files=written)
            for f in written:                 # never committed by `git add -A`
                W.ensure_excluded(wt, '/' + f.replace(os.sep, '/'))
            if copied:
                notes.append(tr('Copied {v0} from the main checkout', v0=', '.join(copied)))
            if missing:
                notes.append(tr('{v0} not in the main checkout; not copied', v0=', '.join(missing)))
            if failed:
                notes.append(tr('Not copied: ') + punct('comma').join(p + punct('lparen') + why + punct('rparen') for p, why in failed))
    first = entries[0]
    wt, branch, base = first['worktree'], first['branch'], first['base']
    kind = 'ui' if (run.get('side') or '').lower() in FRONT_SIDES else 'backend'
    prepare_progress(wt, f"{run.get('issue_key') or ''} {run.get('title') or ''}".strip(), kind,
                     _disp(cfg).get('progress_template'))
    fields = dict(worktree=wt, branch=branch, base=base, run_dir=rd)
    if multi:
        fields['repos'] = entries
    run.update(fields)
    R.update(store, run['id'], **fields)
    prompt = build_prompt(cfg, run, issue.get('body') or '')
    if multi:
        prompt += tr('\n\nThis run spans several repos, each with its own worktree:\n') + '\n'.join(
            tr('- {v0}: {v1} (branch {v2})', v0=e['repo'], v1=e['worktree'], v2=e['branch']) for e in entries)
    with open(os.path.join(rd, 'prompt.md'), 'w', encoding='utf-8') as fh:
        fh.write(prompt)
    if notes:
        run['_note'] = punct('semi').join(notes)


def _record_worktrees(store, run, entries, multi):
    first = entries[0]
    fields = {'worktree': first.get('worktree'), 'branch': first.get('branch'), 'base': first.get('base')}
    if multi:
        fields['repos'] = [dict(e) for e in entries]
    run.update(fields)
    R.update(store, run['id'], **fields)


def _launch(store, cfg, run):
    """Starts a run already claimed as `starting`. Turn 1 builds the worktree(s) and the prompt and, when a repo has a
    setup_script, starts it first (phase `setup`; tick() starts the agent once every setup exited 0). Later turns
    resume the stored session (or start a fresh one for new-session) with the queued message."""
    turn = int(run.get('turn') or 1)
    if not _bin(cfg, run):
        return _fail(store, run, tr('Cannot find the ') + _bin_name(run) + tr(' command'))
    rd = run.get('run_dir') or R.run_dir(_data_dir(cfg), run['id'])
    os.makedirs(rd, exist_ok=True)
    run['run_dir'] = rd
    if turn == 1 and run.get('phase') not in ('agent',):
        try:
            _prepare(store, cfg, run, rd)
            if run.get('_note'):
                _hub_line(rd, tr('Preparing · ') + run['_note'])
            setups = W.start_scripts(store, cfg, run, 'setup', _child_env(run))
        except DispatchError as e:
            return _fail(store, run, e.message)
        except Exception as e:
            return _fail(store, run, tr('Preparation failed: {v0}: {v1}', v0=type(e).__name__, v1=str(e)[:160]))
        if setups:
            R.update(store, run['id'], only_state='starting', phase='setup')
            _hub_line(rd, tr('Running the setup script · ') + punct('list').join(_short(_proc_repo(p), 40) for p in setups))
            return
    _start_agent(store, cfg, run)


def _proc_repo(p):
    try:
        return json.loads(p.get('note') or '{}').get('repo') or p['kind']
    except Exception:
        return p['kind']


def _start_agent(store, cfg, run):
    turn = int(run.get('turn') or 1)
    if turn > 1 and R.processes(store, run_id=run['id'], kind='cleanup', states=('running',)):
        # the last turn's cleanup script is still running in this worktree: start once it is done
        R.update(store, run['id'], only_state='starting', phase='cleanup_wait')
        return
    fresh = bool(run.get('fresh'))
    resume = turn > 1 and not fresh
    binary = _bin(cfg, run)
    if not binary:
        return _fail(store, run, tr('Cannot find the ') + _bin_name(run) + tr(' command'))
    rd = run['run_dir']
    try:
        if turn == 1:
            pfile = os.path.join(rd, 'prompt.md')
            with open(pfile, encoding='utf-8') as fh:
                prompt = fh.read()
        else:
            if not run.get('worktree') or not os.path.isdir(run['worktree']):
                raise DispatchError(tr("The worktree is gone; can't continue"))
            prompt = run.get('message') or ''
            pfile = os.path.join(rd, f"prompt-{turn}.md")
            with open(pfile, 'w', encoding='utf-8') as fh:
                fh.write(prompt)
        if run['permission_mode'] == 'approve':
            run['_approve_args'] = approve_args(cfg, run)
            ap = run['_approve_args']
            if '--mcp-config' in ap and ap.index('--mcp-config') + 1 < len(ap):
                run['mcp_config'] = ap[ap.index('--mcp-config') + 1]
                R.update(store, run['id'], mcp_config=run['mcp_config'])
        argv = build_argv(cfg, run, binary, resume=resume, prompt=prompt)
        stream = os.path.join(rd, 'stream.jsonl')
        offset = os.path.getsize(stream) if os.path.exists(stream) else 0
        marker = {'type': 'hub', 'subtype': 'turn', 'turn': turn, 'ts': time.time(),
                  **({'message': prompt, 'fresh': bool(fresh)} if turn > 1 else {}),
                  'text': ((tr('New session · turn {turn} · you said: {prompt}', turn=turn, prompt=prompt) if fresh else tr('Turn {turn} · you said: {prompt}', turn=turn, prompt=prompt)) if turn > 1
                           else tr('Dispatch · {v0} · budget {v1} · permissions {v2}', v0=run.get('label') or run['profile'], v1=budget_text(run.get('budget_usd')), v2=run['permission_mode'])
                           + (f" · {run['_note']}" if run.get('_note') else ''))}
        with open(stream, 'ab') as fh:
            fh.write((json.dumps(marker, ensure_ascii=False) + '\n').encode())
        meta = dict(R.to_json(run), argv=[os.path.basename(argv[0])] + argv[1:], prompt_file=pfile)
        with open(os.path.join(rd, 'meta.json'), 'w', encoding='utf-8') as fh:
            json.dump(meta, fh, ensure_ascii=False, indent=1)
        with open(pfile, 'rb') as fin, open(stream, 'ab') as fout, open(os.path.join(rd, 'stderr.log'), 'ab') as ferr:
            p = subprocess.Popen(argv, cwd=run['worktree'], stdin=fin, stdout=fout, stderr=ferr,
                                 start_new_session=True, env=_child_env(run), close_fds=True)
    except E.ExecutorError as e:
        return _fail(store, run, e.message)
    except DispatchError as e:
        return _fail(store, run, e.message)
    except Exception as e:
        return _fail(store, run, tr("Couldn't start: {v0}: {v1}", v0=type(e).__name__, v1=str(e)[:160]))
    _procs[run['id']] = p
    now = time.time()
    sess = [dict(x) for x in (run.get('sessions') or []) if isinstance(x, dict)]
    if turn == 1 or fresh or not sess:
        sess.append({'session_id': run.get('session_id'), 'started_at': now, 'turns': 1})
    else:
        sess[-1]['turns'] = int(sess[-1].get('turns') or 0) + 1
    ok = R.update(store, run['id'], only_state='starting', state='running', pid=p.pid, pgid=p.pid,
                  started_at=run.get('started_at') or now, stream_offset=offset, exit_code=None, phase='agent',
                  fresh=0, sessions=sess)
    if not ok:      # stopped while it was starting
        run.update(pid=p.pid, pgid=p.pid)
        _kill_group(run)
        _procs.pop(run['id'], None)
        return
    R.proc_insert(store, {'id': 'p_' + uuid.uuid4().hex[:10], 'run_id': run['id'], 'wid': R.workspace_id(run['id']),
                          'kind': 'agent', 'state': 'running', 'pid': p.pid, 'pgid': p.pid,
                          'cmd': json.dumps([os.path.basename(argv[0])] + argv[1:], ensure_ascii=False),
                          'cwd': run['worktree'], 'log': stream, 'note': json.dumps({'turn': turn})})
    if turn == 1:
        _event(store, 'major', run, tr('Started · {v0} ({v1})', v0=_title(run), v1=run.get('label') or run['profile']), tag='start')


def _close_agent_proc(store, run, rc, state=None):
    for p in R.processes(store, run_id=run['id'], kind='agent', states=('running',)):
        R.proc_update(store, p['id'], only_state='running', state=state or 'exited', exit=rc, ended_at=time.time())


def _after_agent(store, cfg, run):
    """cleanup_script of each repo after the agent's process ended (fire and forget; reaped by tick)."""
    try:
        run = R.get(store, run['id']) or run
        if run.get('worktree') and os.path.isdir(run['worktree']):
            W.start_scripts(store, cfg, run, 'cleanup', _child_env(run))
    except Exception as e:
        print(f'agent-hub dispatch: cleanup failed: {type(e).__name__}: {e}', file=sys.stderr)


def _check_setup(store, cfg, run):
    """A run in phase `setup`: start the agent once every setup process exited 0; fail it when one did not."""
    procs = R.processes(store, run_id=run['id'], kind='setup')
    if any(p['state'] == 'running' for p in procs):
        return
    bad = [p for p in procs if p['state'] != 'exited' or p.get('exit') != 0]
    if bad:
        p = bad[0]
        tail = [x for x in R.log_tail(p.get('log'), 20) if not x.startswith('[agent-hub]')][-1:]
        limit = W._timeout(cfg, 'setup')
        why = tr('exit code {v0}', v0=p.get('exit')) if p['state'] == 'exited' else {
            'lost': tr('process lost (server restarted?)'), 'stopped': tr('stopped'),
            'timeout': tr('timed out ({limit:g} s)', limit=limit)}.get(p['state'], p['state'])
        return _fail(store, run, tr('Setup script failed ({v0}, {why})', v0=_proc_repo(p), why=why) + (punct('colon') + tail[0][:160] if tail else ''),
                     only_state='starting')
    if R.update(store, run['id'], only_state='starting', phase='agent'):
        run = R.get(store, run['id'])
        _start_agent(store, cfg, run)


def _finish(store, cfg, run, rc, lost=None):
    lost = lost or tr('The process exited with no result')
    sc = scan_run(run)
    res = sc.result
    turn_cost = float(res.get('total_cost_usd') or 0) if isinstance(res, dict) else 0.0
    cost = float(run.get('cost_usd') or 0) + turn_cost
    text = sc.last_text
    if run['runner'] == 'codex-exec' and not text:
        try:
            with open(os.path.join(run.get('run_dir') or '', 'last.md'), encoding='utf-8') as fh:
                text = fh.read().strip()
        except OSError:
            pass
    needs = _needs_of(text) or _progress_needs(run.get('worktree'))
    fields = {'cost_usd': cost, 'last_text': (text or '')[:2000], 'needs': needs, 'exit_code': rc,
              'ended_at': time.time(), 'session_id': sc.session_id or run.get('session_id')}
    sess = [dict(x) for x in (run.get('sessions') or []) if isinstance(x, dict)]
    if sess and not sess[-1].get('session_id') and fields['session_id']:
        sess[-1]['session_id'] = fields['session_id']        # codex: the thread id arrives in the stream
        fields['sessions'] = sess
    if sc.tokens:
        fields['tokens'] = sc.tokens
    budget_hit = False
    if isinstance(res, dict) and res.get('is_error'):
        sub = str(res.get('subtype') or '')
        budget_hit = 'budget' in sub
        err = (tr('The budget ran out (${cost:.2f} / {v1})', cost=cost, v1=budget_text(run.get('budget_usd'))) if budget_hit
               else tr('Agent error: {v0}', v0=sub or tr('unknown')))
        state = 'failed'
    elif sc.failed:
        state, err = 'failed', tr('Codex error: {v0}', v0=sc.failed[:200])
    elif rc not in (0, None):
        lines = _stderr_tail(run, 20)
        tail = ([x for x in lines if not _STDERR_NOISE.search(x)] or lines)[-1:]   # skip CLI start-up noise
        state, err = 'failed', tr('Process exit code {rc}', rc=rc) + (punct('colon') + tail[0][:160] if tail else '')
    elif rc is None and res is None and not (run['runner'] == 'codex-exec' and (sc.tokens or text)):
        state, err = 'failed', lost
    else:
        state, err = 'done', None
    fields.update(state=state, error=err)
    with _Closing(run['id']):
        if not R.update(store, run['id'], only_state='running', **fields):
            return
        ex = E.RUNNER_EXECUTOR.get(run.get('runner') or '')
        if state == 'done':
            H.note_ok(store, ex)
        elif err:
            H.note_failure(store, ex, err)
        _close_agent_proc(store, run, rc, 'exited' if rc is not None else 'lost')
        run = dict(run, **fields)
        _after_agent(store, cfg, run)
    if state == 'failed':
        _event(store, 'run_failed', run, (tr('Budget used up · {v0}', v0=_title(run)) if budget_hit else tr('Failed · {v0}: {err}', v0=_title(run), err=err))[:200],
               detail=_short(tr('Budget used up') if budget_hit else err, 160))
    elif needs:
        _event(store, 'needs_attention', run, tr('Needs you · {v0}: {v1}', v0=_title(run), v1=_short(needs, 60)), tag='needs',
               detail=_short(needs, 160))
    elif not (R.reworking(run.get('rework')) and R.fixing(run['rework'])):      # one notice when auto rework gives up, none per round
        _event(store, 'run_done', run, tr('Finished · {v0}', v0=_title(run)) + (punct('lparen') + f'${cost:.2f}' + punct('rparen') if cost else ''))


def _live_update(store, run):
    sc = scan_run(run)
    fields = {}
    if sc.session_id and sc.session_id != run.get('session_id'):
        fields['session_id'] = sc.session_id
    if sc.last_text and sc.last_text[:2000] != (run.get('last_text') or ''):
        fields['last_text'] = sc.last_text[:2000]
        needs = _needs_of(sc.last_text)
        if needs != (run.get('needs') or ''):
            fields['needs'] = needs
            if needs:
                _event(store, 'needs_attention', run, tr('Needs you · {v0}: {v1}', v0=_title(run), v1=_short(needs, 60)), tag='needs',
                       detail=_short(needs, 160))
    if fields:
        R.update(store, run['id'], only_state='running', **fields)


def recover(store, cfg):
    """Server start-up: runs marked running whose process is gone are closed (from their stream's result when the
    process finished while the server was down, else failed); half-started runs fail."""
    now = time.time()
    for run in R.all_runs(store, states=('running',)):
        if run['id'] in _procs or _alive(run):
            continue
        _finish(store, cfg, run, None, lost=tr('The process was gone when the server restarted'))
    for run in R.all_runs(store, states=('starting',)):
        if run.get('phase') in ('setup', 'cleanup_wait'):
            continue            # tick() checks its setup / cleanup processes (a lost one fails the run)
        if run['id'] not in _procs and now - float(run.get('updated_at') or 0) > 120:
            _fail(store, run, tr('Start interrupted (server restarted)'), only_state='starting')


def _is_writer(run):
    return run.get('permission_mode') != 'plan'


def tick(cfg=None):
    """One scheduler pass: reap, then start queued runs within the caps. Safe to call from any thread."""
    with _lock:
        # read the config only once the lock is held: a pass that loaded it before waiting here could launch a run
        # created meanwhile with a config from before an edit (a setup_script written just before the dispatch)
        cfg = cfg or _load_cfg()
        store = _store(cfg)
        if store.path not in _recovered:
            _recovered.add(store.path)
            recover(store, cfg)
        W.reap(store, cfg)
        for run in R.all_runs(store, states=('starting',)):
            if run.get('phase') == 'setup':
                _check_setup(store, cfg, run)
            elif run.get('phase') == 'cleanup_wait':
                if not R.processes(store, run_id=run['id'], kind='cleanup', states=('running',)):
                    _start_agent(store, cfg, run)
        for run in R.all_runs(store, states=('running',)):
            p = _procs.get(run['id'])
            if p is not None:
                rc = p.poll()
                if rc is None:
                    _live_update(store, run)
                    continue
                _procs.pop(run['id'], None)
                _finish(store, cfg, run, rc)
            elif _alive(run):
                _live_update(store, run)
            else:
                _finish(store, cfg, run, None)
        for run in R.all_runs(store, states=('done', 'failed')):
            if pending_of(run):
                _send_pending(store, cfg, run)
        for rid, p in list(_procs.items()):
            if p.poll() is not None:
                r = R.get(store, rid)
                if not r or r['state'] != 'running':
                    _procs.pop(rid, None)
        cap_g, cap_repo = _caps(cfg)
        active = R.all_runs(store, states=('starting', 'running'))
        n = len(active)
        writers = collections.Counter(r['repo'] for r in active if _is_writer(r))
        for run in R.all_runs(store, states=('queued',)):
            if n >= cap_g:
                break
            w = _is_writer(run)
            if w and writers[run['repo']] >= cap_repo:
                continue
            if not R.update(store, run['id'], only_state='queued', state='starting'):
                continue
            n += 1
            if w:
                writers[run['repo']] += 1
            run['state'] = 'starting'
            _launch(store, cfg, run)


_sched = {'thread': None, 'stop': None, 'cfg': None}
_sched_lock = threading.Lock()


def ensure_scheduler(cfg=None, interval=None):
    """Starts the scheduler thread once per process (idempotent). Every `interval` s (dispatch.tick_seconds, 2) it
    runs tick(). The latest cfg given wins; without one each tick reloads the config."""
    with _sched_lock:
        if cfg is not None:
            _sched['cfg'] = cfg
        t = _sched['thread']
        if t is not None and t.is_alive():
            return t
        stop_ev = threading.Event()
        try:
            every = float(interval or _disp(cfg or _load_cfg()).get('tick_seconds') or 2)
        except Exception:
            every = 2.0

        def loop():
            while not stop_ev.is_set():
                try:
                    tick(_sched['cfg'])
                except Exception as e:      # keep going; the next pass retries
                    print(f'agent-hub dispatch: tick failed: {type(e).__name__}: {e}', file=sys.stderr)
                stop_ev.wait(every)

        t = threading.Thread(target=loop, name='agent-hub-dispatch', daemon=True)
        _sched.update(thread=t, stop=stop_ev)
        t.start()
        return t


def stop_scheduler(timeout=5):
    """Stops the scheduler thread (tests, shutdown). Running agent processes are left alone."""
    with _sched_lock:
        t, ev = _sched['thread'], _sched['stop']
        _sched.update(thread=None, stop=None, cfg=None)
    if ev:
        ev.set()
    if t:
        t.join(timeout)


# ---------------------------------------------------------------- public API

def capabilities(cfg=None, records=None):
    """The board's `capabilities` block (docs/api-v2.md "Board additions"). records (the board's discovered sessions)
    let it infer repo paths; without them only config paths and the cache are used (no discovery here)."""
    cfg = cfg or _load_cfg()
    store = _store(cfg)
    disp = _disp(cfg)
    paths = repo_paths(cfg, store, records)
    bins = {}
    active = R.all_runs(store, states=R.ACTIVE)
    cap_g, cap_repo = _caps(cfg)
    sick = H.blocked(store)
    profiles = []
    for name, prof in (disp.get('profiles') or {}).items():
        if not isinstance(prof, dict):
            continue            # a profile removed in the settings page (null in the user's config)
        ex = E.executor_of(prof)
        if ex not in bins:
            bins[ex] = E.find_bin(cfg, ex) if E.known(ex) else None
        mine = [r for r in active if r['profile'] == name]
        profiles.append({'name': name, 'label': prof.get('label') or name, 'model': prof.get('model') or '',
                         'runner': prof.get('runner') or E.EXECUTOR_RUNNER.get(ex, ex), 'executor': ex,
                         'use_for': prof.get('use_for') or '',
                         'cap': int(prof.get('cap') or cap_g),
                         'running': sum(1 for r in mine if r['state'] in ('starting', 'running')),
                         'queued': sum(1 for r in mine if r['state'] == 'queued'),
                         'available': bool(bins.get(ex)), 'blocked': sick.get(ex)})
    repos = [{'name': k, 'short': (r or {}).get('short') or k, 'side': (r or {}).get('side') or '', 'path': paths.get(k)}
             for k, r in (cfg.get('repos') or {}).items()]
    has_bin = any(p['available'] for p in profiles)
    has_repo = any(r['path'] for r in repos)
    note = '' if has_bin and has_repo else (tr('No claude / codex command found') if not has_bin else tr('No local path found for any repo'))
    mode = disp.get('permission_mode') or 'acceptEdits'
    return {
        'write': True, 'dispatch': bool(has_bin and has_repo), 'dispatch_note': note, 'profiles': profiles,
        # `approve` shows once agent_hub.approvals (track H) is installed; without it a start answers 501
        'permission_modes': list(BASE_MODES) + (['approve'] if approvals_module() else []),
        'default_profile': disp.get('default_profile') or (profiles[0]['name'] if profiles else ''),
        'default_budget_usd': disp.get('budget_usd'), 'max_budget_usd': _max_budget(cfg),
        'default_permission_mode': mode if mode in PERMISSION_MODES else 'acceptEdits',
        'caps': {'global': cap_g, 'per_repo_writer': cap_repo},
        'repos': repos,
        'switches': {k: bool(v) for k, v in (cfg.get('switches') or {}).items() if not k.startswith('_')},
    }


def _budget(cfg, budget_usd):
    """A run's budget cap in dollars, or None for no limit: an empty budget falls back to dispatch.budget_usd and,
    when that is null too (the default), the run has no cap (no --max-budget-usd). Non-numbers and values ≤ 0 or
    above dispatch.max_budget_usd are refused."""
    if budget_usd is None or budget_usd == '':
        budget_usd = _disp(cfg).get('budget_usd')
    if budget_usd is None or budget_usd == '':
        return None
    if isinstance(budget_usd, bool):
        raise DispatchError(tr('The budget must be a number (dollars)'))
    try:
        b = float(budget_usd)
    except (TypeError, ValueError):
        raise DispatchError(tr('The budget must be a number (dollars)'))
    if b != b or b <= 0:
        raise DispatchError(tr('The budget must be greater than 0'))
    mx = _max_budget(cfg)
    if b > mx:
        raise DispatchError(tr('The budget cannot be more than ${mx:g} (dispatch.max_budget_usd)', mx=mx))
    return round(b, 2)


def _permission(cfg, mode):
    mode = mode or _disp(cfg).get('permission_mode') or 'acceptEdits'
    if mode == 'bypassPermissions':
        raise DispatchError(tr('bypassPermissions (skipping every permission check) is not allowed'))
    if mode not in PERMISSION_MODES:
        raise DispatchError(tr('Unsupported permission mode: {mode} (choose from {v1})', mode=mode, v1=" / ".join(PERMISSION_MODES)))
    if mode == 'approve' and approvals_module() is None:
        raise DispatchError(tr('Approval mode is not installed yet (agent_hub.approvals)'), 501)
    return mode


def _repo_entry(cfg, store, name):
    if isinstance(name, dict):              # {repo, path} from agent_hub.handover: the checkout a conversation worked in
        return {'repo': name['repo'], 'path': name['path']}
    key = repo_key(cfg, name)
    if not key:
        raise DispatchError(tr('No local checkout of {name} found', name=name))
    path = repo_paths(cfg, store).get(key) or repo_paths(cfg, store, infer=True).get(key)
    if not path:
        raise DispatchError(tr('No local checkout of {name} found', name=name))
    return {'repo': key, 'path': path}


def check_profile(cfg, profile, permission_mode=None, budget_usd=None):
    """(profile, executor, runner, permission mode, budget) of a dispatch, or DispatchError when it cannot run."""
    prof = (_disp(cfg).get('profiles') or {}).get(profile or '')
    if not isinstance(prof, dict) or not prof:
        raise DispatchError(tr('No such agent profile: {profile}', profile=profile))
    executor = E.executor_of(prof)
    runner = prof.get('runner') or E.EXECUTOR_RUNNER.get(executor, executor)
    if runner in E.RUNNER_EXECUTOR:
        executor = E.RUNNER_EXECUTOR[runner]
    if not E.known(executor) or (runner not in E.RUNNER_EXECUTOR and runner != executor):
        raise DispatchError(tr('Profile {profile} has an unsupported runner: {runner}', profile=profile, runner=runner), 501)
    mode = _permission(cfg, permission_mode)
    if mode == 'approve' and executor != 'claude':
        raise DispatchError(tr('Approval mode works with Claude profiles only'))
    budget = _budget(cfg, budget_usd)
    if not (runner_bin(cfg, runner) if runner in E.RUNNER_EXECUTOR else E.find_bin(cfg, executor)):
        raise DispatchError(tr('Cannot find the ') + (_bin_name({'runner': runner, 'executor': executor})) + tr(' command; cannot dispatch'))
    return prof, executor, runner, mode, budget


def start(issue_id, profile, budget_usd=None, permission_mode=None, repo=None, note=None, cfg=None, repos=None,
          duplicate_of=None, images=None, handover=None, base_from=None, rework=False):
    """Creates a run for the issue and starts it now when the caps allow, else queues it. Returns the run dict.
    repos=[a, b, …] makes a multi-repo run: a worktree per repo, the first is the agent's cwd. rework=True: a failed
    check, a review or a conflict on its PR goes back to it by itself (agent_hub.rework)."""
    given = cfg
    cfg = cfg or _load_cfg()
    store = _store(cfg)
    prof, executor, runner, mode, budget = check_profile(cfg, profile, permission_mode, budget_usd)
    imgs = check_images(cfg, images)
    if repos is not None:
        if not isinstance(repos, (list, tuple)) or not repos or not all(isinstance(x, str) and x for x in repos):
            raise DispatchError(tr('repos must be a list of repo names'))
        if len(set(repos)) != len(repos):
            raise DispatchError(tr('repos has a repo twice'))
        if len(repos) > 1 and executor not in ('claude', 'codex') and not E.EXECUTORS[executor].get('add_dir'):
            raise DispatchError(tr('{v0} does not support several repos (no add-dir option)', v0=E.EXECUTORS[executor]["label"]))
    issue = _issue_info(store, cfg, issue_id, board_fallback=not (repo or repos))
    if not issue:
        raise DispatchError(tr('Task not found'), 404)
    names = list(repos) if repos else [repo or issue.get('repo')]
    if not names[0]:
        raise DispatchError(tr('This task has no repo. Choose one'))
    entries = [_repo_entry(cfg, store, n) for n in names]
    if len({e['repo'] for e in entries}) != len(entries):
        raise DispatchError(tr('repos has a repo twice'))
    key, path = entries[0]['repo'], entries[0]['path']
    try:
        extra = E.check_extra_args(executor, prof.get('extra_args') or [],
                                   roots=_arg_roots(cfg, {'repos': entries}))
    except E.ExecutorError as e:
        raise DispatchError(tr('Profile {profile} has disallowed extra arguments: {message}', profile=profile, message=e.message))
    rid = 'r_' + uuid.uuid4().hex[:10]
    slug = '-'.join(x for x in (_slugify(issue.get('key') or '') or _slugify(issue.get('title') or '', 20) or 'task',
                                rid[2:8]) if x)
    rconf = (cfg.get('repos') or {}).get(key) or {}
    run = R.insert(store, {
        'id': rid, 'issue_id': issue_id, 'issue_key': issue.get('key') or '', 'title': issue.get('title') or '',
        'project': issue.get('project') or '', 'profile': profile, 'label': prof.get('label') or profile,
        'runner': runner, 'executor': executor, 'model': prof.get('model') or '', 'repo': key, 'repo_path': path,
        'repos': entries if len(entries) > 1 else None,
        'side': rconf.get('side') or '', 'slug': slug, 'permission_mode': mode, 'budget_usd': budget, 'cost_usd': 0,
        'state': 'queued', 'turn': 1, 'note': (note or '').strip() or None, 'approved_by': 'user',
        'session_id': str(uuid.uuid4()) if runner == 'claude-print' else None,
        'extra_args': extra or None, 'profile_mcp_config': prof.get('mcp_config') or None,
        'run_dir': R.run_dir(_data_dir(cfg), rid), 'duplicate_of': duplicate_of, 'images': imgs or None, 'handover': handover, 'base_from': base_from,
        'rework': {'on': True} if rework else None,
    })
    store.lock_membership(f'hub-run:{rid}', f'issue:{issue_id}', tr('Dispatched to this task'))
    ensure_scheduler(given)
    tick(cfg)
    return R.to_json(R.get(store, run['id']), store)


def stop(run_id, cfg=None):
    """Stops a queued, setting-up or running run (kills its process group and its setup scripts; the repo's cleanup
    script then runs). A finished run is returned unchanged."""
    cfg = cfg or _load_cfg()
    store = _store(cfg)
    run = R.get(store, run_id)
    if not run:
        raise DispatchError(tr('Run not found'), 404)
    if run['state'] in R.ACTIVE:
        was = run['state']
        with _Closing(run_id):
            if R.update(store, run_id, only_state=R.ACTIVE, state='stopped', error=tr('stopped by hand'),
                        ended_at=time.time(), pending=None):
                for p in R.processes(store, run_id=run_id, kind='setup', states=('running',)):
                    W.stop_process(store, p)
                if was == 'running':
                    _kill_group(run)
                    with _lock:
                        p = _procs.pop(run_id, None)
                        if p is not None:
                            p.poll()
                    _close_agent_proc(store, run, p.returncode if p is not None else None, 'stopped')
                    sc = scan_run(run)
                    if isinstance(sc.result, dict) and sc.result.get('total_cost_usd'):
                        R.update(store, run_id, cost_usd=float(run.get('cost_usd') or 0) + float(sc.result['total_cost_usd']))
                    _after_agent(store, cfg, run)
    return R.to_json(R.get(store, run_id), store)


def pending_of(run):
    """Messages queued while the run was working (sent as its next turn when this one ends)."""
    p = (run or {}).get('pending')
    return [x for x in p if isinstance(x, dict) and x.get('text')] if isinstance(p, list) else []


def _queue_message(store, run, text, imgs):
    """A message sent while the run works joins its queue; tick() sends the queue as the next turn (--resume of the
    same session) once this turn has ended. A run stopped by hand drops its queue."""
    q = pending_of(run) + [{'text': text, **({'images': imgs} if imgs else {})}]
    if not R.update(store, run['id'], only_state=R.ACTIVE, pending=q):
        return False
    if run.get('run_dir') and os.path.isdir(run['run_dir']):
        _hub_line(run['run_dir'], tr('Queued · sent when this turn ends: ') + _short(text, 200))
    return True


def _send_pending(store, cfg, run):
    """A finished turn with queued messages: start the next turn with them (one message, in the order sent)."""
    q = pending_of(run)
    R.update(store, run['id'], pending=None)
    text = '\n\n'.join(x['text'] for x in q)
    imgs = [p for x in q for p in (x.get('images') or [])]
    try:
        _next_turn(run['id'], text, cfg, fresh=False, images=imgs or None, kick=False)
    except DispatchError as e:
        if run.get('run_dir') and os.path.isdir(run['run_dir']):
            _hub_line(run['run_dir'], tr("The queued message wasn't sent: {message}", message=e.message))


def _continue_checks(cfg, run, fresh):
    if run['state'] in R.ACTIVE:
        raise DispatchError(tr('Still running. Send when it stops'), 409)
    if run.get('deleted_at'):
        raise DispatchError(tr('This workspace was deleted'), 409)
    if run['runner'] == 'codex-exec' and not fresh:
        b = runner_bin(cfg, 'codex-exec')
        if not b or not codex_features(b)['resume']:
            raise DispatchError(tr("This codex can't continue a conversation (no exec resume)"), 501)
        if not run.get('session_id'):
            raise DispatchError(tr("No Codex session id; can't continue"), 409)
    elif not fresh and not run.get('session_id'):
        raise DispatchError(tr("No session id; can't continue"), 409)
    if not run.get('worktree') or not os.path.isdir(run['worktree']):
        raise DispatchError(tr("The worktree is gone; can't continue"), 409)
    if (run['runner'] == 'claude-print' and has_budget(run.get('budget_usd'))
            and float(run.get('cost_usd') or 0) >= float(run['budget_usd'])):
        raise DispatchError(tr('The budget is used up (${v0:.2f} / ${v1:g}); dispatch again with a new budget', v0=float(run.get('cost_usd') or 0), v1=float(run.get('budget_usd') or 0)), 409)


def message(run_id, text, cfg=None, images=None):
    """Continues a finished run's conversation in the same worktree: a new process with --resume (claude) or
    `codex exec resume` (codex), same run id, turn + 1. Queued like a new run when the caps are full. images: paths
    under <data>/uploads/, added as "Attached image: <path>" lines."""
    return _next_turn(run_id, text, cfg, fresh=False, images=images)


def new_session(run_id, text, cfg=None, images=None):
    """A fresh agent session in the same worktree (claude: a new --session-id; codex: a new `codex exec`), same run
    id, turn + 1, with what is left of the budget. The run's `sessions` list gets a new entry."""
    return _next_turn(run_id, text, cfg, fresh=True, images=images)


def _next_turn(run_id, text, cfg, fresh, images=None, kick=True):
    given = cfg
    cfg = cfg or _load_cfg()
    store = _store(cfg)
    run = R.get(store, run_id)
    if not run:
        raise DispatchError(tr('Run not found'), 404)
    text = (text or '').strip()
    if not text:
        raise DispatchError(tr('The message cannot be empty'))
    imgs = check_images(cfg, images)
    if not fresh and run['state'] in R.ACTIVE and not run.get('deleted_at'):
        if _queue_message(store, run, text, imgs):        # it is working: the message waits for this turn's end
            return R.to_json(R.get(store, run_id), store)
        run = R.get(store, run_id)                         # it ended meanwhile: send it now
    if imgs:
        text += '\n\n' + image_lines(imgs)
    _continue_checks(cfg, run, fresh)
    extra = {}
    if fresh:
        extra = {'fresh': 1, 'session_id': str(uuid.uuid4()) if run['runner'] == 'claude-print' else None}
    ok = R.update(store, run_id, only_state=('done', 'failed', 'stopped'), state='queued',
                  turn=int(run.get('turn') or 1) + 1, message=text, needs='', error=None, exit_code=None,
                  ended_at=None, pid=None, pgid=None, phase='agent', **extra)
    if not ok:
        raise DispatchError(tr('Still running. Send when it stops'), 409)
    if kick:
        ensure_scheduler(given)
        tick(cfg)
    return R.to_json(R.get(store, run_id), store)


def get(run_id, tail=200, cfg=None):
    """{run, log}: the run plus its stream summarised (assistant text, tool name + short input, results, errors)."""
    cfg = cfg or _load_cfg()
    store = _store(cfg)
    run = R.get(store, run_id)
    if not run:
        raise DispatchError(tr('Run not found'), 404)
    log = summarize_stream(os.path.join(run.get('run_dir') or '', 'stream.jsonl'))
    if run['state'] == 'failed':
        for line in _stderr_tail(run):
            log.append({'ts': run.get('ended_at'), 'kind': 'error', 'text': _short('stderr' + punct('colon') + line)})
        if run.get('error'):
            log.append({'ts': run.get('ended_at'), 'kind': 'error', 'text': _short(run['error'])})
    try:
        tail = max(1, int(tail or 200))
    except (TypeError, ValueError):
        tail = 200
    return {'run': R.to_json(run, store), 'log': log[-tail:]}


def runs_for_issue(issue_id, cfg=None):
    store = _store(cfg or _load_cfg())
    return [R.to_json(r, store) for r in R.all_runs(store, issue_id=issue_id)]


def list_runs(cfg=None):
    store = _store(cfg or _load_cfg())
    return [R.to_json(r, store) for r in R.all_runs(store)]
