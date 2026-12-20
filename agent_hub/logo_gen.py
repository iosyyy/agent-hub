"""A logo for a space whose repos have no icon, drawn by Codex.

One attempt per space per day, in a background thread: `codex exec -s read-only` in an empty temp dir, asked for one
self-contained SVG; the reply is checked (one <svg>, no scripts / event handlers / external references, ≤ 20 KB) and
saved as <data>/logos/<KEY>.svg. agent_hub.spaces serves a repo icon first and this one only when there is none.
"""
from __future__ import annotations

import os
import re
import subprocess
import tempfile
import threading
import time

from . import config

RETRY_S = 24 * 3600
MAX_BYTES = 20 * 1024
_busy: set = set()
_lock = threading.Lock()

SVG_RX = re.compile(r'<svg\b[\s\S]*?</svg>', re.I)
BAD_RX = re.compile(r'<script|<foreignObject|\son[a-z]+\s*=|javascript:|(?:href|src)\s*=\s*["\'](?!#)|@import|url\(\s*["\']?(?!#)',
                    re.I)

PROMPT = """Design a small app logo for the software project "{name}" (short key {key}).
{context}
Reply with ONLY one self-contained SVG document and nothing else: viewBox="0 0 64 64", width="64" height="64",
a rounded-square background (rx 14) in one solid colour, and a simple bold mark or monogram in white on it that reads
well at 16x16 px. Flat shapes only: no text other than at most two letters, no gradients, no filters, no images, no
scripts, no external references, no comments. Keep it under 2 KB."""


def logos_dir():
    return os.path.join(config.data_dir(), 'logos')


def path_for(key):
    return os.path.join(logos_dir(), f'{key}.svg')


def existing(key):
    p = path_for(key)
    return p if os.path.isfile(p) else None


def clean_svg(text):
    """The SVG in Codex's reply when it is safe to serve as an image, else None."""
    m = SVG_RX.search(text or '')
    if not m:
        return None
    svg = m.group(0).strip()
    if len(svg.encode()) > MAX_BYTES or BAD_RX.search(svg) or svg.lower().count('<svg') != 1:
        return None
    if 'xmlns=' not in svg[:200]:
        svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"', 1)
    return svg


def _tried_recently(key, now):
    mark = os.path.join(logos_dir(), f'{key}.tried')
    try:
        return now - os.path.getmtime(mark) < RETRY_S
    except OSError:
        return False


CONTEXT_REPO = ("First look around the repository you are in (README, package.json / pyproject, app or product name, "
                "what it does, any brand colours already used) and design a mark that fits what this project actually "
                "is. Do not change any file.")
CONTEXT_NONE = "There is no repository to look at: base the mark on the project name."


def _root(repos):
    import glob as _g
    for g in repos or []:
        for r in sorted(_g.glob(os.path.expanduser(g))):
            if os.path.isdir(r) and '/.worktrees/' not in r and '/.claude/worktrees/' not in r:
                return r
    return None


def _env(codex_bin):
    """The hub may run with a short PATH: codex (a node script under volta / homebrew) needs its own dir and node."""
    extra = [os.path.dirname(os.path.realpath(codex_bin)), os.path.dirname(codex_bin),
             os.path.expanduser('~/.volta/bin'), '/opt/homebrew/bin', '/usr/local/bin']
    path = os.pathsep.join([*extra, os.environ.get('PATH', '/usr/bin:/bin')])
    return {**os.environ, 'PATH': path, 'AGENT_HUB_QUIET_RUN': '1'}


def _run(key, name, codex_bin, timeout=300, repos=None):
    os.makedirs(logos_dir(), exist_ok=True)
    with open(os.path.join(logos_dir(), f'{key}.tried'), 'w') as f:
        f.write(str(time.time()))
    root = _root(repos)
    with tempfile.TemporaryDirectory(prefix='hub-logo-') as d:
        out = os.path.join(d, 'reply.md')
        try:
            # read-only in the project's own repo, so the logo fits what it is
            subprocess.run([codex_bin, 'exec', '-s', 'read-only', '--skip-git-repo-check', '-C', root or d, '-o', out, '-'],
                           input=PROMPT.format(name=name, key=key, context=CONTEXT_REPO if root else CONTEXT_NONE), text=True, capture_output=True, timeout=timeout,
                           check=False, env=_env(codex_bin))
            with open(out, encoding='utf-8') as f:
                svg = clean_svg(f.read())
        except (OSError, subprocess.TimeoutExpired):
            svg = None
    if svg:
        tmp = path_for(key) + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            f.write(svg)
        os.replace(tmp, path_for(key))
    return bool(svg)


def ensure_async(key, name, cfg=None, now=None, repos=None):
    """Start drawing a logo for `key` unless one exists, one is being drawn, it was tried today, or there is no Codex."""
    now = now or time.time()
    if os.environ.get('AGENT_HUB_NO_LOGO_GEN') or existing(key) or _tried_recently(key, now):
        return False
    from .dispatch import runner_bin
    codex = runner_bin(cfg or {}, 'codex-exec')
    if not codex:
        return False
    with _lock:
        if key in _busy:
            return False
        _busy.add(key)

    def go():
        try:
            _run(key, name, codex, repos=repos)
        finally:
            with _lock:
                _busy.discard(key)

    threading.Thread(target=go, name=f'logo-{key}', daemon=True).start()
    return True
