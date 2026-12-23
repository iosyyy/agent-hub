"""Hand a task over to another agent (docs/api-v3.md § Hand over).

The next agent gets a run of its own: a new worktree and branch that start at the commit the previous conversation's
branch is on, with its uncommitted files copied in, and a brief of what was asked, done and said. The brief is put
together from git, the progress page and the conversation file: no model call, and the user reads it before confirming.

The previous worktree and branch are only read. A run of the hub's own is stopped first; a conversation that belongs to
another app cannot be stopped from here, so the user is told, and the hook tells that agent (routes_collab).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import time

from . import conversation as CV
from . import dispatch as D
from . import runs as R
from . import workspace_ops as W
from .i18n import tr

HEAD_BYTES = 512 << 10        # the first request is looked for in the first part of a long transcript
ASKS_KEPT = 6                 # the latest requests, next to the first one
ASK_CHARS, REPLY_CHARS, STEP_CHARS = 700, 3000, 240
COMMITS_SHOWN, FILES_SHOWN, STEPS_SHOWN = 20, 30, 10
MAX_NEW_BYTES = 100 << 20     # more new files than this are not copied (a build folder nobody ignored)
SKIP = ('.live-progress/', '.claude/worktrees/')       # the hub's own; other agents' worktrees


def _git(args, cwd, env=None, timeout=60):
    try:
        return subprocess.run(['git', *args], cwd=cwd, capture_output=True, text=True, errors='replace', timeout=timeout,
                              env={**os.environ, 'GIT_OPTIONAL_LOCKS': '0', **(env or {})})
    except (OSError, subprocess.TimeoutExpired) as e:
        raise D.DispatchError(tr("Couldn't read the previous worktree: {v0}", v0=type(e).__name__), 409)


def _out(args, cwd):
    r = _git(args, cwd)
    return r.stdout.strip() if r.returncode == 0 else ''


def _cut(s, n):
    s = (s or '').strip()
    return s if len(s) <= n else s[:n].rstrip() + '…'


# ---------------------------------------------------------------- the code

def _changes(top):
    """([path] of uncommitted files, bytes of the new ones)."""
    r = _git(['status', '--porcelain', '-z', '--untracked-files=all'], top)
    files, new = [], 0
    parts = iter(r.stdout.split('\0') if r.returncode == 0 else [])
    for p in parts:
        if len(p) < 4:
            continue
        if p[0] in 'RC':
            next(parts, None)             # the old name
        if p[3:].startswith(SKIP):
            continue
        files.append(p[3:])
        if p[:2] == '??':
            try:
                new += os.path.getsize(os.path.join(top, p[3:]))
            except OSError:
                pass
    return files, new


def _base(top, given):
    if given and _git(['rev-parse', '--verify', '--quiet', given + '^{commit}'], top).returncode == 0:
        return given
    b = D._default_branch(top)
    if b:
        return 'origin/' + b
    return next((x for x in ('main', 'master', 'dev') if _out(['rev-parse', '--verify', '--quiet', 'refs/heads/' + x], top)), '')


def code_state(repo, d, base='', branch=''):
    """What the next agent starts from in one repo. `d`: the previous working directory; when it is gone the branch
    alone is used, and None means neither is left."""
    top = _out(['rev-parse', '--show-toplevel'], d) if d and os.path.isdir(d) else ''
    if not top:
        path = repo.get('path')
        sha = _out(['rev-parse', '--verify', '--quiet', f'refs/heads/{branch}'], path) if branch and path and os.path.isdir(path) else ''
        if not sha:
            return None
        top, files, new, live = path, [], 0, False
    else:
        sha = _out(['rev-parse', '--verify', '--quiet', 'HEAD'], top)
        if not sha:
            return None
        branch = _out(['symbolic-ref', '--short', '--quiet', 'HEAD'], top) or branch
        (files, new), live = _changes(top), True
    base = _base(top, base)
    log = _out(['log', '--format=%h %s', f'-{COMMITS_SHOWN}', f'{base}..{sha}'], top).splitlines() if base else []
    total = int(_out(['rev-list', '--count', f'{base}..{sha}'], top) or 0) if base else 0
    return {'repo': repo['repo'], 'dir': top if live else '', 'commit': sha, 'branch': branch, 'base': base,
            'commits': log, 'commit_count': total, 'files': files, 'big': new > MAX_NEW_BYTES}


def snapshot(state):
    """The uncommitted files as a git tree, written through a copy of the index: the previous worktree, its index and
    its branch stay as they are. '' when there is nothing uncommitted."""
    top = state.get('dir')
    if not top or not state['files']:
        return ''
    index = _out(['rev-parse', '--path-format=absolute', '--git-path', 'index'], top)
    with tempfile.TemporaryDirectory(prefix='hub-handover-') as tmp:
        mine = os.path.join(tmp, 'index')
        if index and os.path.isfile(index):
            shutil.copyfile(index, mine)
        env = {'GIT_INDEX_FILE': mine}
        # the user's own ignore file plus ours (`git add` refuses an exclude pathspec that names an ignored folder)
        ignore = os.path.join(tmp, 'ignore')
        theirs = _out(['config', '--path', 'core.excludesFile'], top) or os.path.join(
            os.environ.get('XDG_CONFIG_HOME') or os.path.expanduser('~/.config'), 'git', 'ignore')
        with open(ignore, 'w', encoding='utf-8') as fh:
            if os.path.isfile(theirs):
                with open(theirs, encoding='utf-8', errors='replace') as src:
                    fh.write(src.read() + '\n')
            fh.write('\n'.join('/' + x for x in SKIP) + '\n')
        add = _git(['-c', 'core.excludesFile=' + ignore, 'add', '-u' if state['big'] else '-A'], top, env, timeout=120)
        tree = _git(['write-tree'], top, env)
        if add.returncode != 0 or tree.returncode != 0:
            why = ((add.stderr if add.returncode else tree.stderr) or '').strip().splitlines()[-1:] or ['']
            raise D.DispatchError(tr("Couldn't copy the uncommitted files: {v0}", v0=why[0][:200]), 409)
    tree = tree.stdout.strip()
    return '' if tree == _out(['rev-parse', state['commit'] + '^{tree}'], top) else tree


def apply_tree(wt, tree):
    """Puts a snapshot's files into the new worktree, uncommitted as they were."""
    r = _git(['restore', '--source=' + tree, '--worktree', '--', ':/'], wt, timeout=120)
    if r.returncode != 0:
        why = (r.stderr or '').strip().splitlines()[-1:] or ['']
        raise D.DispatchError(tr("Couldn't copy the uncommitted files: {v0}", v0=why[0][:200]))


# ---------------------------------------------------------------- the conversation

TAGGED = re.compile(r'\s*<([a-z][\w-]*)[^>]*>.*?</\1>', re.S)
NOT_ASKED = ('<', '[Request interrupted', '[SYSTEM NOTIFICATION', '[SCHEDULED TASK', '# AGENTS.md', 'Caveat: ',
             'This session is being continued from')


def said(text):
    """What the user typed in a message, without the blocks an app puts around or instead of it (task notifications,
    reminders, command output); '' when nothing of it is theirs."""
    while True:
        m = TAGGED.match(text)
        if not m:
            break
        text = text[m.end():]
    text = text.strip()
    return '' if text.startswith(NOT_ASKED) else text


def _head_asks(path, kind):
    conv, out = CV.Converter(kind), []
    try:
        with open(path, 'rb') as fh:
            data = fh.read(HEAD_BYTES)
    except OSError:
        return out
    for line in data[:data.rfind(b'\n') + 1].splitlines():
        try:
            j = json.loads(line)
            evs = conv.feed(j) if isinstance(j, dict) else []
        except Exception:
            continue
        out += [said(d.get('text') or '') for name, d in evs if name == 'user']
    return [x for x in out if x]


def talk(path, kind):
    """(requests of the user: the first and the latest ones, the agent's last message)."""
    if not path or not os.path.isfile(path):
        return [], ''
    asks, reply = [], ''
    for e in CV.Tail(path, kind).read():
        text = (e['data'].get('text') or '').strip()
        if e['event'] == 'user' and said(text):
            asks.append(said(text))
        elif e['event'] == 'delta' and text:
            reply = text
    first = _head_asks(path, kind)[:1]
    tail = asks[-ASKS_KEPT:]
    return (first if first and first[0].strip() not in [x.strip() for x in tail] else []) + tail, reply


def steps(d):
    """The last steps of the progress page in this working directory."""
    out = []
    try:
        with open(os.path.join(d or '', '.live-progress', 'progress.jsonl'), encoding='utf-8', errors='replace') as fh:
            lines = fh.readlines()[-STEPS_SHOWN:]
    except OSError:
        return out
    for line in lines:
        try:
            j = json.loads(line)
        except ValueError:
            continue
        if isinstance(j, dict) and (j.get('step') or j.get('text')):
            out.append(f"[{j.get('status') or ''}] {j.get('step') or ''}: {_cut(str(j.get('text') or ''), STEP_CHARS)}")
    return out


# ---------------------------------------------------------------- the brief

def _quote(s):
    return '\n'.join('> ' + x for x in s.splitlines())


def brief(who, states, asks, reply, done, prs, path, live):
    """The text the next agent gets. Plain Markdown, in the language of the interface."""
    out = [tr('## Handed over from {who}', who=who),
           tr('Another agent worked on this task before you. Continue from where it stopped: look at the code first (git log, git status, git diff) and do not redo what is finished.')]
    for s in states:
        lines = [tr('### Code · {repo}', repo=s['repo']),
                 tr('Your branch starts at {commit}, the last commit of `{branch}`.', commit=s['commit'][:10], branch=s['branch'] or 'HEAD')]
        if s['commits']:
            lines.append(tr('Commits since {base} ({n}):', base=s['base'], n=s['commit_count']))
            lines += ['- ' + _cut(c, 160) for c in s['commits']]
        if s['files']:
            lines.append(tr('Uncommitted files ({n}), copied into your worktree uncommitted:', n=len(s['files'])))
            lines += ['- ' + f for f in s['files'][:FILES_SHOWN]]
            if len(s['files']) > FILES_SHOWN:
                lines.append(tr('- and {n} more', n=len(s['files']) - FILES_SHOWN))
            if s['big']:
                lines.append(tr('Its new files are over 100 MB and were not copied; they are in {dir}.', dir=s['dir']))
        out.append('\n'.join(lines))
    if prs:
        out.append(tr('### Pull requests') + '\n' + '\n'.join(
            f"- {p.get('repo') or ''}#{p.get('number')} · {p.get('state') or ''} · {p.get('url') or ''}" for p in prs)
            + '\n' + tr('To continue one of them, ask before pushing, then push your commits to its branch instead of opening a second one.'))
    if done:
        out.append(tr('### Its progress') + '\n' + '\n'.join('- ' + x for x in done))
    if asks:
        out.append(tr('### What the user asked') + '\n' + '\n\n'.join(_quote(_cut(a, ASK_CHARS)) for a in asks))
    if reply:
        out.append(tr('### Its last message') + '\n' + _quote(_cut(reply, REPLY_CHARS)))
    if path:
        out.append(tr('The whole conversation, if you need more (read only): {path}', path=path))
    if live:
        out.append(tr('That conversation is still open in its own app. Work only in your own worktree.'))
    return '\n\n'.join(out)


# ---------------------------------------------------------------- preview and hand over

def _same(cfg, store, key, path):
    """Whether the configured repo `key` is the checkout at `path` (not another clone of it)."""
    p = D.repo_paths(cfg, store).get(key) if key else None
    return bool(p) and os.path.realpath(p) == os.path.realpath(path)


def _look(wid, cfg, board):
    store = D._store(cfg)
    ws = W.resolve(wid, cfg, board)
    run = ws.get('run')
    b = board() if callable(board) else board
    w, issue = CV.find_workspace(b or {}, wid)
    iid = (issue or {}).get('id') or (run or {}).get('issue_id')
    if not iid:
        raise D.DispatchError(tr('This conversation is not on a task'), 409)
    w = w or {'id': wid, 'source': ws['source'], 'native_id': (run or {}).get('id')}
    if run:
        entries = [dict(e) for e in W.run_repos(run)]
        dirs = [(e, e.get('worktree'), e.get('base') or '', e.get('branch') or '') for e in entries if e.get('repo')]
    else:
        d = next((x for x in (w.get('worktree'), w.get('cwd')) if x and os.path.isdir(x)), '')
        main = D._main_checkout(d) if d else None
        key = D.repo_key(cfg, ws.get('repo')) or W._repo_of_dir(cfg, d) or D.repo_key(cfg, (issue or {}).get('repo'))
        if main:                                          # where it worked, also when that repo is not in the config
            dirs = [({'repo': key if _same(cfg, store, key, main) else os.path.basename(main), 'path': main}, d, '', w.get('branch') or '')]
        else:
            dirs = [(D._repo_entry(cfg, store, key), '', '', w.get('branch') or '')] if key else []
    if not dirs:
        raise D.DispatchError(tr('This conversation did not work in a git repo, so there is no code to hand over'), 409)
    try:
        path, kind = CV.source_of(cfg, w, run)
    except CV.NotFound:
        path, kind = None, ''
    return store, w, run, iid, dirs, path, kind


def _who(w, run):
    model = (run or {}).get('label') or w.get('model') or ''
    app = {'desktop': 'Claude', 'claude-cli': 'Claude Code', 'codex': 'Codex', 'antigravity': 'Antigravity'}.get(w.get('source') or '', '')
    return ' · '.join(x for x in dict.fromkeys((app, model)) if x) or tr('another agent')


def _describe(look):
    store, w, run, iid, dirs, path, kind = look
    states = [s for s in (code_state(e, d, base, br) for e, d, base, br in dirs) if s]
    asks, reply = talk(path, kind)
    if run:
        before = [x for x in ((run.get('handover') or {}).get('asks') or []) if x not in asks]
        first = [run['note']] if run.get('note') else []
        asks = (before + first + asks)[-(ASKS_KEPT + 2):]
        reply = reply or run.get('last_text') or ''
    active = bool(run and run['state'] in R.ACTIVE)
    live = bool(not run and w.get('live'))
    prs = [p for p in w.get('prs') or [] if p.get('number') and str(p.get('state') or '').upper() in ('OPEN', 'DRAFT')][:5]
    text = brief(_who(w, run), states, asks, reply, steps(next((d for _, d, _, _ in dirs if d), '')), prs, path if path and os.path.isfile(path) else '', live)
    return {'wid': w['id'], 'issue_id': iid, 'who': _who(w, run), 'vendor': w.get('vendor') or '',
            'stops': active, 'live': live, 'brief': text, 'asks': asks,
            'code': [{k: s[k] for k in ('repo', 'branch', 'base', 'commit_count', 'files', 'big')} | {'commit': s['commit'][:10]} for s in states],
            'missing': [e['repo'] for e, *_ in dirs if e['repo'] not in {s['repo'] for s in states}],
            }, states


def preview(wid, cfg=None, board=None):
    """What would go along: the code, the brief, and whether the previous agent is stopped. Changes nothing."""
    out, _ = _describe(_look(wid, cfg or D._load_cfg(), board))
    out.pop('asks')
    return out


def hand_over(wid, profile, budget_usd=None, permission_mode=None, note=None, cfg=None, board=None, rework=False):
    """Stops the previous run (when it is the hub's own), takes the snapshot and starts the next agent on it."""
    given, cfg = cfg, cfg or D._load_cfg()
    look = _look(wid, cfg, board)
    store, w, run, iid, dirs, *_ = look
    D.check_profile(cfg, profile, permission_mode, budget_usd)      # refused before anything is stopped
    if run and run['state'] in R.ACTIVE:
        D.stop(run['id'], cfg)
        run = R.get(store, run['id'])
        look = (store, w, run, iid, dirs, *look[5:])
    info, states = _describe(look)
    repos = {s['repo']: {'commit': s['commit'], 'tree': snapshot(s), 'base': s['base'], 'branch': s['branch']} for s in states}
    # a checkout the config does not know goes along with its path
    names = [e['repo'] if _same(cfg, store, e['repo'], e['path']) else {'repo': e['repo'], 'path': e['path']} for e, *_ in dirs]
    new = D.start(iid, profile, budget_usd=budget_usd, permission_mode=permission_mode, note=note, cfg=given, rework=rework,
                  repo=names[0] if len(names) == 1 else None, repos=names if len(names) > 1 else None,
                  handover={'wid': wid, 'who': info['who'], 'at': time.time(), 'repos': repos, 'brief': info['brief'], 'asks': info['asks']})
    return {'run': new}


def successor(store, issue_id, wid):
    """The newest run this conversation's work was handed to, or None."""
    for run in reversed(R.all_runs(store, issue_id=issue_id)):
        if (run.get('handover') or {}).get('wid') == wid and not run.get('deleted_at'):
            return run
    return None


def left_note(store, issue_id, wid):
    """(run id, one line for the agent that was replaced) or ('', '')."""
    run = successor(store, issue_id, wid)
    if not run:
        return '', ''
    return run['id'], tr('[Agent Hub] The user handed this task over to {label} (run {rid}). Do not continue the work here unless the user asks you to.',
                         label=run.get('label') or run.get('profile'), rid=run['id'])
