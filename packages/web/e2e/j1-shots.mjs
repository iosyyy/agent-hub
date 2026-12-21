#!/usr/bin/env node
// Track J1: draft-vs-build screenshot pairs for the board-action screens (design/v2-board-actions.html and
// design/m3-board-actions.html), both skins, 1440 / 1024 / 390 dark plus 1440 light for four screens.
//
//   node packages/web/e2e/j1-shots.mjs --out <dir> [--manifest] [--only board,panel] [--widths 1440]
//
// Needs `pnpm build` first (serves packages/web/out behind scripts/dev/mock_api.py, like the e2e). Files:
// j1-<skin>-<screen>-<width>[-light]-design.png / -actual.png. --manifest appends {title, design, actual, diff: ""}
// rows to <dir>/manifest.json (the diff text is written by whoever compares the pairs).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const require = createRequire(join(ROOT, 'packages', 'web', 'package.json'));
const { chromium } = require('@playwright/test');

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const OUT = opt('--out', join(ROOT, 'packages', 'web', 'test-results', 'j1-shots'));
const ONLY = opt('--only', '')
  .split(',')
  .filter(Boolean);
const WIDTHS = opt('--widths', '1440,1024,390').split(',').map(Number);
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
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json' };
function serveRoot(port) {
  const srv = createServer((req, res) => {
    const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    const f = join(ROOT, p);
    if (!f.startsWith(ROOT) || !existsSync(f)) return void res.writeHead(404).end();
    try {
      res.writeHead(200, { 'Content-Type': TYPES[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f));
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r(srv)));
}
async function waitFor(url) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timeout waiting for ${url}`);
}

// 1×1 png for the attached-image thumbnail
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPlfDwAE/wH+Tbq9uQAAAABJRU5ErkJggg==', 'base64');

const scrollToComposer = (p) =>
  p.evaluate(() => {
    const panel = document.querySelector('.panel');
    const ws = [...document.querySelectorAll('.panel .ws')].find((x) => x.textContent.includes('hub/hub-12-actions'));
    if (panel && ws) panel.scrollTop = ws.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop - 12;
  });

const SCREENS = {
  board: { title: 'Board: priority / tags / approvals', path: '/' },
  drag: {
    title: 'Drag to another column',
    path: '/',
    act: async (p) => {
      // a real mouse drag, held mid-way: the copy follows the pointer, the card dims, the target cell lights up
      const card = p.locator('.card[data-issue="i_hub14"]');
      const lane = p.locator('.lane', { has: card });
      const target = (await lane.count()) ? lane.locator('.cell[aria-label="In review"]') : p.locator('.col[aria-label="In review"]');
      const from = await card.locator('.t').boundingBox();
      const to = await target.boundingBox();
      await p.mouse.move(from.x + 10, from.y + from.height / 2);
      await p.mouse.down();
      await p.mouse.move(to.x + to.width / 2, to.y + 30, { steps: 12 });
    },
  },
  tags: {
    title: 'Tag picker',
    path: '/?issue=i_hub12',
    act: async (p) => {
      await p.locator('.panel .row').filter({ hasText: 'Tags' }).getByText('+ Tag').click();
      await p.locator('.pal.pop').waitFor();
    },
  },
  panel: {
    title: 'Panel: subtasks / relations / runs',
    path: '/?issue=i_hub12',
    act: async (p) => {
      const ws = p.locator('.panel .ws', { hasText: 'hub/hub-12-actions' });
      await ws.getByText(/Run log/).click();
      await ws.locator('.runlog .ll').first().waitFor();
      await ws.getByText('Send a message', { exact: true }).click();
      const box = p.locator('.composer');
      await box.getByRole('textbox').fill('Redo the login page button, see the attached image');
      await box.locator('input[type=file]').setInputFiles({ name: 'login.png', mimeType: 'image/png', buffer: PNG });
      await box.locator('.thumb:not(.up)').waitFor();
      await p.locator('.panel').evaluate((e) => (e.scrollTop = 0));
    },
  },
  panel2: {
    title: 'Panel, lower half: runs / run log / message',
    path: '/?issue=i_hub12',
    act: async (p, skin) => {
      await SCREENS.panel.act(p, skin);
      await scrollToComposer(p);
    },
    designAct: (p) => scrollToComposer(p),
  },
  approve: { title: 'Approvals', path: '/?issue=i_local_0f0f0f0f' },
  runreq: { title: 'Dispatch request', path: '/?issue=i_codex_ckb' },
  list: { title: 'List', path: '/list?prio=high&sort=priority' },
  pal: {
    title: '⌘K + actions',
    path: '/',
    act: async (p) => {
      await p.keyboard.press('ControlOrMeta+k');
      await p.locator('.pal[cmdk-root] input').fill('merge');
      await p.locator('.pal .it', { hasText: 'Why h5 PR #3123' }).waitFor();
    },
  },
  keys: {
    title: 'Shortcuts ?',
    path: '/',
    act: async (p) => {
      await p.keyboard.press('Shift+?');
      await p.locator('.krow').first().waitFor();
    },
  },
  new: {
    title: 'New task',
    path: '/',
    act: async (p, skin) => {
      await p.keyboard.press('c');
      await p.getByRole('textbox', { name: 'Title', exact: true }).fill('Catalog card title shrinks to one line at 390px');
      await p.getByRole('textbox', { name: 'Task description (handed to the agent as written)', exact: true }).fill('The design wants two lines with an ellipsis. When fixed, put 390 / 1024 screenshots side by side on the progress page.');
      if (skin === 'material3') await p.locator('.who label', { hasText: 'Dispatch to a free profile' }).click();
      else await p.locator('.opt', { hasText: 'Dispatch to a free profile' }).click();
      await p.getByRole('textbox', { name: 'Budget cap (dollars; empty = no cap)', exact: true }).fill('3');
      await p.evaluate(() => {
        const v2 = document.querySelector('.dlg');
        if (v2) v2.scrollTop = 0;
        const sc = document.querySelector('md-dialog')?.shadowRoot?.querySelector('.scroller');
        if (sc) sc.scrollTop = 0;
      });
    },
  },
};
const LIGHT = ['board', 'panel', 'list', 'pal'];
const SKINS = [
  { skin: 'board-v2', draft: 'design/v2-board-actions.html', label: 'board-v2' },
  { skin: 'material3', draft: 'design/m3-board-actions.html', label: 'Material 3' },
];

const designPort = await freePort();
const appPort = await freePort();
const designSrv = await serveRoot(designPort);
const mock = spawn('python3', [join(ROOT, 'scripts/dev/mock_api.py'), '--port', String(appPort), '--content-port', String(await freePort()), '--static', OUT_DIR], { stdio: 'ignore' });
const stop = () => {
  mock.kill();
  designSrv.close();
};
process.on('exit', stop);

try {
  await waitFor(`http://127.0.0.1:${appPort}/api/v2/board`);
  const browser = await chromium.launch();
  const rows = [];
  for (const { skin, draft, label } of SKINS) {
    for (const [name, sc] of Object.entries(SCREENS)) {
      if (ONLY.length && !ONLY.includes(name)) continue;
      const variants = WIDTHS.map((w) => ({ w, theme: 'dark' }));
      if (LIGHT.includes(name) && WIDTHS.includes(1440)) variants.push({ w: 1440, theme: 'light' });
      for (const { w, theme } of variants) {
        const h = w === 390 ? 844 : 900;
        const tag = `${w}${theme === 'light' ? '-light' : ''}`;
        for (const which of ['design', 'actual']) {
          const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme });
          const page = await ctx.newPage();
          const errors = [];
          page.on('pageerror', (e) => errors.push(String(e)));
          if (which === 'design') {
            await page.goto(`http://127.0.0.1:${designPort}/${draft}?v=${name === 'panel2' ? 'panel' : name}&theme=${theme}`, { waitUntil: 'networkidle' });
            await page.addStyleTag({ content: `.ds{display:none!important} body{grid-template-rows:${skin === 'material3' ? 'var(--m3-top)' : '52px'} 1fr!important}` });
          } else {
            await page.addInitScript((t) => window === window.top && localStorage.setItem('agent-hub.theme', JSON.stringify(t)), theme);
            const url = `http://127.0.0.1:${appPort}${sc.path}${sc.path.includes('?') ? '&' : '?'}skin=${skin}`;
            await page.goto(url, { waitUntil: 'networkidle' });
            await page.locator('.col, .lane, table.lt').first().waitFor();
          }
          if (skin === 'material3') await page.waitForFunction(() => !!customElements.get('md-filled-button'));
          await page.evaluate(() => document.fonts.ready);
          if (which === 'actual' && sc.act) await sc.act(page, skin);
          if (which === 'design' && sc.designAct) await sc.designAct(page, skin);
          await page.waitForTimeout(500);
          await page.screenshot({ path: join(OUT, `j1-${skin}-${name}-${tag}-${which}.png`) });
          if (errors.length) console.warn(`${which} ${skin} ${name} ${tag}: page errors`, errors);
          await ctx.close();
        }
        rows.push({ title: `J1 · ${label} · ${sc.title} · ${w}${theme === 'light' ? ' · light' : ''}`, design: `j1-${skin}-${name}-${tag}-design.png`, actual: `j1-${skin}-${name}-${tag}-actual.png`, diff: '' });
      }
    }
  }
  await browser.close();
  if (args.includes('--manifest')) {
    const mf = join(OUT, 'manifest.json');
    const cur = existsSync(mf) ? JSON.parse(readFileSync(mf, 'utf8')) : [];
    const keep = cur.filter((r) => !rows.some((x) => x.actual === r.actual));
    writeFileSync(mf, JSON.stringify([...keep, ...rows.map((r) => ({ ...r, diff: cur.find((c) => c.actual === r.actual)?.diff ?? r.diff }))], null, 1) + '\n');
  }
  console.log(`${rows.length} pairs`);
} finally {
  stop();
}
