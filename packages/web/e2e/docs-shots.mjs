// Screenshots of /docs for the progress page: node e2e/docs-shots.mjs <out dir> (BASE=http://127.0.0.1:<mock port>).
import { chromium } from '@playwright/test';
const base = process.env.BASE || 'http://127.0.0.1:18982';
const out = process.argv[2];
const b = await chromium.launch();
const shots = [
  ['docs-selected', '/docs?doc=f_meet_hub', 1440, 900, 'board-v2'],
  ['docs-blog', '/docs?tab=blog', 1440, 900, 'board-v2'],
  ['docs-390', '/docs?doc=f_meet_hub', 390, 844, 'board-v2'],
  ['docs-390-tree', '/docs', 390, 844, 'board-v2'],
  ['docs-m3', '/docs?doc=f_meet_hub', 1440, 900, 'material3'],
  ['docs-html', '/docs?doc=f_design_m3', 1440, 900, 'board-v2'],
  ['docs-1280', '/docs?doc=f_meet_hub', 1280, 800, 'board-v2'],
];
for (const [name, path, w, h, skin] of shots) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, colorScheme: 'dark' });
  await ctx.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  const p = await ctx.newPage();
  const errs = [];
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await p.goto(base + path + (path.includes('?') ? '&' : '?') + 'skin=' + skin);
  await p.waitForTimeout(1500);
  await p.screenshot({ path: `${out}/${name}.png` });
  console.log(name, errs.join(' | '));
  await ctx.close();
}
await b.close();
