#!/usr/bin/env python3
"""Release helpers for .github/workflows/release.yml.

    python3 scripts/release_notes.py notes 0.3.0        print the CHANGELOG.md section of that version
    python3 scripts/release_notes.py check-version 0.3.0 exit 1 unless every version field says 0.3.0

The CHANGELOG follows Keep a Changelog: a section starts with "## [X.Y.Z]" and ends at the next "## " heading.
"""
from __future__ import annotations

import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _read(rel: str) -> str:
    with open(os.path.join(ROOT, rel), encoding='utf-8') as fh:
        return fh.read()


def notes(version: str, changelog: str | None = None) -> str:
    """The body of the CHANGELOG section for `version` (without its heading), stripped; '' when there is none."""
    text = _read('CHANGELOG.md') if changelog is None else changelog
    head = re.compile(r'^## \[' + re.escape(version) + r'\][^\n]*\n', re.M)
    m = head.search(text)
    if not m:
        return ''
    rest = text[m.end():]
    nxt = re.search(r'^## ', rest, re.M)
    body = rest[:nxt.start()] if nxt else rest
    body = re.sub(r'^\[[^\]]+\]:\s*\S+\s*$', '', body, flags=re.M)     # link reference definitions
    return body.strip()


def versions() -> dict[str, str]:
    """Every place the version is written, by file."""
    out = {}
    m = re.search(r'^__version__\s*=\s*[\'"]([^\'"]+)', _read('agent_hub/__init__.py'), re.M)
    out['agent_hub/__init__.py'] = m.group(1) if m else ''
    m = re.search(r'^version\s*=\s*"([^"]+)"', _read('pyproject.toml'), re.M)
    out['pyproject.toml'] = m.group(1) if m else ''
    for rel in ('package.json', 'packages/web/package.json', 'packages/ui/package.json'):
        out[rel] = json.loads(_read(rel)).get('version', '')
    return out


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[0] not in ('notes', 'check-version'):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    cmd, version = argv[0], argv[1].lstrip('v')
    if cmd == 'notes':
        body = notes(version)
        if not body:
            print(f'CHANGELOG.md has no section for {version}', file=sys.stderr)
            return 1
        print(body)
        return 0
    bad = {f: v for f, v in versions().items() if v != version}
    for f, v in bad.items():
        print(f'{f} says {v or "(none)"}, the tag says {version}', file=sys.stderr)
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
