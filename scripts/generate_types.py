#!/usr/bin/env python3
"""Generate shared/types.ts from the Python side (standard library only).

Sources:
  agent_hub/model.py      dataclasses (PrRef, SessionRecord, SourceHealth) and their enum tuples
  scripts/api_schema.py   TypedDicts for the board / write / dispatch / chat payloads (docs/api-v2.md, api-v3.md)

    python3 scripts/generate_types.py           write shared/types.ts
    python3 scripts/generate_types.py --check   exit 1 when shared/types.ts is stale (CI)
"""

from __future__ import annotations

import argparse
import dataclasses
import os
import re
import sys
import types
import typing

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = os.path.join(ROOT, "shared", "types.ts")
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import api_schema  # noqa: E402

from agent_hub import model  # noqa: E402

NoneType = type(None)


def ts_literal(v) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(v)
    return '"' + str(v).replace("\\", "\\\\").replace('"', '\\"') + '"'


def ts_type(t, names: dict) -> str:
    """Python annotation -> TypeScript type. `names` maps known objects to their exported TS names."""
    for obj, name in names.items():
        if t is obj:
            return name
    origin = typing.get_origin(t)
    args = typing.get_args(t)
    if origin is typing.Literal:
        return " | ".join(ts_literal(a) for a in args)
    if origin is typing.Union or origin is types.UnionType:
        parts = [ts_type(a, names) for a in args if a is not NoneType]
        if NoneType in args:
            parts.append("null")
        return " | ".join(parts)
    if origin in (list, list):
        inner = ts_type(args[0], names) if args else "unknown"
        return f"Array<{inner}>" if " " in inner else f"{inner}[]"
    if origin in (dict, dict):
        v = ts_type(args[1], names) if len(args) == 2 else "unknown"
        return f"Record<string, {v}>"
    if origin is not None and getattr(origin, "__name__", "") in ("NotRequired", "Required"):
        return ts_type(args[0], names)
    if t is str:
        return "string"
    if t in (int, float):
        return "number"
    if t is bool:
        return "boolean"
    if t is list:
        return "unknown[]"
    if t is dict:
        return "Record<string, unknown>"
    if t is NoneType:
        return "null"
    if t is typing.Any:
        return "unknown"
    raise TypeError(f"cannot map {t!r} to TypeScript")


def doc(text: str | None, indent: str = "") -> str:
    if not text:
        return ""
    lines = [ln.strip() for ln in text.strip().splitlines()]
    if len(lines) == 1:
        return f"{indent}/** {lines[0]} */\n"
    body = "".join(f"{indent} * {ln}\n" if ln else f"{indent} *\n" for ln in lines)
    return f"{indent}/**\n{body}{indent} */\n"


def field_comments(cls) -> dict:
    """Trailing `# comment` of each field in a class body, read from the source file."""
    import inspect

    try:
        src, _ = inspect.getsourcelines(cls)
    except (OSError, TypeError):
        return {}
    out = {}
    for ln in src:
        m = re.match(r"\s+(\w+)\s*:\s*[^#]*#\s*(.+)$", ln)
        if m:
            out[m.group(1)] = m.group(2).strip()
    return out


def dataclass_ts(cls, names: dict) -> str:
    hints = typing.get_type_hints(cls)
    notes = field_comments(cls)
    rows = []
    for f in dataclasses.fields(cls):
        rows.append(doc(notes.get(f.name), "  ") + f"  {f.name}: {ts_type(hints[f.name], names)};")
    auto = cls.__doc__ and cls.__doc__.startswith(cls.__name__ + "(")
    return doc(None if auto else cls.__doc__) + f"export type {names[cls]} = {{\n" + "\n".join(rows) + "\n};\n"


def typeddict_ts(cls, names: dict) -> str:
    hints = typing.get_type_hints(cls, include_extras=True)
    notes = field_comments(cls)
    base = (
        [b for b in cls.__orig_bases__ if typing.is_typeddict(b) and b in names]
        if hasattr(cls, "__orig_bases__")
        else []
    )
    inherited = set().union(*(typing.get_type_hints(b).keys() for b in base)) if base else set()
    rows = []
    for key, t in hints.items():
        if key in inherited:
            continue
        optional = key in cls.__optional_keys__
        js = api_schema.RENAME.get(key, key)
        note = notes.get(key)
        if note and "emitted as" in note:
            note = None
        rows.append(doc(note, "  ") + f"  {js}{'?' if optional else ''}: {ts_type(t, names)};")
    body = "{\n" + "\n".join(rows) + "\n}"
    head = " & ".join(names[b] for b in base)
    rhs = f"{head} & {body}" if head else body
    docstring = cls.__doc__ if cls.__doc__ and not cls.__doc__.startswith(cls.__name__ + "(") else None
    return doc(docstring) + f"export type {names[cls]} = {rhs};\n"


def alias_doc(name: str) -> str | None:
    """The string literal right after a module-level alias in api_schema.py is its doc."""
    lines = open(api_schema.__file__, encoding="utf-8").read().splitlines()
    for i, ln in enumerate(lines):
        if not ln.startswith(f"{name} = "):
            continue
        j = i + 1
        while j < len(lines) and (lines[j].startswith((" ", "\t", "]", ")")) and not lines[j].startswith('"""')):
            j += 1
        if j < len(lines) and lines[j].startswith('"""'):
            text = lines[j][3:]
            while '"""' not in text and j + 1 < len(lines):
                j += 1
                text += "\n" + lines[j]
            return text.split('"""')[0]
        return None
    return None


def render() -> str:
    names: dict = {}
    model_classes = [model.PrRef, model.SessionRecord, model.SourceHealth]
    for c in model_classes:
        names[c] = c.__name__
    for n in api_schema.EXPORTS:
        names.setdefault(getattr(api_schema, n), n)
    out = [
        "// GENERATED by scripts/generate_types.py from agent_hub/model.py and scripts/api_schema.py.",
        "// Do not edit by hand: change the Python side, then run `pnpm generate-types`.",
        "/* eslint-disable */",
        "",
        "// ---- agent_hub/model.py ----",
        "",
    ]
    out.append(f"export const SOURCES = {ts_tuple(model.SOURCES)} as const;\n")
    out.append(f"export const SESSION_STATES = {ts_tuple(model.SESSION_STATES)} as const;\n")
    out.append(f"export const COLUMNS = {ts_tuple(model.COLUMNS)} as const;\n")
    for c in model_classes:
        out.append(dataclass_ts(c, names))
    out.append("// ---- scripts/api_schema.py (docs/api-v2.md, docs/api-v3.md) ----\n")
    for n in api_schema.EXPORTS:
        obj = getattr(api_schema, n)
        if typing.is_typeddict(obj):
            out.append(typeddict_ts(obj, names))
        else:
            own = {k: v for k, v in names.items() if k is not obj}
            out.append(doc(alias_doc(n)) + f"export type {n} = {ts_type(obj, own)};\n")
    return "\n".join(out).rstrip() + "\n"


def ts_tuple(xs) -> str:
    return "[" + ", ".join(ts_literal(x) for x in xs) + "]"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true", help="exit 1 when shared/types.ts is stale")
    a = ap.parse_args(argv)
    text = render()
    if a.check:
        try:
            with open(TARGET, encoding="utf-8") as fh:
                cur = fh.read()
        except OSError:
            cur = ""
        if cur != text:
            print("shared/types.ts is stale: run `pnpm generate-types`", file=sys.stderr)
            return 1
        print("shared/types.ts is up to date")
        return 0
    os.makedirs(os.path.dirname(TARGET), exist_ok=True)
    with open(TARGET, "w", encoding="utf-8") as fh:
        fh.write(text)
    print(f"wrote {os.path.relpath(TARGET, ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
