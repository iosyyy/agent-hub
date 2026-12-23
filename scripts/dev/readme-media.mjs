// The README's pictures and its demo GIF, from the built page and the mock API (fictional data only).
//
//   pnpm build && python3 scripts/dev/mock_api.py --port 19081 --content-port 19082 --static packages/web/out &
//   node scripts/dev/readme-media.mjs http://127.0.0.1:19081        # needs ffmpeg for the GIF
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const { chromium } = createRequire(path.join(ROOT, 'packages/web/x.js'))('@playwright/test');
const base = process.argv[2] ?? 'http://127.0.0.1:19081';
const only = process.argv[3];
const OUT = path.join(ROOT, '.github/readme');
const browser = await chromium.launch();

const shots = {
  board: ['/', async () => {}],
  task: ['/issue?id=HUB-1', async () => {}],
  chat: [
    '/issue?id=HUB-1',
    async (p) => {
      await p.locator('[aria-label="Full screen"], [data-aria-label="Full screen"]').first().click();
      await p.waitForTimeout(2500);
    },
  ],
  docs: ['/docs', async () => {}],
  usage: ['/usage', async () => {}],
  settings: ['/settings', async () => {}],
};
await Promise.all(
  Object.entries(shots).map(async ([name, [url, act]]) => {
    if (only && only !== name) return;
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
    await p.goto(base + url);
    await p.waitForTimeout(2500);
    await act(p);
    await p.screenshot({ path: path.join(OUT, `${name}.png`) });
    await p.close();
  }),
);

if (!only || only === 'demo') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-demo-'));
  const p = await browser.newPage({ viewport: { width: 1200, height: 750 }, colorScheme: 'dark' });
  await p.goto(base + '/');
  await p.waitForSelector('.card');
  await p.waitForTimeout(1500);
  const pointer = () => {
    if (document.getElementById('demo-pointer')) return;
    const c = document.createElement('div');
    c.id = 'demo-pointer';
    c.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M5 2l14 11h-7l4 8-3 1-4-8-4 5z" fill="#fff" stroke="#000" stroke-width="1.4"/></svg>';
    c.style.cssText = 'position:fixed;left:600px;top:400px;z-index:2147483647;pointer-events:none';
    document.body.append(c);
    addEventListener('mousemove', (e) => Object.assign(c.style, { left: `${e.clientX - 4}px`, top: `${e.clientY - 2}px` }), true);
  };
  await p.evaluate(pointer);
  const frames = [];
  let on = true;
  const film = (async () => {
    while (on) {
      const at = Date.now();
      const file = path.join(dir, `${String(frames.length).padStart(4, '0')}.png`);
      await p.screenshot({ path: file });
      frames.push([file, at]);
      await new Promise((r) => setTimeout(r, Math.max(0, 90 - (Date.now() - at))));
    }
  })();
  const pause = (ms) => p.waitForTimeout(ms);
  const goTo = async (loc) => {
    const b = await loc.boundingBox();
    const to = [b.x + Math.min(b.width / 2, 120), b.y + b.height / 2];
    await p.mouse.move(...to, { steps: 14 });
    return to;
  };
  const click = async (loc) => {
    await goTo(loc);
    await pause(150);
    await loc.click();
  };
  await pause(900);
  await click(p.locator('.card', { hasText: 'Local agent dashboard' }).last());
  await pause(3200);
  await p.keyboard.press('Escape');
  await pause(500);
  await click(p.getByRole('link', { name: /^Usage/ }).first());
  await p.waitForSelector('.uc-draw svg path', { state: 'attached' });
  await pause(1500);
  await click(p.getByText('Tokens', { exact: true }).first());
  await pause(1200);
  await click(p.getByText('30 days', { exact: false }).first());
  await pause(1500);
  await click(p.getByRole('link', { name: /^Board/ }).first());
  await pause(1300);
  on = false;
  await film;
  const list = frames
    .map(([f, at], n) => `file '${f}'\nduration ${(((frames[n + 1]?.[1] ?? at + 900) - at) / 1000).toFixed(3)}`)
    .join('\n');
  fs.writeFileSync(path.join(dir, 'list.txt'), list + '\n');
  execFileSync('ffmpeg', [
    ...['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt')],
    ...['-vf', 'fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle'],
    path.join(OUT, 'demo.gif'),
  ]);
  fs.rmSync(dir, { recursive: true });
  console.log('frames', frames.length);
}
await browser.close();
