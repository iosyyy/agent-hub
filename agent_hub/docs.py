"""Docs: pages attached to an issue or a project (designs, specs, reports, notes).

Stored under <data_dir>/docs/<id>/ and served read-only on the content port at /d/<id>/ (server/content.py), with a
sandbox CSP: docs are agent-written pages, their scripts run with no access to the app's origin.

  add_file(store, cfg, path, title, kind, with_dir=False)    a file: .html .htm .md .txt .png .jpg .svg, <= 5 MB;
                                                             with_dir links the file's whole directory (a design
                                                             page with sibling assets), else just the file
  resolve(doc, rel, links, cfg)                              the file a /d/<id>/<rel> request serves, or None
  delete(store, cfg, doc_id)                                 drops the doc and its folder (links only, never originals)
  add_content(store, cfg, content, title, kind, fmt)         text from the API body or stdin, html or md
  md_to_html(text)                                           a small Markdown subset, everything else escaped
Every error is a DocError (ValueError) with a Chinese message.

No second copy of a file: add_file links each original into the doc's folder instead of copying
it. Important kinds (spec, design, and anything whose title or file name says PRD) get a hard link, so the doc keeps
working when the original is moved or deleted; when the original is on another file system (no hard link possible) it
falls back to a symbolic link and the reply says so. Other kinds get a symbolic link. The doc row's `links` column
records every link ({rel: {"to": real path, "how": "hard"|"soft"}}); the content port serves a symbolic link only when
it is recorded there and still points at the recorded file. Pages generated here (index.html / __doc.html for
Markdown, text and images, and add_content) are written, not linked.
"""
from __future__ import annotations

import html
import os
import re
import shutil

from .store import new_id
from .i18n import tr

KINDS = ('design', 'spec', 'report', 'note')
FILE_EXTS = ('.html', '.htm', '.md', '.txt', '.png', '.jpg', '.svg')
MAX_FILE = 5 * 1024 * 1024
MAX_DIR = 50 * 1024 * 1024
MAX_DIR_FILES = 2000
SKIP_DIRS = ('.git', 'node_modules', '__pycache__', '.next', '.venv')
ID_RX = re.compile(r'^d_[0-9a-f]{4,32}$')
HARD_KINDS = ('spec', 'design')
PRD_RX = re.compile(r'(?<![a-z])prd(?![a-z])')
CSP = 'sandbox allow-scripts; frame-ancestors http://127.0.0.1:* http://localhost:*'


class DocError(ValueError):
    pass


# ---------------------------------------------------------------- places

def data_dir(cfg=None):
    if cfg is not None and hasattr(cfg, 'data_dir'):
        return cfg.data_dir
    if isinstance(cfg, dict) and cfg.get('data_dir'):
        return os.path.abspath(os.path.expanduser(cfg['data_dir']))
    from . import config
    return config.data_dir()


def docs_root(cfg=None):
    return os.path.join(data_dir(cfg), 'docs')


def content_port(cfg=None):
    env = os.environ.get('AGENT_HUB_CONTENT_PORT')
    if env and env.isdigit():
        return int(env)
    if cfg is not None and hasattr(cfg, 'content_port'):
        return int(cfg.content_port)
    if isinstance(cfg, dict):
        return int(((cfg.get('ports') or {}).get('content')) or 18801)
    return 18801


def doc_url(doc_id, cfg=None):
    return f'http://127.0.0.1:{content_port(cfg)}/d/{doc_id}/'


def doc_dir(doc_id, cfg=None):
    if not ID_RX.match(doc_id or ''):
        return None
    return os.path.join(docs_root(cfg), doc_id)


# ---------------------------------------------------------------- add

def _check_kind(kind):
    if kind not in KINDS:
        raise DocError(tr('The doc kind can only be design / spec / report / note'))


def _check_title(title):
    title = (title or '').strip()
    if not title:
        raise DocError(tr('The doc title cannot be empty'))
    return title[:200]


def _finish(store, cfg, tmp, doc_id, title, kind, entry, fmt, links=None):
    dest = os.path.join(docs_root(cfg), doc_id)
    os.replace(tmp, dest)
    store.add_doc(doc_id, title, kind, entry, fmt, links=links)
    out = {'id': doc_id, 'title': title, 'kind': kind, 'path': entry, 'format': fmt, 'url': doc_url(doc_id, cfg)}
    if links is not None:
        out.update(_storage(links))
    return out


def _storage(links):
    """{'storage': 'hardlink'|'symlink'|'mixed'|'generated', 'note'?} for the add reply."""
    hows = {v['how'] for v in links.values()}
    fell = sum(1 for v in links.values() if v.get('fallback'))
    storage = 'generated' if not hows else ('mixed' if len(hows) > 1 else ('hardlink' if hows == {'hard'} else 'symlink'))
    out = {'storage': storage}
    if fell:
        out['note'] = (tr('{fell} files are not on the same disk as the doc library, so no hard link could be made and a symbolic link was kept instead: the doc stops opening once the original file is moved or deleted', fell=fell))
    return out


def _tmp_dir(cfg, doc_id):
    root = docs_root(cfg)
    os.makedirs(root, exist_ok=True)
    tmp = os.path.join(root, f'.tmp-{doc_id}-{os.getpid()}')
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    return tmp


def _write(path, text):
    if os.path.lexists(path):        # a link to an original (hard or symbolic): drop the link, never write through it
        os.unlink(path)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


def _read_text(path):
    with open(path, 'rb') as f:
        return f.read().decode('utf-8', errors='replace')


def wants_hard_link(kind, title, path):
    """spec / design, or a title or file name that says PRD: these must survive the original being moved."""
    return kind in HARD_KINDS or bool(PRD_RX.search((title or '').lower())) or \
        bool(PRD_RX.search(os.path.basename(path or '').lower()))


def _link(src, dst, hard):
    """Link dst to the original src. Returns the links entry {'to', 'how'[, 'fallback']}."""
    to = os.path.realpath(src)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if hard:
        try:
            os.link(to, dst)
            return {'to': to, 'how': 'hard'}
        except OSError:              # EXDEV (another file system), EPERM, EMLINK…: a symbolic link instead
            os.symlink(to, dst)
            return {'to': to, 'how': 'soft', 'fallback': True}
    os.symlink(to, dst)
    return {'to': to, 'how': 'soft'}


def _link_dir(src, dst, hard, links):
    """Link every regular file of src into dst (no symlinks, no .git / node_modules / dot files); refuses a huge
    directory. Adds each link to links (rel -> entry)."""
    total, count = 0, 0
    plan = []
    for dp, dns, fns in os.walk(src):
        dns[:] = [d for d in dns if d not in SKIP_DIRS and not d.startswith('.')
                  and not os.path.islink(os.path.join(dp, d))]
        for fn in fns:
            f = os.path.join(dp, fn)
            if os.path.islink(f) or not os.path.isfile(f) or fn.startswith('.'):
                continue
            total += os.path.getsize(f)
            count += 1
            if total > MAX_DIR or count > MAX_DIR_FILES:
                raise DocError(tr('The directory is too large (at most {v0} MB, {MAX_DIR_FILES} files); drop --with-dir to add just this file', v0=MAX_DIR // 1024 // 1024, MAX_DIR_FILES=MAX_DIR_FILES))
            plan.append(f)
    for f in plan:
        rel = os.path.relpath(f, src)
        links[rel] = _link(f, os.path.join(dst, rel), hard)


def add_file(store, cfg, path, title, kind, with_dir=False):
    _check_kind(kind)
    title = _check_title(title)
    if not path or not os.path.isabs(path):
        raise DocError(tr('The file path must be absolute'))
    if not os.path.isfile(path) or os.path.islink(path):
        raise DocError(tr('File not found, or not a regular file'))
    ext = os.path.splitext(path)[1].lower()
    if ext not in FILE_EXTS:
        raise DocError(tr('Only ') + ' '.join(FILE_EXTS) + tr(' files are supported'))
    if os.path.getsize(path) > MAX_FILE:
        raise DocError(tr('File too large (at most {v0} MB)', v0=MAX_FILE // 1024 // 1024))
    doc_id = new_id('d_')
    tmp = _tmp_dir(cfg, doc_id)
    hard = wants_hard_link(kind, title, path)
    links = {}
    try:
        name = os.path.basename(path)
        if with_dir:
            _link_dir(os.path.dirname(path), tmp, hard, links)
        if ext in ('.html', '.htm'):
            if with_dir:
                entry = name
            else:
                links['index.html'] = _link(path, os.path.join(tmp, 'index.html'), hard)
                entry = 'index.html'
            fmt = 'html'
        elif ext == '.md':
            src = _read_text(path)
            if not with_dir:
                links['source.md'] = _link(path, os.path.join(tmp, 'source.md'), hard)
            gen = '__doc.html' if with_dir else 'index.html'
            links.pop(gen, None)
            _write(os.path.join(tmp, gen), page(title, md_to_html(src)))
            entry, fmt = gen, 'md'
        elif ext == '.txt':
            body = '<pre class="txt">' + html.escape(_read_text(path)) + '</pre>'
            gen = '__doc.html' if with_dir else 'index.html'
            links.pop(gen, None)
            _write(os.path.join(tmp, gen), page(title, body))
            entry, fmt = gen, 'txt'
        else:                                              # an image
            if not with_dir:
                links[name] = _link(path, os.path.join(tmp, name), hard)
            body = f'<figure><img src="{html.escape(_href_path(name))}" alt="{html.escape(title)}"></figure>'
            links.pop('__doc.html', None)
            _write(os.path.join(tmp, '__doc.html'), page(title, body))
            entry, fmt = '__doc.html', 'image'
        return _finish(store, cfg, tmp, doc_id, title, kind, entry, fmt, links=links)
    except Exception:
        _remove_tree(tmp)
        raise


def _href_path(name):
    from urllib.parse import quote
    return quote(name)


def add_content(store, cfg, content, title, kind, fmt=None):
    _check_kind(kind)
    title = _check_title(title)
    if not isinstance(content, str) or not content.strip():
        raise DocError(tr('The doc content cannot be empty'))
    if len(content.encode('utf-8')) > MAX_FILE:
        raise DocError(tr('Content too large (at most {v0} MB)', v0=MAX_FILE // 1024 // 1024))
    if fmt is None:
        fmt = 'html' if content.lstrip()[:1] == '<' else 'md'
    if fmt not in ('html', 'md'):
        raise DocError(tr('format can only be html or md'))
    doc_id = new_id('d_')
    tmp = _tmp_dir(cfg, doc_id)
    try:
        if fmt == 'md':
            _write(os.path.join(tmp, 'source.md'), content)
            _write(os.path.join(tmp, 'index.html'), page(title, md_to_html(content)))
        else:
            _write(os.path.join(tmp, 'index.html'), content)
        return _finish(store, cfg, tmp, doc_id, title, kind, 'index.html', fmt)
    except Exception:
        _remove_tree(tmp)
        raise


def entry_file(doc, cfg=None):
    d = doc_dir(doc['id'], cfg)
    return os.path.join(d, doc.get('path') or 'index.html') if d else None


def _remove_tree(d):
    """rmtree never follows a symbolic link (it unlinks it) and unlinking a hard link leaves the original's inode:
    the originals are never touched."""
    shutil.rmtree(d, ignore_errors=True)


def resolve(doc, rel, links, cfg=None):
    """The file /d/<id>/<rel> serves, or None (refused). Inside the doc's folder as before (symlinks followed, the
    result must stay in the folder); a symbolic link add_file made is followed to its original only while it is
    recorded in the doc row and still points at the recorded real path. Any other link out of the folder is refused."""
    from .server.security import safe_join
    root = doc_dir(doc['id'], cfg)
    if not root:
        return None
    rel = rel or doc.get('path') or 'index.html'
    lex = os.path.normpath(rel)
    if lex.startswith('..') or os.path.isabs(lex):
        return None
    if os.path.isdir(os.path.join(root, lex)) and not os.path.islink(os.path.join(root, lex)):
        lex = os.path.normpath(os.path.join(lex, 'index.html'))
    rec = (links or {}).get(lex)
    full = os.path.join(root, lex)
    if rec and rec.get('how') == 'soft' and os.path.islink(full):
        try:
            ok = os.readlink(full) == rec.get('to') and os.path.realpath(full) == rec.get('to')
        except OSError:
            ok = False
        if ok and safe_join(root, os.path.dirname(lex) or '.') is not None:
            return rec['to']
        return None
    return safe_join(root, lex)


def delete(store, cfg, doc_id):
    """Drop a doc: its row, its links and its folder. Linked originals stay where they are."""
    d = doc_dir(doc_id, cfg)
    if not d or not store.doc(doc_id):
        raise DocError(tr('No such doc: {doc_id}', doc_id=doc_id))
    store.delete_doc(doc_id)
    _remove_tree(d)


# ---------------------------------------------------------------- text for search

_TAG_RX = re.compile(r'<[^>]+>')
_DROP_RX = re.compile(r'<(script|style|svg|head)\b.*?</\1\s*>', re.I | re.S)


def strip_tags(s):
    s = _DROP_RX.sub(' ', s or '')
    s = _TAG_RX.sub(' ', s)
    return re.sub(r'\s+', ' ', html.unescape(s)).strip()


def doc_text(doc, cfg=None, limit=200_000):
    """Plain text of a doc for the search index ('' for images or unreadable files)."""
    f = entry_file(doc, cfg)
    if doc.get('format') == 'image' or not f or not os.path.isfile(f):
        return ''
    try:
        with open(f, 'rb') as fh:
            raw = fh.read(limit * 2).decode('utf-8', errors='replace')
    except OSError:
        return ''
    return strip_tags(raw)[:limit]


# ---------------------------------------------------------------- Markdown -> HTML (stdlib, a small subset)

_FENCE = re.compile(r'^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$')
_HEAD = re.compile(r'^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$')
_HR = re.compile(r'^\s{0,3}([-*_])(\s*\1){2,}\s*$')
_ITEM = re.compile(r'^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$')
_QUOTE = re.compile(r'^\s{0,3}>\s?(.*)$')
_TSEP = re.compile(r'^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$')
_SAFE_URL = re.compile(r'^(https?://|mailto:|#|/|\./|\.\./|[^:/?#]+(/|$|[?#]))', re.I)


def _safe_url(u):
    u = html.unescape(u).strip()
    if not _SAFE_URL.match(u) or re.match(r'^\s*(javascript|data|vbscript):', u, re.I):
        return None
    return html.escape(u, quote=True)


def inline(text):
    """Escape everything, then add code spans, images, links, autolinks, bold, italic, strikethrough."""
    keep = []

    def stash(h):
        keep.append(h)
        return f'\x00{len(keep) - 1}\x00'

    text = re.sub(r'(`+)(.+?)\1', lambda m: stash('<code>' + html.escape(m.group(2).strip()) + '</code>'), text)
    text = html.escape(text, quote=False)

    def img(m):
        u = _safe_url(m.group(2))
        alt = html.escape(html.unescape(m.group(1)), quote=True)
        return stash(f'<img src="{u}" alt="{alt}">') if u else m.group(1)

    def link(m):
        u = _safe_url(m.group(2))
        label = m.group(1)
        return stash(f'<a href="{u}" target="_blank" rel="noopener">') + label + stash('</a>') if u else label

    text = re.sub(r'!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+&quot;[^&]*&quot;|\s+"[^"]*")?\s*\)', img, text)
    text = re.sub(r'\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)', link, text)
    text = re.sub(r'&lt;(https?://[^\s<>]+?)&gt;',
                  lambda m: stash(f'<a href="{_safe_url(m.group(1))}" target="_blank" rel="noopener">'
                                  f'{m.group(1)}</a>'), text)
    text = re.sub(r'\*\*(?=\S)(.+?)(?<=\S)\*\*', r'<strong>\1</strong>', text)
    text = re.sub(r'(?<![\w])__(?=\S)(.+?)(?<=\S)__(?![\w])', r'<strong>\1</strong>', text)
    text = re.sub(r'(?<![*\w])\*(?=\S)(.+?)(?<=\S)\*(?![*\w])', r'<em>\1</em>', text)
    text = re.sub(r'(?<![\w])_(?=\S)(.+?)(?<=\S)_(?![\w])', r'<em>\1</em>', text)
    text = re.sub(r'~~(?=\S)(.+?)(?<=\S)~~', r'<del>\1</del>', text)
    return re.sub(r'\x00(\d+)\x00', lambda m: keep[int(m.group(1))], text)


def _cells(line):
    s = line.strip()
    if s.startswith('|'):
        s = s[1:]
    if s.endswith('|') and not s.endswith('\\|'):
        s = s[:-1]
    return [c.strip().replace('\\|', '|') for c in re.split(r'(?<!\\)\|', s)]


def _table(head, sep, rows):
    aligns = []
    for c in _cells(sep):
        a = 'center' if c.startswith(':') and c.endswith(':') else 'right' if c.endswith(':') else \
            'left' if c.startswith(':') else ''
        aligns.append(a)

    def tr(cells, tag):
        out = []
        for n, c in enumerate(cells):
            a = aligns[n] if n < len(aligns) else ''
            style = ' style="text-align:%s"' % a if a else ''
            out.append(f'<{tag}{style}>{inline(c)}</{tag}>')
        return '<tr>' + ''.join(out) + '</tr>'
    body = ''.join(tr(_cells(r), 'td') for r in rows)
    return f'<table><thead>{tr(_cells(head), "th")}</thead><tbody>{body}</tbody></table>'


def _indent(s):
    s = s.replace('\t', '    ')
    return len(s) - len(s.lstrip(' '))


def _list(lines):
    """lines: the list block (items and their continuation lines). Nested by indentation."""
    out, stack = [], []          # stack of [indent, tag, li_open]
    for line in lines:
        m = _ITEM.match(line.replace('\t', '    '))
        if not m:
            if out and line.strip():                      # continuation of the current item
                out.append(' ' + inline(line.strip()))
            continue
        ind = len(m.group(1))
        tag = 'ol' if m.group(2)[0].isdigit() else 'ul'
        while stack and ind < stack[-1][0]:
            st = stack.pop()
            out.append('</li>' if st[2] else '')
            out.append(f'</{st[1]}>')
        if stack and ind == stack[-1][0] and tag != stack[-1][1]:
            st = stack.pop()
            out.append('</li>' if st[2] else '')
            out.append(f'</{st[1]}>')
        if not stack or ind > stack[-1][0]:
            start = ''
            if tag == 'ol':
                n = int(m.group(2)[:-1])
                start = f' start="{n}"' if n != 1 else ''
            out.append(f'<{tag}{start}>')
            stack.append([ind, tag, False])
        elif stack[-1][2]:
            out.append('</li>')
        text = m.group(3)
        task = re.match(r'^\[([ xX])\]\s+(.*)$', text)
        if task:
            box = '☑ ' if task.group(1).lower() == 'x' else '☐ '
            out.append('<li>' + box + inline(task.group(2)))
        else:
            out.append('<li>' + inline(text))
        stack[-1][2] = True
    while stack:
        st = stack.pop()
        out.append('</li>' if st[2] else '')
        out.append(f'</{st[1]}>')
    return ''.join(out)


_SETEXT = re.compile(r'^\s{0,3}(=+|-+)\s*$')


def md_to_html(md, toc=None):
    """toc: a list to collect headings into ({level, text, anchor}); headings then get ids sec-1, sec-2, ..."""
    lines = (md or '').replace('\r\n', '\n').replace('\r', '\n').split('\n')
    out, para = [], []
    i, n = 0, len(lines)

    def heading(lvl, raw):
        if toc is None:
            return f'<h{lvl}>{inline(raw)}</h{lvl}>'
        anchor = f'sec-{len(toc) + 1}'
        toc.append({'level': lvl, 'text': strip_tags(inline(raw)), 'anchor': anchor})
        return f'<h{lvl} id="{anchor}">{inline(raw)}</h{lvl}>'

    def flush():
        if para:
            out.append('<p>' + '<br>'.join(inline(p) for p in _join_soft(para)) + '</p>')
            para.clear()

    while i < n:
        line = lines[i]
        fm = _FENCE.match(line)
        if fm:
            flush()
            mark, lang = fm.group(1), fm.group(2)
            body = []
            i += 1
            while i < n and not re.match(r'^\s*' + re.escape(mark[0]) + '{' + str(len(mark)) + r',}\s*$', lines[i]):
                body.append(lines[i])
                i += 1
            i += 1
            cls = f' class="language-{html.escape(lang)}"' if lang else ''
            out.append(f'<pre><code{cls}>' + html.escape('\n'.join(body)) + '</code></pre>')
            continue
        if not line.strip():
            flush()
            i += 1
            continue
        hm = _HEAD.match(line)
        if hm:
            flush()
            out.append(heading(len(hm.group(1)), hm.group(2)))
            i += 1
            continue
        if len(para) == 1 and _SETEXT.match(line) and not _ITEM.match(para[0]):
            text = para.pop()
            out.append(heading(1 if line.strip()[0] == '=' else 2, text.strip()))
            i += 1
            continue
        if _HR.match(line) and not para:
            flush()
            out.append('<hr>')
            i += 1
            continue
        if '|' in line and i + 1 < n and _TSEP.match(lines[i + 1]) and '-' in lines[i + 1]:
            flush()
            head, sep = line, lines[i + 1]
            i += 2
            rows = []
            while i < n and lines[i].strip() and '|' in lines[i]:
                rows.append(lines[i])
                i += 1
            out.append(_table(head, sep, rows))
            continue
        if _ITEM.match(line.replace('\t', '    ')):
            flush()
            block = []
            while i < n:
                cur = lines[i]
                if not cur.strip():
                    # a blank line ends the list unless the next line is still an item or indented
                    nxt = lines[i + 1] if i + 1 < n else ''
                    if nxt.strip() and (_ITEM.match(nxt.replace('\t', '    ')) or _indent(nxt) >= 2):
                        i += 1
                        continue
                    break
                if block and not _ITEM.match(cur.replace('\t', '    ')) and _indent(cur) < 2 and \
                        (_HEAD.match(cur) or _FENCE.match(cur) or _QUOTE.match(cur)):
                    break
                block.append(cur)
                i += 1
            out.append(_list(block))
            continue
        qm = _QUOTE.match(line)
        if qm:
            flush()
            inner = []
            while i < n and _QUOTE.match(lines[i]):
                inner.append(_QUOTE.match(lines[i]).group(1))
                i += 1
            out.append('<blockquote>' + md_to_html('\n'.join(inner)) + '</blockquote>')
            continue
        para.append(line)
        i += 1
    flush()
    return '\n'.join(out)


def _join_soft(lines):
    """Paragraph lines: a line ending in two spaces or a backslash is a hard break; others join with a space."""
    out, cur = [], ''
    for ln in lines:
        hard = ln.endswith('  ') or ln.endswith('\\')
        s = ln.rstrip().rstrip('\\').strip()
        cur = (cur + ' ' + s).strip() if cur else s
        if hard:
            out.append(cur)
            cur = ''
    if cur:
        out.append(cur)
    return out


PAGE = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
:root {{ color-scheme: light dark; --fg: #1f2328; --muted: #59636e; --bg: #ffffff; --line: #d1d9e0; --code: #f6f8fa;
         --link: #0969da; }}
@media (prefers-color-scheme: dark) {{
  :root {{ --fg: #e6edf3; --muted: #9198a1; --bg: #0d1117; --line: #3d444d; --code: #151b23; --link: #4493f8; }}
}}
* {{ box-sizing: border-box; }}
body {{ margin: 0; background: var(--bg); color: var(--fg);
       font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB",
             "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }}
main {{ max-width: 860px; margin: 0 auto; padding: 32px 24px 64px; }}
h1, h2, h3, h4, h5, h6 {{ line-height: 1.3; margin: 1.6em 0 .6em; }}
h1 {{ font-size: 1.8em; }} h2 {{ font-size: 1.4em; border-bottom: 1px solid var(--line); padding-bottom: .3em; }}
h3 {{ font-size: 1.15em; }}
.doc-title {{ margin-top: 0; }}
a {{ color: var(--link); }}
p, ul, ol, table, pre, blockquote, figure {{ margin: 0 0 1em; }}
ul, ol {{ padding-left: 1.6em; }}
code {{ font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--code);
       padding: .15em .35em; border-radius: 4px; }}
pre {{ background: var(--code); padding: 14px 16px; border-radius: 6px; overflow: auto; }}
pre code {{ background: none; padding: 0; }}
pre.txt {{ white-space: pre-wrap; font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }}
table {{ border-collapse: collapse; display: block; overflow: auto; }}
th, td {{ border: 1px solid var(--line); padding: 6px 12px; }}
th {{ background: var(--code); }}
blockquote {{ border-left: 4px solid var(--line); color: var(--muted); padding: 0 1em; margin-left: 0; }}
hr {{ border: 0; border-top: 1px solid var(--line); margin: 2em 0; }}
img {{ max-width: 100%; }}
</style>
</head>
<body>
<main>
<h1 class="doc-title">{title}</h1>
{body}
</main>
</body>
</html>
"""


def page(title, body_html):
    return PAGE.format(title=html.escape(title or ''), body=body_html)

