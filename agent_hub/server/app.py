"""App server (default 127.0.0.1:18800): the board UI and the JSON API.

  /                 the board (web/index.html); /legacy keeps the old single-file page for the switch-over
  /web/*            static files from web/ (the new UI, track C)
  /vendor/*         third-party files
  /api/state        the old hub's payload, unchanged (legacy.state_payload)
  /api/registry     the old hub's registry summary, unchanged
  /api/version      {"name":"agent-hub","version":…}; `hub ensure` uses it to tell an old hub from this one
  /api/v2/board     agent_hub.board.build(), cached for 2 s and rebuilt after any write
  /api/v2/search    search over the board (agent_hub.search)
  /api/v2/runs/<id>, /api/v2/docs/<id>   reads for the phase-2 panels
  /p/<id>/…         progress pages, kept here while the old page embeds them (also on the content port)

Writes (POST / PATCH, docs/api-v2.md "Phase 2 additions"): header X-Agent-Hub: 1, Origin (when sent) equal to this
port's own origin, a JSON object body of at most 256 KB. Replies {"ok": true, ...} or {"ok": false, "error": "<message>"}.
"""
from __future__ import annotations

import json
import os
import re
import urllib.parse

from .. import __version__, config, events, legacy
from ..i18n import tr
from . import plugins as P
from . import writes as W
from .base import Base

MAX_BODY = 256 * 1024
UPLOAD_MAX = 15 * 1024 * 1024        # POST /api/v2/uploads: a 10 MB image as base64 plus JSON
DRAIN_MAX = 8 * 1024 * 1024
WRITE_ROUTES = [
    ('POST', re.compile(r'^/api/v2/issues$'), lambda m, b: W.create_issue(b)),
    ('PATCH', re.compile(r'^/api/v2/issues/([^/]+)$'), lambda m, b: W.patch_issue(m.group(1), b)),
    ('POST', re.compile(r'^/api/v2/issues/([^/]+)/dispatch$'), lambda m, b: W.dispatch_issue(m.group(1), b)),
    ('POST', re.compile(r'^/api/v2/sessions/move$'), lambda m, b: W.move_session(b)),
    ('POST', re.compile(r'^/api/v2/projects$'), lambda m, b: W.create_project(b)),
    ('PATCH', re.compile(r'^/api/v2/projects/([^/]+)$'), lambda m, b: W.patch_project(m.group(1), b)),
    ('POST', re.compile(r'^/api/v2/inbox/accept$'), lambda m, b: W.inbox_accept(b)),
    ('POST', re.compile(r'^/api/v2/inbox/classify$'), lambda m, b: W.inbox_classify(b)),
    ('POST', re.compile(r'^/api/v2/inbox/autofile/undo$'), lambda m, b: W.autofile_undo(b)),
    ('POST', re.compile(r'^/api/v2/runs/([^/]+)/stop$'), lambda m, b: W.run_stop(m.group(1), b)),
    ('POST', re.compile(r'^/api/v2/runs/([^/]+)/message$'), lambda m, b: W.run_message(m.group(1), b)),
    ('POST', re.compile(r'^/api/v2/docs$'), lambda m, b: W.add_doc(b)),
    ('POST', re.compile(r'^/api/v2/docs/([^/]+)/link$'), lambda m, b: W.link_doc(m.group(1), b)),
    ('POST', re.compile(r'^/api/v2/events/seen$'), lambda m, b: W.events_seen(b)),
]
RUN_RX = re.compile(r'^/api/v2/runs/([^/]+)$')
DOC_RX = re.compile(r'^/api/v2/docs/([^/]+)$')

RUNNING_BUILD = config.build_id()   # read once at start-up: what this process actually runs


def vendor_dir():
    for rel in ('vendor', 'src/vendor'):
        p = os.path.join(config.REPO_DIR, rel)
        if os.path.isdir(p):
            return p
    return None


class App(Base):
    def route(self, path):
        cfg = config.get()
        web = os.path.join(config.REPO_DIR, 'web')
        built = config.web_root()
        if path in ('/classic', '/classic/'):             # the phase-1 page, kept next to the Next.js build
            if path == '/classic':
                return self.redirect('/classic/')
            return self.file(os.path.join(web, 'index.html'))
        if path.startswith('/classic/'):
            rel = path[len('/classic/'):]
            if rel.startswith('dev/'):
                return self.fail(404)
            return self.static(web, rel)
        if built is None and path in ('/', '/index.html'):
            return self.file(os.path.join(web, 'index.html'))
        if path in ('/legacy', '/legacy/'):          # the old single-file board, kept during the switch-over
            return self.file(os.path.join(config.REPO_DIR, 'src', 'index.html'))
        if path == '/api/version':
            return self.send_json({'name': 'agent-hub', 'version': __version__, 'pid': os.getpid(),
                                   'app_port': cfg.app_port, 'content_port': cfg.content_port,
                                   'data_dir': cfg.data_dir, 'home': config.REPO_DIR, 'build': RUNNING_BUILD,
                                   'busy': events.work_in_flight()})
        if path == '/api/state':
            events.touch()
            return self.send_json(legacy.state_payload())
        if path == '/api/registry':
            return self.send_json([legacy.summary(i) for i in legacy.load()])
        if path == '/api/v2/board':
            events.touch()
            return self.send_json(W.get_board(), etag=True, etag_of=W.board_basis)
        lm = re.match(r'^/api/v2/spaces/([A-Z][A-Z0-9]{0,11})/logo$', path)
        if lm:
            from .. import board as B
            from .. import spaces as SP
            f = SP.logo_for(SP.Mapper(B.load_config(), W.get_store()), lm.group(1))
            if not f or os.path.splitext(f)[1].lower() not in ('.svg', '.png'):
                return self.fail(404)
            # an svg is an image here, never a page: no scripts run (CSP) even if opened directly
            return self.file(f, headers={'Cache-Control': 'max-age=3600',
                                         'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"})
        if path == '/api/v2/search':
            q = (self.query().get('q') or [''])[0]
            return self.reply(lambda: W.search(q), wrap=False)
        m = RUN_RX.match(path)
        if m:
            try:
                tail = max(1, min(2000, int((self.query().get('tail') or ['200'])[0])))
            except ValueError:
                tail = 200
            return self.reply(lambda: W.run_get(urllib.parse.unquote(m.group(1)), tail=tail), wrap=False)
        m = DOC_RX.match(path)
        if m:
            return self.reply(lambda: W.get_doc(urllib.parse.unquote(m.group(1))), wrap=False)
        upath = urllib.parse.unquote(path)
        for rx, fn in P.stream_routes():
            m = rx.match(upath)
            if m:
                return fn(self, m, self.query())
        for rx, fn in P.read_routes():
            m = rx.match(upath)
            if m:
                q = self.query()
                return self.reply(lambda: fn(m, q), wrap=False)
        if path.startswith('/vendor/'):
            return self.static(vendor_dir(), path[len('/vendor/'):])
        if path.startswith('/web/dev/') or path.startswith('/dev/'):
            return self.fail(404)                         # dev-only mock API and helpers are never served
        if path.startswith('/web/') or path == '/web':
            return self.static(os.path.join(config.REPO_DIR, 'web'), path[len('/web/'):])
        if path.startswith('/p/'):
            return self.progress(path)
        if built is not None:
            return self.web_page(built, path)
        if path.startswith(('/css/', '/js/', '/fixtures/')) or path == '/favicon.svg':
            return self.static(web, path.lstrip('/'))   # index.html at / loads its assets relatively
        return self.fail(404)

    def web_page(self, root, path):
        """The static Next.js export: exact file, then <path>.html, then <path>/index.html; HTML gets data-skin."""
        from .security import safe_join
        rel = urllib.parse.unquote(path).lstrip('/') or 'index.html'
        cands = [rel]
        if not os.path.splitext(rel)[1]:
            cands += [rel.rstrip('/') + '.html', rel.rstrip('/') + '/index.html']
        for c in cands:
            f = safe_join(root, c)
            if f is None:
                return self.fail(403)
            if os.path.isfile(f):
                if f.endswith('.html'):
                    return self.html_with_skin(f)
                if c.startswith('_next/static/'):   # content-hashed names: a new build gets new names
                    return self.file(f, headers={'Cache-Control': 'public, max-age=31536000, immutable'})
                return self.file(f)
        nf = os.path.join(root, '404.html')
        if os.path.isfile(nf):
            return self.html_with_skin(nf, code=404)
        return self.fail(404)

    def html_with_skin(self, f, code=200):
        try:
            with open(f, 'rb') as fh:
                b = fh.read()
        except OSError:
            return self.fail(404)
        sk = config.skin().encode()
        head, rest = b[:4000], b[4000:]
        if re.search(rb'<html[^>]*\sdata-skin="[^"]*"', head):
            head = re.sub(rb'(<html[^>]*\sdata-skin=")[^"]*(")', rb'\g<1>' + sk + rb'\g<2>', head, count=1)
        else:
            head = head.replace(b'<html', b'<html data-skin="' + sk + b'"', 1)
        from .base import stamp_lang
        head = stamp_lang(head)
        if b'name="agent-hub-token"' not in head:
            try:
                from .. import approvals
                tok = approvals.decision_token().encode()
                head = re.sub(rb'(<head[^>]*>)', rb'\g<1><meta name="agent-hub-token" content="' + tok + rb'">',
                              head, count=1)
            except Exception:
                pass
        b = head + rest
        self.send_response(code)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self._body(b)

    def redirect(self, to):
        self.send_response(302)
        self.send_header('Location', to)
        self.send_header('Content-Length', '0')
        self.end_headers()

    # -- helpers
    def query(self):
        return urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)

    def reply(self, fn, wrap=True, write=False):
        try:
            res = fn()
        except W.WriteError as e:
            return self.send_json({'ok': False, 'error': e.msg}, e.status)
        except Exception as e:                       # a bug must not hang the request
            return self.send_json({'ok': False, 'error': tr('Server error: {v0}', v0=type(e).__name__)}, 500)
        finally:
            if write:
                W.invalidate()
        return self.send_json({'ok': True, **res} if wrap else res)

    def error(self, status, msg):
        return self.send_json({'ok': False, 'error': msg}, status)

    # -- writes
    def origin_ok(self):
        o = self.headers.get('Origin')
        allowed = {f'http://127.0.0.1:{self.port}', f'http://localhost:{self.port}'}
        # `pnpm dev` only: the next dev server's origin, set by scripts/dev.mjs; loopback origins only
        for extra in (os.environ.get('AGENT_HUB_DEV_ORIGINS') or '').split(','):
            extra = extra.strip().lower()
            if re.fullmatch(r'http://(127\.0\.0\.1|localhost):\d{2,5}', extra):
                allowed.add(extra)
        return o is None or o.strip().lower() in allowed

    def _write(self, method):
        from . import reqctx
        from .security import host_ok
        reqctx.set_headers(self.headers)
        self._head = False
        if not host_ok(self.headers, self.port):
            return self.fail(403, tr('Forbidden: the Host is not on the allow list'))
        path = urllib.parse.urlparse(self.path).path
        if not path.startswith('/api/v2/'):
            return self.fail(405)
        if self.headers.get('X-Agent-Hub') != '1':
            return self.error(403, tr('Write refused: the X-Agent-Hub: 1 header is missing'))
        if not self.origin_ok():
            return self.error(403, tr('Write refused: the Origin is not this board'))
        hit = None
        for meth, rx, fn in list(WRITE_ROUTES) + P.write_routes():
            m = rx.match(path)
            if m:
                if meth == method:
                    hit = (m, fn)
                    break
                hit = hit or 'method'
        if hit is None:
            return self.error(404, tr('No such endpoint'))
        if hit == 'method':
            return self.error(405, tr('This endpoint does not support ') + method)
        if 'chunked' in (self.headers.get('Transfer-Encoding') or '').lower():
            self.close_connection = True
            return self.error(400, tr('The request needs a Content-Length'))
        try:
            n = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            n = -1
        limit = UPLOAD_MAX if path == '/api/v2/uploads' else MAX_BODY
        if n < 0 or n > limit:
            self.close_connection = True
            if 0 < n <= DRAIN_MAX:              # read it away so the client gets the answer instead of a reset
                left = n
                while left > 0:
                    chunk = self.rfile.read(min(65536, left))
                    if not chunk:
                        break
                    left -= len(chunk)
            return self.error(400, (tr('Request too large (at most 15 MB)') if limit == UPLOAD_MAX else tr('Request too large (at most 256 KB)'))
                              if n > limit else tr('Bad Content-Length'))
        raw = self.rfile.read(n) if n else b''
        try:
            body = json.loads(raw.decode('utf-8')) if raw.strip() else {}
        except (UnicodeDecodeError, ValueError):
            return self.error(400, tr('The request body is not valid JSON'))
        if not isinstance(body, dict):
            return self.error(400, tr('The request body must be a JSON object'))
        m, fn = hit
        if method == 'DELETE':                       # DELETE …?confirm=1&force=1: query values fill missing body keys
            for k, v in self.query().items():
                body.setdefault(k, v[-1])
        unq = re.compile(m.re.pattern).match(urllib.parse.unquote(path)) or m
        return self.reply(lambda: fn(unq, body), write=True)

    def do_POST(self):
        self._write('POST')

    def do_PATCH(self):
        self._write('PATCH')

    def do_DELETE(self):
        self._write('DELETE')

    def do_PUT(self):
        self._write('PUT')


def handler(port):
    return type('AppHandler', (App,), {'port': port})
