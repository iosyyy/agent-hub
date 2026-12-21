#!/usr/bin/env node
// Design-vs-build screenshot pairs for both skins.
//
//   node scripts/shots.mjs --out <dir> [--prefix n] [--manifest]
//
// Serves the repo root (the drafts in design/) and the built export (packages/web/out, run `pnpm build` first)
// behind the dev fixture server, then captures, per skin, the board (with the HUB-12 panel open, as the drafts
// show it) at 1440 / 1024 / 390 and the panel alone at 1440, dark theme. Files: <prefix>-<skin>-<screen>-<width>-
// design.png / -actual.png. With --manifest, appends {title, design, actual, diff: ""} rows to <dir>/manifest.json
// (the diff text is written by the person who compares the pairs).
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'packages', 'web', 'package.json'));
const { chromium } = require('@playwright/test');

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const OUT = opt('--out', join(ROOT, 'packages', 'web', 'test-results', 'shots'));
const PREFIX = opt('--prefix', 'n');
const WRITE_MANIFEST = args.includes('--manifest');
const OUT_DIR = join(ROOT, 'packages', 'web', 'out');
if (!existsSync(join(OUT_DIR, 'index.html'))) {
  console.error('packages/web/out is missing: run `pnpm build` first');
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const freePort = () =>
  new Promise((res) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });

// Static server for the repo root (design drafts load ../web/vendor and ../packages/ui by relative path).
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
function serveRoot(port) {
  const srv = createServer((req, res) => {
    const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(
      /^(\.\.[/\\])+/,
      '',
    );
    const f = join(ROOT, p);
    if (!f.startsWith(ROOT) || !existsSync(f)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = readFileSync(f);
      res
        .writeHead(200, { 'Content-Type': TYPES[extname(f)] ?? 'application/octet-stream' })
        .end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r(srv)));
}

async function waitFor(url) {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timeout waiting for ${url}`);
}

const designPort = await freePort();
const appPort = await freePort();
const designSrv = await serveRoot(designPort);
const mock = spawn(
  'python3',
  [
    join(ROOT, 'scripts/dev/mock_api.py'),
    '--port',
    String(appPort),
    '--content-port',
    String(await freePort()),
    '--static',
    OUT_DIR,
  ],
  { stdio: 'ignore' },
);
const stop = () => {
  mock.kill();
  designSrv.close();
};
process.on('exit', stop);

try {
  await waitFor(`http://127.0.0.1:${appPort}/api/v2/board`);
  const browser = await chromium.launch();
  const rows = [];
  const SKINS = [
    { skin: 'board-v2', draft: 'design/board-v2.html', label: 'board-v2' },
    { skin: 'material3', draft: 'design/board-m3.html', label: 'Material 3' },
  ];
  for (const { skin, draft, label } of SKINS) {
    for (const width of [1440, 1024, 390]) {
      const height = width === 390 ? 844 : 900;
      for (const which of ['design', 'actual']) {
        const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark' });
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        if (which === 'design') {
          await page.goto(
            `http://127.0.0.1:${designPort}/${draft}${skin === 'material3' ? '?theme=dark' : ''}`,
            { waitUntil: 'networkidle' },
          );
          // board-v2 opens on its meeting-minutes screen: switch to "1 Board" (board + HUB-12 panel)
          await page.locator('.ds [data-v="board"]').click();
          // the draft's screen switcher is not part of the product
          // (the drafts' body grid has an extra auto row for it; the product's grid has two rows)
          await page.addStyleTag({
            content: `.ds{display:none!important} body{grid-template-rows:${skin === 'material3' ? 'var(--m3-top)' : '52px'} 1fr!important}`,
          });
        } else {
          await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
          await page.goto(`http://127.0.0.1:${appPort}/?skin=${skin}&issue=i_hub12`, {
            waitUntil: 'networkidle',
          });
          await page.locator('.card').first().waitFor();
        }
        if (skin === 'material3')
          await page.waitForFunction(() => !!customElements.get('md-filled-button'));
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(400);
        const base = `${PREFIX}-${skin}-board-${width}-${which}.png`;
        await page.screenshot({ path: join(OUT, base) });
        if (width === 1440) {
          await page
            .locator('.panel')
            .screenshot({ path: join(OUT, `${PREFIX}-${skin}-panel-${width}-${which}.png`) });
        }
        if (errors.length) console.warn(`${which} ${skin} ${width}: page errors`, errors);
        await ctx.close();
      }
      rows.push({
        title: `Track N · ${label} · board · ${width}`,
        design: `${PREFIX}-${skin}-board-${width}-design.png`,
        actual: `${PREFIX}-${skin}-board-${width}-actual.png`,
        diff: '',
      });
      if (width === 1440)
        rows.push({
          title: `Track N · ${label} · task panel · ${width}`,
          design: `${PREFIX}-${skin}-panel-${width}-design.png`,
          actual: `${PREFIX}-${skin}-panel-${width}-actual.png`,
          diff: '',
        });
    }
  }
  await browser.close();
  if (WRITE_MANIFEST) {
    const mf = join(OUT, 'manifest.json');
    const cur = existsSync(mf) ? JSON.parse(readFileSync(mf, 'utf8')) : [];
    const keep = cur.filter((r) => !rows.some((x) => x.actual === r.actual));
    writeFileSync(mf, JSON.stringify([...keep, ...rows], null, 1) + '\n');
  }
  console.log(JSON.stringify(rows.map((r) => r.actual)));
} finally {
  stop();
}
