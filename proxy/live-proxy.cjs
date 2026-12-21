#!/usr/bin/env node
// Stable, framable URL for every registered live page.
//
// The building agent (Codex, a Claude session, a subagent) runs its build on whatever port it likes and
// records that port in <progress dir>/live.json ("upstream"). This proxy gives each registered page a
// FIXED port (registry.json -> live_port, 18810-18889) that forwards to the current upstream, so the
// progress page's iframe URL never changes when the agent restarts or moves its server.
//
// What it does to every response: removes X-Frame-Options, rewrites CSP frame-ancestors to allow
// http://127.0.0.1:* and http://localhost:* (the hub and the progress pages), rewrites the upstream's own
// origin inside text bodies, Location and Set-Cookie to the stable origin. Requests get Host / Origin /
// Referer rewritten back to the upstream, so gateways that check Host or Origin keep working.
// WebSockets are forwarded. If the upstream is down it tries live.json "fallbacks" in order; if all are
// down it answers with a Chinese error page saying which port is dead and when live.json was written.
//
//   GET /__livehub/status  -> JSON {state, upstream, used, live, checked_at}  (CORS *, used by the pages)
//
// Started by `hub ensure` (pidfile <data dir>/live-proxy.pid); re-reads the registry every 2 s.
// Copy of src/live-proxy.cjs (kept unchanged for the old hub) that also honours AGENT_HUB_DATA.
'use strict';
const http = require('node:http'), net = require('node:net'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
// Data dir: AGENT_HUB_DATA (set by the agent hub when it starts this proxy), else the old hub's home.
const HOME = process.env.AGENT_HUB_DATA || path.join(os.homedir(), '.claude/live-hub'), REG = path.join(HOME, 'registry.json');
const servers = new Map(); // live_port -> {server, id, dir}

const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } };
const live = dir => { const j = readJSON(path.join(dir, 'live.json')); if (j) { try { j._mtime = fs.statSync(path.join(dir, 'live.json')).mtimeMs } catch {} } return j };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The hub's own ports and this proxy's ports are never an upstream: framing the hub through a live port would hand
// its API and approval token to whatever page that port shows (vibe-kanban fixed the same, GHSA-r5v8-r4wp-gwfc).
const HUB_PORTS = new Set((process.env.AGENT_HUB_RESERVED_PORTS || '').split(',').map(Number).filter(Boolean));
const ownPort = u => { const p = +u.port || (u.protocol === 'https:' ? 443 : 80); return HUB_PORTS.has(p) || servers.has(p) };

function candidates(j) {
  if (!j || j.state === 'stopped') return [];
  return [j.upstream, ...(Array.isArray(j.fallbacks) ? j.fallbacks.map(f => typeof f === 'string' ? f : f.upstream) : [])]
    .filter(u => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(String(u || '').replace(/\/$/, '') + '/'))
    .map(u => new URL(u))
    .filter(u => !ownPort(u));
}

function probe(u, ms = 1500) {
  return new Promise(res => {
    const s = net.connect({ host: u.hostname, port: +u.port || 80 });
    const t = setTimeout(() => { s.destroy(); res(false) }, ms);
    s.on('connect', () => { clearTimeout(t); s.end(); res(true) });
    s.on('error', () => { clearTimeout(t); res(false) });
  });
}

async function pick(dir) {
  const j = live(dir), list = candidates(j);
  for (let i = 0; i < list.length; i++) if (await probe(list[i])) return { j, u: list[i], idx: i };
  return { j, u: null, idx: -1 };
}

function downPage(res, id, j, port) {
  const when = j?._mtime ? new Date(j._mtime).toLocaleString('en-US', { hour12: false }) : '—';
  const tried = j ? candidates(j).map(u => u.origin).join(', ') || '(no upstream in live.json)' : '(no live.json)';
  const why = !j ? 'This progress directory has no live.json yet: once the builder starts its page it runs hub.py live to register the address.'
    : j.state === 'stopped' ? 'The builder marked the live page as stopped.' : 'None of the registered build addresses answer (the process exited, or the port changed without updating live.json).';
  const body = `<!doctype html><meta charset="utf-8"><title>Live page not running</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0c;color:#f4f4f5;font:14px/1.6 -apple-system,"PingFang SC",sans-serif}div{max-width:560px;padding:28px;border:1px solid #3a2a2a;border-radius:14px;background:#161112}h1{margin:0 0 8px;font-size:18px;color:#ff7b7b}p{margin:6px 0;color:#c9c9cf}code{color:#f5b84b}</style><div><h1>Live page not running</h1><p>${esc(why)}</p><p>Tried: <code>${esc(tried)}</code></p><p>live.json updated: ${esc(when)}${j?.commit ? `, build commit <code>${esc(j.commit)}</code>` : ''}</p><p>This page always lives at <code>http://127.0.0.1:${port}</code> (${esc(id)}); reload it once the build is back.</p></div>`;
  res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body);
}

const TEXT = /^(text\/|application\/(javascript|json|xml|x-javascript|manifest\+json)|image\/svg)/;

function handler(id, dir, port) {
  const me = `http://127.0.0.1:${port}`;
  return async (req, res) => {
    if (req.url.startsWith('/__livehub/status')) {
      const { j, u, idx } = await pick(dir);
      const out = { id, port, url: me, state: !j ? 'none' : j.state === 'stopped' ? 'stopped' : !u ? 'down' : idx === 0 ? 'up' : 'fallback', used: u ? u.origin : null, live: j, checked_at: new Date().toISOString() };
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(out));
    }
    const { j, u } = await pick(dir);
    if (!u) return downPage(res, id, j, port);
    const up = u.origin, upHost = u.host;
    const h = { ...req.headers, host: upHost, 'accept-encoding': 'identity' };
    for (const k of ['origin', 'referer']) if (h[k]) h[k] = String(h[k]).split(me).join(up);
    const pr = http.request({ host: u.hostname, port: +u.port || 80, method: req.method, path: req.url, headers: h }, r => {
      const hdr = { ...r.headers };
      delete hdr['x-frame-options'];
      for (const k of ['content-security-policy', 'content-security-policy-report-only']) if (hdr[k]) {
        hdr[k] = String(hdr[k]).replace(/frame-ancestors[^;]*/i, "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*");
      }
      if (hdr.location) hdr.location = String(hdr.location).split(up).join(me);
      if (hdr['set-cookie']) hdr['set-cookie'] = [].concat(hdr['set-cookie']).map(c => c.replace(/;\s*domain=[^;]*/i, ''));
      hdr['cache-control'] = hdr['cache-control'] || 'no-store';
      if (TEXT.test(String(hdr['content-type'] || '')) && !hdr['content-encoding'] && !/event-stream/.test(hdr['content-type'])) {
        const buf = []; r.on('data', b => buf.push(b)); r.on('end', () => {
          const wsUp = up.replace(/^http/, 'ws'), wsMe = me.replace(/^http/, 'ws');
          const s = Buffer.concat(buf).toString('utf8').split(up).join(me).split(wsUp).join(wsMe);
          delete hdr['content-length']; delete hdr.etag; delete hdr['transfer-encoding'];
          res.writeHead(r.statusCode, hdr); res.end(s);
        });
        return;
      }
      res.writeHead(r.statusCode, hdr); r.pipe(res);
    });
    pr.on('error', () => downPage(res, id, live(dir), port));
    req.pipe(pr);
  };
}

function upgrade(dir, port) {
  const me = `127.0.0.1:${port}`;
  return async (req, sock, head) => {
    const { u } = await pick(dir);
    if (!u) return sock.destroy();
    const up = net.connect({ host: u.hostname, port: +u.port || 80 }, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        let [k, v] = [req.rawHeaders[i], req.rawHeaders[i + 1]];
        if (/^host$/i.test(k)) v = u.host;
        if (/^origin$/i.test(k)) v = String(v).split(me).join(u.host);
        lines.push(`${k}: ${v}`);
      }
      up.write(lines.join('\r\n') + '\r\n\r\n'); if (head?.length) up.write(head);
      up.pipe(sock); sock.pipe(up);
    });
    up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
  };
}

function sync() {
  const reg = readJSON(REG) || [], want = new Map();
  for (const it of reg) if (it.live_port) want.set(+it.live_port, it);
  for (const [p, s] of servers) if (!want.has(p) || want.get(p).dir !== s.dir || want.get(p).id !== s.id) { s.server.close(); s.server.closeAllConnections?.(); servers.delete(p) }
  for (const [p, it] of want) if (!servers.has(p)) {
    const server = http.createServer(handler(it.id, it.dir, p));
    server.on('upgrade', upgrade(it.dir, p));
    server.on('error', e => { console.error(`port ${p} (${it.id}): ${e.code}`); servers.delete(p) });
    server.listen(p, '127.0.0.1');
    servers.set(p, { server, id: it.id, dir: it.dir });
  }
}

fs.mkdirSync(HOME, { recursive: true });
fs.writeFileSync(path.join(HOME, 'live-proxy.pid'), String(process.pid));
sync(); setInterval(sync, 2000);
