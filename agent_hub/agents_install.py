"""`hub agents install | uninstall | check`: let Claude Code and Codex report their own state and use the board.

install adds, without touching any other entry:
  Claude Code  ~/.claude/settings.json  hooks SessionStart, UserPromptSubmit (sync: they may hand the agent a short
               note about its task), PostToolUse, Stop, SubagentStop, Notification, SessionEnd (async) running
               `<python> <hub> hook claude <Event>`; and the MCP server via `claude mcp add -s user agent-hub -- <python>
               <hub> mcp` (user MCP servers live in ~/.claude.json, which only the claude CLI should write).
  Codex        $CODEX_HOME/hooks.json (Codex 0.179 reads hooks from there; feature `hooks` is stable and on) with
               SessionStart, UserPromptSubmit, PermissionRequest, PostToolUse, Stop, Interrupt, SessionEnd running
               `<python> <hub> hook codex <Event>`; and `[mcp_servers.agent-hub]` in $CODEX_HOME/config.toml. The
               existing `notify = [...]` program is left exactly as it is.
Every hook command ends in `2>/dev/null || true`, so even a broken or missing hub never fails (or, with exit code 2,
blocks) an agent turn. Files are backed up (<file>.agent-hub-backup-<time>) before they are written; --dry-run prints
the exact changes (a diff per file and the commands) and writes nothing. uninstall removes only our entries.
check reports, per agent, whether the hooks and the MCP server are configured and when a hook last reached the hub.
"""
from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import shutil
import subprocess
import sys
import time

from . import config as C
from .i18n import punct, tr

MCP_NAME = 'agent-hub'
CLAUDE_EVENTS = ('SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'SubagentStop', 'Notification', 'SessionEnd')
CLAUDE_SYNC = ('SessionStart', 'UserPromptSubmit', 'Stop')   # Stop may ask an unfiled session to file itself: async hooks cannot block
CODEX_EVENTS = ('SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop', 'Interrupt',
                'SessionEnd')
MARK_RX = re.compile(r'\bhook (claude|codex) [A-Za-z]+ 2>/dev/null \|\| true$')
TIMEOUT_S = 5


def default_hub():
    """The installed copy (stable across upgrades), else this checkout."""
    inst = os.path.expanduser('~/.local/share/agent-hub/current/bin/hub')
    return inst if os.path.isfile(inst) else os.path.join(C.REPO_DIR, 'bin', 'hub')


def default_python():
    """python3 on PATH as named there (/opt/homebrew/bin/python3 survives brew upgrades; the Cellar path does
    not), else this interpreter."""
    p = shutil.which('python3')
    return p if p and os.path.isabs(p) else sys.executable


def hub_supports_hooks(hub):
    root = os.path.dirname(os.path.dirname(os.path.realpath(hub)))
    return os.path.isfile(os.path.join(root, 'agent_hub', 'hooks.py'))


def _q(s):
    return '"' + s.replace('"', '\\"') + '"'


def hook_cmd(py, hub, agent, event):
    return f'{_q(py)} {_q(hub)} hook {agent} {event} 2>/dev/null || true'


def ours(h):
    return isinstance(h, dict) and isinstance(h.get('command'), str) and bool(MARK_RX.search(h['command']))


# ---------------------------------------------------------------- hooks files (same shape for Claude and Codex)

def merge_hooks(doc, agent, events, py, hub, sync=None, async_others=False):
    """doc: the settings / hooks.json object. Our group per event is replaced (one group, ours only); other groups
    and other hooks stay as they are, in order. Returns the new object."""
    doc = json.loads(json.dumps(doc or {}))
    hooks = doc.setdefault('hooks', {})
    if not isinstance(hooks, dict):
        raise ValueError(tr('hooks is not an object; not touching it'))
    for ev in events:
        groups = [g for g in (hooks.get(ev) or []) if not _only_ours(g)]
        for g in groups:
            if isinstance(g, dict) and isinstance(g.get('hooks'), list):
                g['hooks'] = [h for h in g['hooks'] if not ours(h)]
        h = {'type': 'command', 'command': hook_cmd(py, hub, agent, ev), 'timeout': TIMEOUT_S}
        if async_others and ev not in (sync or ()):
            h['async'] = True
        groups.append({'hooks': [h]})
        hooks[ev] = groups
    return doc


def _only_ours(g):
    hs = g.get('hooks') if isinstance(g, dict) else None
    return isinstance(hs, list) and hs and all(ours(h) for h in hs)


def remove_hooks(doc):
    doc = json.loads(json.dumps(doc or {}))
    hooks = doc.get('hooks')
    if not isinstance(hooks, dict):
        return doc
    for ev in list(hooks):
        groups = []
        for g in hooks.get(ev) or []:
            if _only_ours(g):
                continue
            if isinstance(g, dict) and isinstance(g.get('hooks'), list):
                g['hooks'] = [h for h in g['hooks'] if not ours(h)]
            groups.append(g)
        if groups:
            hooks[ev] = groups
        else:
            del hooks[ev]
    return doc


def installed_events(doc):
    out = []
    for ev, groups in ((doc or {}).get('hooks') or {}).items():
        if any(ours(h) for g in groups or [] if isinstance(g, dict) for h in g.get('hooks') or []):
            out.append(ev)
    return out


# ---------------------------------------------------------------- codex config.toml

TABLE_RX = re.compile(r'^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$')


def _toml_str(s):
    return json.dumps(s, ensure_ascii=False)          # a JSON string is a valid TOML basic string


# Codex asks a person before every MCP tool call that is not marked approve; agents could not file themselves in
# `codex exec`. Only reads and the agent's own reports: runs, approvals and task edits
# still ask.
CODEX_AUTO_APPROVE = ('whoami', 'get_context', 'board_overview', 'list_tasks', 'get_task', 'list_unclaimed',
                      'list_issues', 'get_issue', 'get_run', 'claim_task', 'release_task', 'set_status',
                      'link_requirement', 'report_progress', 'set_meta')


def mcp_block(py, hub):
    tools = ''.join(f'\n[mcp_servers.{MCP_NAME}.tools.{t}]\napproval_mode = "approve"\n' for t in CODEX_AUTO_APPROVE)
    return (f'[mcp_servers.{MCP_NAME}]\ncommand = {_toml_str(py)}\nargs = [{_toml_str(hub)}, "mcp"]\n'
            f'startup_timeout_sec = 20\n' + tools)


def _split_tables(text):
    """[(table name or None for the preamble, lines)]"""
    parts, name, cur = [], None, []
    for line in text.splitlines(keepends=True):
        m = TABLE_RX.match(line)
        if m:
            parts.append((name, cur))
            name, cur = m.group(1).strip(), []
        cur.append(line)
    parts.append((name, cur))
    return parts


def _is_ours_table(name):
    return name is not None and (name == f'mcp_servers.{MCP_NAME}' or name.startswith(f'mcp_servers.{MCP_NAME}.')
                                 or name in (f'mcp_servers."{MCP_NAME}"',))


def toml_remove_mcp(text):
    parts = _split_tables(text)
    out = ''.join(''.join(lines) for name, lines in parts if not _is_ours_table(name))
    if any(_is_ours_table(n) for n, _ in parts) and out.endswith('\n\n'):
        out = out.rstrip('\n') + '\n'           # the blank line install put before our table
    return out


def toml_add_mcp(text, py, hub):
    base = toml_remove_mcp(text)
    if base and not base.endswith('\n'):
        base += '\n'
    sep = '' if not base or base.endswith('\n\n') else '\n'
    return base + sep + mcp_block(py, hub)


def toml_has_mcp(text):
    return any(_is_ours_table(n) for n, _ in _split_tables(text or ''))


# ---------------------------------------------------------------- plan / apply

class Plan:
    def __init__(self):
        self.files = []        # (path, old text or None, new text)
        self.cmds = []         # [argv]
        self.notes = []

    def diff(self):
        out = []
        for path, old, new in self.files:
            if old == new:
                out.append(tr('# {path}: nothing to change', path=path))
                continue
            out += difflib.unified_diff((old or '').splitlines(), new.splitlines(), fromfile=path + tr('(now)'),
                                        tofile=path + tr('(after)'), lineterm='')
        for c in self.cmds:
            out.append('$ ' + ' '.join(_shq(x) for x in c))
        out += ['# ' + n for n in self.notes]
        return '\n'.join(out)


def _shq(s):
    return s if re.match(r'^[\w@%+=:,./-]+$', s) else "'" + s.replace("'", "'\\''") + "'"


def _read(path):
    try:
        with open(path, encoding='utf-8') as f:
            return f.read()
    except FileNotFoundError:
        return None


def _json_text(doc):
    return json.dumps(doc, ensure_ascii=False, indent=2) + '\n'


def paths(claude_dir=None, codex_dir=None):
    cd = claude_dir or os.path.expanduser('~/.claude')
    xd = codex_dir or os.environ.get('CODEX_HOME') or os.path.expanduser('~/.codex')
    return {'claude_settings': os.path.join(cd, 'settings.json'), 'codex_hooks': os.path.join(xd, 'hooks.json'),
            'codex_config': os.path.join(xd, 'config.toml')}


def plan(action, claude=True, codex=True, py=None, hub=None, claude_dir=None, codex_dir=None):
    py = py or default_python()
    hub = hub or default_hub()
    p = paths(claude_dir, codex_dir)
    pl = Plan()
    if claude:
        old = _read(p['claude_settings'])
        doc = json.loads(old) if old and old.strip() else {}
        new = merge_hooks(doc, 'claude', CLAUDE_EVENTS, py, hub, sync=CLAUDE_SYNC, async_others=True) \
            if action == 'install' else remove_hooks(doc)
        pl.files.append((p['claude_settings'], old, _json_text(new)))
        if action == 'install':
            pl.cmds.append(['claude', 'mcp', 'add', '-s', 'user', MCP_NAME, '--', py, hub, 'mcp'])
        else:
            pl.cmds.append(['claude', 'mcp', 'remove', '-s', 'user', MCP_NAME])
    if codex:
        old = _read(p['codex_hooks'])
        doc = json.loads(old) if old and old.strip() else {}
        new = merge_hooks(doc, 'codex', CODEX_EVENTS, py, hub) if action == 'install' else remove_hooks(doc)
        pl.files.append((p['codex_hooks'], old, _json_text(new)))
        oldt = _read(p['codex_config']) or ''
        newt = toml_add_mcp(oldt, py, hub) if action == 'install' else toml_remove_mcp(oldt)
        pl.files.append((p['codex_config'], oldt if os.path.exists(p['codex_config']) else None, newt))
        if action == 'install' and not re.search(r'(?m)^\s*hooks\s*=\s*true', oldt):
            pl.notes.append(tr("Codex's [features] has no hooks = true; it is on by default since 0.179, so if it was turned off, turn it back on yourself"))
    if action == 'install' and not hub_supports_hooks(hub):
        pl.notes.append(tr('{hub} is not a build with hooks yet: run bin/hub install first, then install the hooks (the trailing || true keeps an agent from getting stuck)', hub=hub))
    return pl


def apply(pl, run=subprocess.run, stamp=None):
    stamp = stamp or time.strftime('%Y%m%d-%H%M%S')
    done = []
    for path, old, new in pl.files:
        if old == new:
            continue
        if old is not None:
            bak = f'{path}.agent-hub-backup-{stamp}'
            shutil.copy2(path, bak)
            done.append(tr('backup ') + bak)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + '.agent-hub-tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            f.write(new)
        os.replace(tmp, path)
        done.append(tr('wrote ') + path)
    for c in pl.cmds:
        try:
            r = run(c, capture_output=True, text=True, timeout=60)
            ok = r.returncode == 0
            msg = ((r.stdout or '') + (r.stderr or '')).strip().splitlines()[-1:] if not ok else []
            if not ok and c[2] == 'remove':
                done.append(tr('ran ') + ' '.join(c) + tr(' (was not there)'))
                continue
            if not ok and 'already exists' in ' '.join(msg):
                done.append(' '.join(c) + tr(': already there'))
                continue
            done.append((tr('ran ') if ok else tr('failed ')) + ' '.join(c) + ((punct('colon') + msg[0]) if msg else ''))
        except Exception as e:
            done.append(tr('failed {v0}: {v1}', v0=" ".join(c), v1=type(e).__name__))
    return done


# ---------------------------------------------------------------- check

def check(claude_dir=None, codex_dir=None, st=None, now=None, run=subprocess.run):
    now = now or time.time()
    p = paths(claude_dir, codex_dir)
    rows = []
    cs = _read(p['claude_settings'])
    ev = installed_events(json.loads(cs)) if cs and cs.strip() else []
    rows.append((tr('Claude hooks'), punct('list').join(ev) if ev else tr('not installed (hub agents install --claude)')))
    try:
        r = run(['claude', 'mcp', 'get', MCP_NAME], capture_output=True, text=True, timeout=20)
        rows.append(('Claude MCP', tr('configured') if r.returncode == 0 else tr('not configured')))
    except Exception:
        rows.append(('Claude MCP', tr('cannot check (no claude command found)')))
    xh = _read(p['codex_hooks'])
    ev = installed_events(json.loads(xh)) if xh and xh.strip() else []
    rows.append((tr('Codex hooks'), punct('list').join(ev) if ev else tr('not installed (hub agents install --codex)')))
    rows.append(('Codex MCP', tr('configured') if toml_has_mcp(_read(p['codex_config']) or '') else tr('not configured')))
    if st is not None:
        from . import collab as CL
        for agent, a in CL.recent_beats(st, now).items():
            label = 'Claude' if agent == 'claude' else 'Codex'
            if not a['last']:
                rows.append((tr('{label} last report', label=label), tr('no hook received in the last 24 hours')))
            else:
                mins = int((now - a['last']) / 60)
                evs = punct('list').join(f'{k}×{v}' for k, v in sorted(a['events'].items()))
                rows.append((tr('{label} last report', label=label), tr('{mins} minutes ago; {v1} conversations in 24 hours (last event {evs})', mins=mins, v1=a["count"], evs=evs)))
    return rows


def main(argv):
    ap = argparse.ArgumentParser(prog='hub agents')
    ap.add_argument('action', choices=('install', 'uninstall', 'check'))
    ap.add_argument('--claude', action='store_true')
    ap.add_argument('--codex', action='store_true')
    ap.add_argument('--dry-run', dest='dry_run', action='store_true')
    ap.add_argument('--hub', help=tr('hub program path (default: the installed ~/.local/share/agent-hub/current/bin/hub)'))
    ap.add_argument('--python', help=tr('python3 path (default: the current interpreter)'))
    ap.add_argument('--claude-dir')
    ap.add_argument('--codex-dir')
    a = ap.parse_args(argv)
    both = not a.claude and not a.codex
    if a.action == 'check':
        from .server import writes as W
        rows = check(a.claude_dir, a.codex_dir, W.get_store())
        w = max(len(k) for k, _ in rows)
        for k, v in rows:
            print(f'{k.ljust(w)}  {v}')
        return 0
    pl = plan(a.action, claude=a.claude or both, codex=a.codex or both, py=a.python, hub=a.hub,
              claude_dir=a.claude_dir, codex_dir=a.codex_dir)
    print(pl.diff())
    if a.dry_run:
        print(tr('# dry run: nothing written'))
        return 0
    for line in apply(pl):
        print(line)
    return 0
