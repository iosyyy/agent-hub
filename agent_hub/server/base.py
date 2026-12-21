"""Common request handling: Host check, JSON, static files, progress pages."""
from __future__ import annotations

import json
import mimetypes
import os
import re
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler

from .. import events, legacy, live
from .security import host_ok, safe_join
from ..i18n import tr



def stamp_lang(b: bytes) -> bytes:
    """<html data-lang="en|zh" lang="…"> from config ui.lang, in the first 4 KB of an HTML page."""
    from .. import i18n
    lg = i18n.lang().encode()
    head, rest = b[:4000], b[4000:]
    if re.search(rb'<html[^>]*\sdata-lang="[^"]*"', head):
        head = re.sub(rb'(<html[^>]*\sdata-lang=")[^"]*(")', rb'\g<1>' + lg + rb'\g<2>', head, count=1)
    else:
        head = head.replace(b'<html', b'<html data-lang="' + lg + b'"', 1)
    html_lang = b'zh-CN' if lg == b'zh' else b'en'
    head = re.sub(rb'(<html[^>]*\slang=")[^"]*(")', rb'\g<1>' + html_lang + rb'\g<2>', head, count=1)
    return head + rest

class Base(BaseHTTPRequestHandler):
    server_version = 'agent-hub'
    port = 0             # set by the subclass factory
    _head = False

    def log_message(self, *a):
        pass

    def finish(self):
        try:
            super().finish()
        finally:
            try:
                from ..store import close_thread
                close_thread()            # every module's Store, not only the write store
            except Exception:
                pass

    def send_header(self, keyword, value):
        if keyword.lower() == 'cache-control':
            self._cache_set = True
        super().send_header(keyword, value)

    def end_headers(self):
        # no-store unless the response chose its own caching (hashed Next.js assets are immutable)
        if not getattr(self, '_cache_set', False):
            super().send_header('Cache-Control', 'no-store')
        self._cache_set = False
        super().end_headers()

    # -- responses
    def _body(self, b):
        if self._head:
            return
        try:
            self.wfile.write(b)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_json(self, obj, code=200, etag=False, etag_ignore=()):
        body = json.dumps(obj, ensure_ascii=False).encode()
        if etag and code == 200:
            import hashlib
            # fields that change on every build without the content changing (the board's `now`) stay out of the tag
            basis = (json.dumps({k: v for k, v in obj.items() if k not in etag_ignore}, ensure_ascii=False).encode()
                     if etag_ignore and isinstance(obj, dict) else body)
            tag = '"' + hashlib.sha1(basis).hexdigest()[:20] + '"'
            if (self.headers.get('If-None-Match') or '').strip() == tag:
                self.send_response(304)
                self.send_header('ETag', tag)
                self.end_headers()
                return
        gz = len(body) > 16384 and 'gzip' in (self.headers.get('Accept-Encoding') or '')
        if gz:                     # the board (~230 KB) and the docs list (~600 KB) shrink about 10x
            import gzip
            body = gzip.compress(body, compresslevel=5)
        self.send_response(code)
        if etag and code == 200:
            self.send_header('ETag', tag)
        if gz:
            self.send_header('Content-Encoding', 'gzip')
            self.send_header('Vary', 'Accept-Encoding')
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self._body(body)

    def fail(self, code, msg=None):
        body = (msg or {403: tr('Forbidden'), 404: tr('Not found'), 405: tr('Method not supported')}.get(code, tr('Error'))).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self._body(body)

    def redirect(self, loc):
        self.send_response(302)
        self.send_header('Location', loc)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def file(self, f, headers=None):
        if not f or not os.path.isfile(f):
            return self.fail(404)
        ct = mimetypes.guess_type(f)[0] or 'application/octet-stream'
        if ct.startswith('text/') or ct in ('application/json', 'application/javascript'):
            ct += '; charset=utf-8'
        if f.endswith('.jsonl'):
            ct = 'text/plain; charset=utf-8'
        try:
            with open(f, 'rb') as fh:
                b = fh.read()
        except OSError:
            return self.fail(404)
        try:
            self.send_response(200)
            self.send_header('Content-Type', ct)
            self.send_header('Content-Length', str(len(b)))
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
        except (BrokenPipeError, ConnectionResetError):
            return
        self._body(b)

    def static(self, root, rel):
        """A file under root; 403 when rel escapes it."""
        if not root or not os.path.isdir(root):
            return self.fail(404)
        f = safe_join(root, urllib.parse.unquote(rel) or 'index.html')
        if f is None:
            return self.fail(403)
        if os.path.isdir(f):
            f = os.path.join(f, 'index.html')
        return self.file(f)

    # -- progress pages: /p/<id>/<file> from the registered dir; /p/<id>/__live is the page's live state
    def progress(self, path):
        events.touch()
        parts = path[3:].split('/', 1)
        it = next((i for i in legacy.load() if i.get('id') == parts[0]), None)
        if not it:
            return self.fail(404)
        if len(parts) == 1:
            return self.redirect(path + '/')
        rel = urllib.parse.unquote(parts[1]) or 'index.html'
        if rel == '__live':
            return self.send_json(live.live_status(it))
        if not it.get('dir') or not os.path.isdir(it['dir']):
            return self.fail(404)
        f = safe_join(it['dir'], rel)
        if f is None:
            return self.fail(403)
        if os.path.isdir(f):
            f = os.path.join(f, 'index.html')
        if f.endswith('.html') and os.path.isfile(f):
            return self.html_lang_page(f)          # the progress page shows its own texts in config ui.lang
        return self.file(f)

    def html_lang_page(self, f):
        try:
            with open(f, 'rb') as fh:
                b = stamp_lang(fh.read())
        except OSError:
            return self.fail(404)
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self._body(b)

    # -- docs: /d/<id>/<file> from <data>/docs/<id>/ (content port), sandboxed
    def doc_page(self, path):
        from .. import docs as D
        from .writes import get_store
        parts = path[3:].split('/', 1)
        if parts[0].startswith('f_'):
            return self.found_doc_page(path, parts)
        root = D.doc_dir(parts[0])
        doc = get_store().doc(parts[0]) if root else None
        if not doc or not os.path.isdir(root):
            return self.fail(404, tr('No such doc'))
        if len(parts) == 1:
            return self.redirect(path + '/')
        rel = urllib.parse.unquote(parts[1]) or doc.get('path') or 'index.html'
        f = D.resolve(doc, rel, get_store().doc_file_links(doc['id']))
        if f is None:
            return self.fail(403)
        return self.file(f, headers={'Content-Security-Policy': D.CSP, 'X-Content-Type-Options': 'nosniff',
                                     'Referrer-Policy': 'no-referrer'})

    def found_doc_page(self, path, parts):
        """A discovered doc, served from the file in place (agent_hub.doc_api.content): only files under the
        configured docs roots (real paths, no dot files), with the same sandbox CSP as copied docs."""
        from .. import doc_api
        from .. import docs as D
        from .writes import cfg, get_store
        if len(parts) == 1:
            return self.redirect(path + '/')
        c = cfg()
        res = doc_api.content(parts[0], urllib.parse.unquote(parts[1]), c, get_store(c))
        headers = {'Content-Security-Policy': D.CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'}
        if res[0] == 'error':
            return self.fail(res[1], res[2])
        if res[0] == 'file':
            return self.file(res[1], headers=headers)
        b = res[1].encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        self._body(b)

    # -- dispatch
    def route(self, path):          # overridden
        return self.fail(404)

    def _handle(self):
        from . import reqctx
        reqctx.set_headers(self.headers)
        if not host_ok(self.headers, self.port):
            return self.fail(403, tr('Forbidden: the Host is not on the allow list'))
        path = urllib.parse.urlparse(self.path).path
        try:
            return self.route(path)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:                  # never drop the connection silently: log and answer 500
            log_exception(f'GET {path}')
            try:
                self.fail(500, tr('Internal server error; details in hub.log'))
            except Exception:
                pass

    def do_GET(self):
        self._head = False
        self._handle()

    def do_HEAD(self):
        self._head = True
        self._handle()

    def _not_allowed(self):
        if not host_ok(self.headers, self.port):
            return self.fail(403, tr('Forbidden: the Host is not on the allow list'))
        self.fail(405)

    do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = _not_allowed


def log_exception(what):
    """Writes the current traceback to <data_dir>/hub.log (and stderr), capped at 1 MB."""
    import sys
    import traceback
    text = f'--- {time.strftime("%Y-%m-%d %H:%M:%S")} {what}\n{traceback.format_exc()}'
    try:
        sys.stderr.write(text)
    except Exception:
        pass
    try:
        from .. import config
        p = os.path.join(config.get().data_dir, 'hub.log')
        if os.path.exists(p) and os.path.getsize(p) > 1_000_000:
            os.replace(p, p + '.1')
        with open(p, 'a', encoding='utf-8') as fh:
            fh.write(text)
    except Exception:
        pass
