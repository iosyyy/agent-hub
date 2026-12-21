"""Interface language for text the hub makes itself: API errors and texts the UI shows, CLI output, hook notes and
nudges sent to agents, MCP tool descriptions, the runner prompt.

English is the default; config `ui.lang` ("en" | "zh") picks the language. Messages are written in English in the
code (`tr('Saved {n} files', n=3)`); `agent_hub/i18n_zh.py` maps each English message to its Chinese text.
tests/test_i18n.py checks that every literal passed to tr() has a Chinese entry with the same placeholders.
Agent-written data (titles, statuses) is never translated.
"""
from __future__ import annotations

LANGS = ('en', 'zh')
DEFAULT_LANG = 'en'

# Test-only: the older test suites assert Chinese messages and set this to 'zh' (tests/__init__.py).
_force: str | None = None


def norm(value) -> str:
    v = str(value or '').strip().lower().replace('_', '-')
    if v in ('zh', 'zh-cn', 'zh-hans', 'cn'):
        return 'zh'
    return 'en' if v in ('en', 'en-us', 'en-gb') else DEFAULT_LANG


def lang(cfg=None) -> str:
    """The configured language: cfg['ui']['lang'] when a config dict is given, else the loaded config."""
    if _force:
        return _force
    try:
        if cfg is None:
            from . import config as C
            cfg = C.get().raw
        return norm(((cfg or {}).get('ui') or {}).get('lang'))
    except Exception:
        return DEFAULT_LANG


def tr(msg: str, /, *, lang_: str | None = None, **kw) -> str:
    """`msg` (English) in the interface language, with {placeholders} filled from kw."""
    lg = lang_ or lang()
    text = msg
    if lg == 'zh':
        from .i18n_zh import ZH
        text = ZH.get(msg, msg)
    return text.format(**kw) if kw else text


def pick(en: str, zh: str, lang_: str | None = None) -> str:
    """For long texts kept side by side (prompt templates, MCP instructions): the one for the interface language."""
    return zh if (lang_ or lang()) == 'zh' else en


def N_(msg: str) -> str:
    """Marks an English message kept in a module-level table; translate it where it is shown: tr(TABLE[k])."""
    return msg


# name -> English punctuation; the Chinese forms are agent_hub.i18n_zh.PUNCT.
PUNCT = {'colon': ': ', 'comma': ', ', 'list': ', ', 'semi': '; ', 'lparen': ' (', 'rparen': ')', 'period': '.',
         'lquote': '"', 'rquote': '"'}


def punct(name: str) -> str:
    """Punctuation between translated pieces: punct('colon') is ': ' in English and a full-width colon in Chinese."""
    if lang() == 'zh':
        from .i18n_zh import PUNCT as PUNCT_ZH
        return PUNCT_ZH[name]
    return PUNCT[name]


ZH_SLOT = '/*@zh@*/{}/*@zh@*/'


def progress_page_html(path: str) -> str:
    """The progress page template at `path` with its Chinese texts filled in. The page picks its language when it is
    shown (<html data-lang>), so the copy carries both; a template without the slot is returned unchanged."""
    with open(path, encoding='utf-8') as fh:
        html = fh.read()
    if ZH_SLOT not in html:
        return html
    import json

    from .i18n_zh import PROGRESS_PAGE
    from .locale_zh_matchers import NO_DIFF_WORDS
    data = dict(PROGRESS_PAGE, **{'@no-diff': list(NO_DIFF_WORDS)})
    return html.replace(ZH_SLOT, json.dumps(data, ensure_ascii=False).replace('</', '<\\/'), 1)


def write_progress_page(src: str, dst: str) -> None:
    """Copies the progress page template to `dst` with its Chinese texts filled in."""
    with open(dst, 'w', encoding='utf-8') as fh:
        fh.write(progress_page_html(src))
