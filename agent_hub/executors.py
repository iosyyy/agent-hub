"""Coding-agent executors (docs/api-v3.md § I): command templates, detection, resume, extra_args allow-list and
slash commands.

claude and codex are the two CLIs installed on this Mac; their dispatch command lines are built by
agent_hub.dispatch.build_argv (checked against their --help). The other six are templates written from each CLI's
own documentation (read through Context7 on 2026-12-19, see `docs` below) and never run here, so they carry
`tested: false`. A profile names an executor; dispatch refuses an executor that is not installed.

Never in a template: --dangerously-skip-permissions, bypassPermissions, --yolo / --force / auto-approve-all flags.
"""
from __future__ import annotations

import os
import re
import shutil

from .i18n import N_, tr

ORDER = ('claude', 'codex', 'gemini', 'opencode', 'amp', 'cursor-agent', 'copilot', 'qwen')
CHECKED = '2026-12-19'
EXTRA_BIN_DIRS = ('~/.local/bin', '/opt/homebrew/bin', '/usr/local/bin', '~/.npm-global/bin', '~/.bun/bin')

# Template tokens: '{prompt}', '{model}', '{session}'. A pair [flag, '{model}'] is dropped when the model is empty.
EXECUTORS = {
    'claude': {
        'label': 'Claude Code', 'bins': ('claude',), 'runner': 'claude-print', 'prompt': 'stdin',
        'output': 'stream-json', 'add_dir': '--add-dir', 'resume': N_('--resume <session id> (continue in the same worktree)'),
        'checked': f'claude --help on this machine ({CHECKED})', 'docs': 'https://code.claude.com/docs/en/cli-reference',
        'unverified': False, 'tested': True,
    },
    'codex': {
        'label': 'Codex', 'bins': ('codex',), 'runner': 'codex-exec', 'prompt': 'stdin', 'output': 'codex-json',
        'add_dir': '--add-dir', 'resume': 'codex exec resume <thread id>',
        'checked': f'codex exec --help on this machine ({CHECKED})', 'docs': 'https://github.com/openai/codex',
        'unverified': False, 'tested': True,
    },
    'gemini': {
        'label': 'Gemini CLI', 'bins': ('gemini',), 'prompt': 'arg', 'output': 'stream-json',
        'start': ['-p', '{prompt}', '--output-format', 'stream-json', '-m', '{model}', '--approval-mode', 'auto_edit'],
        'resume_args': ['--resume', '{session}'], 'add_dir': '--include-directories',
        'resume': '--resume <session>', 'checked': f'docs (Context7 /google-gemini/gemini-cli, {CHECKED})',
        'docs': 'https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/cli-reference.md',
        'unverified': False, 'tested': False,
    },
    'opencode': {
        'label': 'OpenCode', 'bins': ('opencode',), 'prompt': 'arg', 'output': 'json',
        'start': ['run', '--format', 'json', '--model', '{model}', '{prompt}'],
        'resume_start': ['run', '--session', '{session}', '--format', 'json', '--model', '{model}', '{prompt}'],
        'positional_prompt': True,
        'add_dir': None, 'resume': 'opencode run --session <id>',
        'checked': f'docs (Context7 /websites/opencode_ai, {CHECKED})', 'docs': 'https://opencode.ai/docs/cli/',
        'unverified': False, 'tested': False,
    },
    'amp': {
        'label': 'Amp', 'bins': ('amp',), 'prompt': 'arg', 'output': 'stream-json',
        'start': ['--execute', '{prompt}', '--stream-json'],
        'resume_start': ['threads', 'continue', '{session}', '--execute', '{prompt}', '--stream-json'],
        'add_dir': None, 'resume': 'amp threads continue <thread id> --execute',
        'checked': f'docs (Context7 /websites/ampcode, {CHECKED})', 'docs': 'https://ampcode.com/docs/cli/streaming-json',
        'unverified': False, 'tested': False,
    },
    'cursor-agent': {
        'label': 'Cursor Agent', 'bins': ('cursor-agent',), 'prompt': 'arg', 'output': 'stream-json',
        'start': ['-p', '--output-format', 'stream-json', '--model', '{model}', '{prompt}'],
        'resume_args': ['--resume', '{session}'], 'add_dir': None, 'positional_prompt': True, 'resume': '--resume <chat id>',
        'checked': f'docs (Context7 /websites/cursor_cli, {CHECKED})',
        'docs': 'https://cursor.com/docs/cli/reference/parameters', 'unverified': False, 'tested': False,
    },
    'copilot': {
        'label': 'GitHub Copilot CLI', 'bins': ('copilot',), 'prompt': 'arg', 'output': 'json',
        'start': ['-p', '{prompt}', '--output-format', 'json', '--model', '{model}'],
        'resume_args': ['--resume', '{session}'], 'add_dir': '--add-dir', 'resume': '--resume <session id>',
        'checked': f'docs (Context7 /github/copilot-cli, {CHECKED})', 'docs': 'https://github.com/github/copilot-cli',
        'unverified': False, 'tested': False,
    },
    'qwen': {
        'label': 'Qwen Code', 'bins': ('qwen',), 'prompt': 'arg', 'output': 'stream-json',
        'start': ['-p', '{prompt}', '--output-format', 'stream-json', '-m', '{model}', '--approval-mode', 'auto-edit'],
        'resume_args': ['--resume', '{session}'], 'add_dir': '--include-directories', 'resume': '--resume <session id>',
        'checked': f'docs (Context7 /qwenlm/qwen-code, {CHECKED})',
        'docs': 'https://github.com/qwenlm/qwen-code/blob/main/docs/users/features/headless.md',
        'unverified': False, 'tested': False,
    },
}
RUNNER_EXECUTOR = {'claude-print': 'claude', 'codex-exec': 'codex'}
EXECUTOR_RUNNER = {v: k for k, v in RUNNER_EXECUTOR.items()}

# Tokens that turn off permission checks in any of the CLIs; refused anywhere in extra_args.
FORBIDDEN_TOKENS = ('--dangerously-skip-permissions', '--allow-dangerously-skip-permissions',
                    '--dangerously-bypass-approvals-and-sandbox', '--dangerously-allow-all', '--yolo', '-y',
                    '--force', '-f', '--allow-all-tools', '--allow-all', '--full-auto')
FORBIDDEN_WORDS = ('bypassPermissions', 'dangerously', 'danger-full-access')
# extra_args allow-list per executor: flag -> takes a value. Flags dispatch sets itself (model, permission mode,
# session, MCP config, output format) are not here.
EXTRA_ARGS = {
    'claude': {'--append-system-prompt': True, '--allowedTools': True, '--disallowedTools': True,
               '--fallback-model': True, '--max-turns': True, '--effort': True, '--add-dir': True,
               '--strict-mcp-config': False},
    'codex': {'-c': True, '--config': True, '--search': False, '--skip-git-repo-check': False, '--add-dir': True},
}
BROAD_TOOLS = ('bash', 'bash(*)', 'bash(:*)', 'bash()', '*')
CODEX_CONFIG_KEYS = ('model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity', 'service_tier', 'web_search')


class ExecutorError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def known(name):
    return name in EXECUTORS


def executor_of(profile: dict) -> str:
    """The executor a profile names: `executor`, else derived from the older `runner` field."""
    p = profile or {}
    return p.get('executor') or RUNNER_EXECUTOR.get(p.get('runner') or '', '')


def find_bin(cfg, name, fallbacks=True):
    """Absolute path of the executor's CLI or None. claude / codex follow dispatch.runner_bin (env, config, PATH,
    usual install places); the others: env AGENT_HUB_<NAME>_BIN, PATH, then the usual install places."""
    ex = EXECUTORS.get(name)
    if not ex:
        return None
    if name in EXECUTOR_RUNNER:
        from . import dispatch as D
        if not fallbacks:
            saved = D.FALLBACK_BINS
            D.FALLBACK_BINS = {k: () for k in saved}
            try:
                return D.runner_bin(cfg, EXECUTOR_RUNNER[name])
            finally:
                D.FALLBACK_BINS = saved
        return D.runner_bin(cfg, EXECUTOR_RUNNER[name])
    env = os.environ.get('AGENT_HUB_' + re.sub(r'[^A-Z0-9]', '_', name.upper()) + '_BIN')
    if env:
        p = os.path.expanduser(env)
        return p if os.path.isfile(p) and os.access(p, os.X_OK) else None
    for b in ex['bins']:
        p = shutil.which(b)
        if p:
            return p
    if fallbacks:
        for d in EXTRA_BIN_DIRS:
            for b in ex['bins']:
                p = os.path.join(os.path.expanduser(d), b)
                if os.path.isfile(p) and os.access(p, os.X_OK):
                    return p
    return None


def list_executors(cfg, fallbacks=True):
    out = []
    for name in ORDER:
        ex = EXECUTORS[name]
        path = find_bin(cfg, name, fallbacks=fallbacks)
        out.append({'name': name, 'label': ex['label'], 'installed': bool(path), 'path': path,
                    'version': version(path) if path else '',
                    'resume': tr(ex['resume']), 'prompt': ex['prompt'], 'output': ex['output'],
                    'add_dir': ex.get('add_dir'), 'unverified': ex['unverified'], 'tested': ex['tested'],
                    'checked': ex['checked'], 'docs': ex['docs'],
                    'extra_args': sorted(EXTRA_ARGS.get(name, {}))})
    return out


def build_argv(name, binary, model='', prompt='', session=None, resume=False, add_dirs=(), extra_args=()):
    """Command line for a non-claude / non-codex executor (those two: agent_hub.dispatch.build_argv)."""
    ex = EXECUTORS.get(name)
    if not ex or 'start' not in ex:
        raise ExecutorError(tr('No command template for {name}', name=name))
    if resume and not session:
        raise ExecutorError(tr('No session id; cannot continue'), 409)
    tpl = list(ex['resume_start'] if resume and ex.get('resume_start') else ex['start'])
    positional = bool(ex.get('positional_prompt'))
    if positional:
        tpl.remove('{prompt}')         # goes last, after `--`, so a prompt starting with '-' is never a flag
    if resume and ex.get('resume_args'):
        tpl = tpl + list(ex['resume_args'])
    vals = {'{prompt}': prompt or '', '{model}': model or '', '{session}': session or ''}
    out, i = [binary], 0
    while i < len(tpl):
        t = tpl[i]
        if i + 1 < len(tpl) and tpl[i + 1] == '{model}' and not model:
            i += 2
            continue
        out.append(vals.get(t, t))
        i += 1
    for d in add_dirs or ():
        if ex.get('add_dir'):
            out += [ex['add_dir'], d]
    out += list(extra_args or ())
    if positional:
        out += ['--', prompt or '']
    return out


def _check_dir(val, roots):
    """--add-dir values: an existing directory, never / or $HOME, and (with roots) inside a repo / workspaces dir."""
    p = os.path.expanduser(val)
    if not os.path.isabs(p):
        raise ExecutorError(tr('--add-dir must be an absolute path: {val}', val=val))
    real = os.path.realpath(p)
    if real in ('/', os.path.realpath(os.path.expanduser('~'))):
        raise ExecutorError(tr('--add-dir cannot be the root or home directory: {val}', val=val))
    if not os.path.isdir(real):
        raise ExecutorError(tr('--add-dir directory not found: {val}', val=val))
    if roots is not None:
        rs = [os.path.realpath(r) for r in roots if r]
        if not any(real == r or real.startswith(r + os.sep) for r in rs):
            raise ExecutorError(tr('--add-dir must be a subdirectory of a repo or workspace: {val}', val=val))


def _check_tools(val):
    for t in re.split(r'[\s,]+', val.strip()):
        if t.lower() in BROAD_TOOLS:
            raise ExecutorError(tr('--allowedTools cannot contain {t} (that allows any shell command); write it like Bash(git status:*)', t=t))


def check_extra_args(executor, args, roots=None):
    """Validates a profile's extra_args against the executor's allow-list; returns the list or raises ExecutorError.
    roots: directories an --add-dir value must be inside (the run's repos and the workspaces dir)."""
    if args is None:
        return []
    if not isinstance(args, list) or not all(isinstance(a, str) for a in args):
        raise ExecutorError(tr('Extra arguments must be a list of strings'))
    for a in args:
        if a in FORBIDDEN_TOKENS or a.split('=', 1)[0] in FORBIDDEN_TOKENS:
            raise ExecutorError(tr('Argument not allowed: {a} (it skips permission checks)', a=a))
        for w in FORBIDDEN_WORDS:
            if w in a:
                raise ExecutorError(tr('Argument not allowed: contains {w} (it skips permission checks)', w=w))
    allow = EXTRA_ARGS.get(executor, {})
    i = 0
    while i < len(args):
        a = args[i]
        flag, eq, val = a.partition('=')
        if not flag.startswith('-') or flag not in allow:
            raise ExecutorError(tr('{a} is not allowed in the extra arguments of {executor} (allowed: {v2})', executor=executor, a=a, v2=", ".join(sorted(allow)) or tr('none')))
        if allow[flag]:
            if not eq:
                if i + 1 >= len(args):
                    raise ExecutorError(tr('Argument {flag} needs a value after it', flag=flag))
                val = args[i + 1]
                i += 1
            if not val or val.startswith('-'):
                raise ExecutorError(tr('The value of argument {flag} cannot start with -: {val}', flag=flag, val=val))
            if flag == '--add-dir':
                _check_dir(val, roots)
            if flag in ('--allowedTools', '--allowed-tools'):
                _check_tools(val)
            if executor == 'codex' and flag in ('-c', '--config'):
                key = val.split('=', 1)[0].strip()
                if key not in CODEX_CONFIG_KEYS:
                    raise ExecutorError(tr('codex -c allows only {v0}, not {key}', v0=", ".join(CODEX_CONFIG_KEYS), key=key))
        elif eq:
            raise ExecutorError(tr('Argument {flag} takes no value', flag=flag))
        i += 1
    return list(args)


# ---------------------------------------------------------------- slash commands

FRONT_RX = re.compile(r'\A---\s*\n(.*?)\n---\s*\n?', re.S)


def _describe(path):
    """description from YAML front matter, else the first non-empty line of the body (without leading #)."""
    try:
        with open(path, encoding='utf-8', errors='replace') as fh:
            text = fh.read(8192)
    except OSError:
        return '', ''
    name = ''
    m = FRONT_RX.match(text)
    desc = ''
    if m:
        for line in m.group(1).splitlines():
            k, _, v = line.partition(':')
            k, v = k.strip().lower(), v.strip().strip('"\'')
            if k == 'description' and v:
                desc = v
            elif k == 'name' and v:
                name = v
        text = text[m.end():]
    if not desc:
        for line in text.splitlines():
            line = line.strip().lstrip('#').strip()
            if line:
                desc = line
                break
    return desc[:200], name


def _commands_in(d, scope, prefix=''):
    out = []
    if not os.path.isdir(d):
        return out
    for root, dirs, files in os.walk(d):
        dirs[:] = sorted(x for x in dirs if not x.startswith('.'))
        rel = os.path.relpath(root, d)
        ns = '' if rel == '.' else rel.replace(os.sep, ':') + ':'
        for f in sorted(files):
            if not f.endswith('.md'):
                continue
            desc, _ = _describe(os.path.join(root, f))
            out.append({'name': '/' + prefix + ns + f[:-3], 'description': desc, 'scope': scope})
    return out


def _skills_in(d):
    out = []
    if not os.path.isdir(d):
        return out
    for x in sorted(os.listdir(d)):
        sk = os.path.join(d, x, 'SKILL.md')
        if os.path.isfile(sk):
            desc, name = _describe(sk)
            out.append({'name': '/' + (name or x), 'description': desc, 'scope': 'skill'})
    return out


def slash_commands(executor, home=None, repo_dirs=()):
    """[{name, description, scope: user|project|skill}] — claude: ~/.claude/commands, <repo>/.claude/commands and skill
    names (~/.claude/skills, <repo>/.claude/skills); codex: ~/.codex/prompts (as /prompts:<name>); others: []."""
    if executor not in EXECUTORS:
        raise ExecutorError(tr('No such agent: {executor}', executor=executor), 404)
    home = os.path.expanduser(home or '~')
    out = []
    if executor == 'claude':
        out += _commands_in(os.path.join(home, '.claude', 'commands'), 'user')
        for r in repo_dirs or ():
            out += _commands_in(os.path.join(r, '.claude', 'commands'), 'project')
        out += _skills_in(os.path.join(home, '.claude', 'skills'))
        for r in repo_dirs or ():
            out += _skills_in(os.path.join(r, '.claude', 'skills'))
    elif executor == 'codex':
        out += _commands_in(os.path.join(home, '.codex', 'prompts'), 'user', prefix='prompts:')
    seen, uniq = set(), []
    for c in out:
        if c['name'] not in seen:
            seen.add(c['name'])
            uniq.append(c)
    return uniq


# ---------------------------------------------------------------- versions and a one-line check (Settings › Executors)

CHECK_PROMPT = 'Reply with exactly two letters: OK'
CHECK_KEY = 'executor.checks'
CHECK_TIMEOUT_S = 120
_versions: dict = {}


def version(path):
    """`<cli> --version`, first line, cached per (path, mtime). '' when it cannot be read."""
    if not path:
        return ''
    try:
        key = (path, os.path.getmtime(path))
    except OSError:
        return ''
    if key in _versions:
        return _versions[key]
    import subprocess
    try:
        r = subprocess.run([path, '--version'], capture_output=True, text=True, timeout=10)
        out = ((r.stdout or '') + (r.stderr or '')).strip().splitlines()
        v = out[0][:60] if out else ''
    except Exception:
        v = ''
    _versions[key] = v
    return v


def check_argv(name, binary):
    """(argv, stdin) for a tiny headless call that proves the CLI starts, is signed in and answers. No tools, read
    only where the CLI has such a mode, a budget cap where it has one."""
    if name == 'claude':
        return ([binary, '-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config',
                 '--no-session-persistence', '--max-budget-usd', '0.10'], CHECK_PROMPT)
    if name == 'codex':
        return [binary, 'exec', '--skip-git-repo-check', '-s', 'read-only', '-'], CHECK_PROMPT
    if name == 'gemini':
        return [binary, '-p', CHECK_PROMPT, '-o', 'json', '--approval-mode', 'plan'], None
    return build_argv(name, binary, prompt=CHECK_PROMPT), None


_SIGN_IN = {
    'gemini': N_('Not signed in: run gemini once in a terminal, choose "Login with Google" and follow the prompts (or set GEMINI_API_KEY)'),
    'claude': N_('Not signed in: run claude in a terminal, then type /login'),
    'codex': N_('Not signed in: run codex login in a terminal'),
}
_TRUST = re.compile(r'not running in a trusted (directory|folder)', re.I)   # Gemini CLI refuses to start there
# CSI (colours, cursor), OSC (titles, links) and the two-byte escapes a CLI may print even when it is not on a tty
ANSI_RX = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]')
DETAIL_MAX = 2000


def strip_ansi(text):
    return ANSI_RX.sub('', text or '')


def check_dir(store):
    """Where the check runs: one fixed folder next to the hub's data, so a CLI that asks to trust a folder (Gemini CLI)
    needs to be told once, not for a new temp dir on every try."""
    d = os.path.join(os.path.dirname(os.path.abspath(store.path)), 'executor-check')
    os.makedirs(d, exist_ok=True)
    return d


_AUTH = re.compile(r'set an auth method|not logged in|please (run )?/?login|invalid api key|unauthorized|'
                   r'authentication (failed|required)|401', re.I)


def _error_text(*texts):
    """An error a CLI printed as JSON ({"error": {"message": …}}), else the last non-empty line."""
    import json
    for t in texts:
        k = (t or '').find('{')
        while k >= 0:
            try:
                j = json.loads(t[k:])
                err = j.get('error') if isinstance(j, dict) else None
                msg = err.get('message') if isinstance(err, dict) else (err if isinstance(err, str) else None)
                if msg:
                    return str(msg)
                break
            except Exception:
                k = t.find('{', k + 1)
    for t in texts:
        if _tail(t) and _tail(t) not in ('}', ']'):
            return _tail(t)
    return ''


def _hint(name, msg, raw='', folder=''):
    if msg and _AUTH.search(msg):
        return tr(_SIGN_IN.get(name, 'Not signed in')) + tr(' ({v0})', v0=msg[:120])
    if _TRUST.search(raw or '') or _TRUST.search(msg or ''):
        # never bypassed here (--skip-trust / GEMINI_CLI_TRUST_WORKSPACE): trusting a folder is the user's call
        return tr('Folder not trusted: run {name} once in {folder} and choose Trust', name=name, folder=folder)
    return msg


def _tail(text, n=200):
    lines = [x for x in (text or '').strip().splitlines() if x.strip()]
    return (lines[-1] if lines else '')[:n]


def check(cfg, store, name, run=None):
    """Run the one-line check in check_dir(), remember it in config_kv executor.checks and tell the tier health about
    it. Returns {ok, at, ms, note, dir, detail?}: note is one short line (ANSI escapes removed, a known failure turned
    into what to do), detail the raw output (last 2000 characters) when that says more."""
    import subprocess
    import time

    from . import health
    if name not in EXECUTORS:
        raise ExecutorError(tr('No such executor: {name}', name=name), 404)
    binary = find_bin(cfg, name)
    if not binary:
        raise ExecutorError(tr('{v0} is not installed', v0=EXECUTORS[name]["label"]), 409)
    argv, stdin = check_argv(name, binary)
    run = run or subprocess.run
    t0 = time.time()
    d = check_dir(store)
    try:
        r = run(argv, input=stdin, capture_output=True, text=True, timeout=CHECK_TIMEOUT_S, cwd=d)
        out, err, rc = r.stdout or '', r.stderr or '', r.returncode
    except subprocess.TimeoutExpired:
        out, err, rc = '', tr('No answer within {CHECK_TIMEOUT_S} seconds', CHECK_TIMEOUT_S=CHECK_TIMEOUT_S), -1
    except Exception as e:                       # cannot start at all
        out, err, rc = '', str(e), -1
    out, err = strip_ansi(out), strip_ansi(err)
    ms = int((time.time() - t0) * 1000)
    said = out
    if out.strip().startswith('{'):
        try:
            import json
            j = json.loads(out)
            said = str(j.get('result') or j.get('response') or '')
            if j.get('is_error'):
                rc = rc or 1
                err = err or said
        except Exception:
            pass
    ok = rc == 0 and 'OK' in said.upper()
    note = (tr('Answered: ') + _tail(said, 40)) if ok else \
        (_hint(name, _error_text(err, out), err + out, d) or tr('exit code {rc}', rc=rc))
    res = {'ok': ok, 'at': time.time(), 'ms': ms, 'note': note, 'dir': d}
    raw = '\n'.join(x.strip() for x in (err, out) if x.strip())
    if not ok and raw and raw != note:
        res['detail'] = raw[-DETAIL_MAX:]
    cur = dict(store.kv_get(CHECK_KEY, {}) or {})
    cur[name] = res
    store.kv_set(CHECK_KEY, cur)
    if ok:
        health.note_ok(store, name)
    else:
        health.note_failure(store, name, note)
    return res


def last_checks(store):
    v = store.kv_get(CHECK_KEY, {}) or {}
    return v if isinstance(v, dict) else {}
