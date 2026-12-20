import { expect, type Page, test } from '@playwright/test';

// The first paint before Material Web has loaded. The md-*
// elements are only defined once /m3/material.js has run; until then material3.css draws each one with its final box.
// This test slows the CPU 4x, holds the Material bundle back (at least 1.5 s, and until the board's cards are on
// screen), and checks that the top bar, tabs, filter chips and first column do not move or resize when it arrives.

type Box = { x: number; y: number; w: number; h: number };
type Boxes = Record<string, Box>;

/** Every box the user would see jump: the top bar, tabs, filter row, sidebar, column heads, first lane cell and card. */
const PARTS: [string, string, boolean][] = [
  // [name, selector, all matches?]
  ['top bar', '.top', false],
  ['brand', '.top .brand', false],
  ['search', '.top .gsearch', false],
  ['bell', '#bellbtn', false],
  ['switcher', '.side #spacebtn', false],
  ['new task', '.side .s3-new', false],
  ['side search', '.side .s3-search', false],
  ['nav', '.side .s3-nav .nav', true],
  ['requirement card', '.side .reqc', true],
  ['settings', '.side .me .gear', false],
  ['tabs', 'md-tabs', false],
  ['tab', 'md-primary-tab', true],
  ['filter field', '.bar .bsearch', false],
  ['tier pill', '.bar .agav', true],
  ['filter chip', '.bar md-filter-chip', true],
  ['column head', '.lheads .lh', true],
  ['first lane head', '.lane .lhd', false],
  ['first column cell', '.lane .cell', false],
  ['first card', '.lane .cell .card', false],
  ['requirement chip', '.lane .cell .card md-assist-chip', false],
];

async function boxes(page: Page): Promise<Boxes> {
  return page.evaluate((parts) => {
    const out: Record<string, { x: number; y: number; w: number; h: number }> = {};
    for (const [name, sel, all] of parts) {
      const els = all ? [...document.querySelectorAll(sel)] : [document.querySelector(sel)].filter(Boolean);
      els.forEach((el, i) => {
        const r = (el as Element).getBoundingClientRect();
        out[all ? `${name} ${i + 1}` : name] = { x: r.x, y: r.y, w: r.width, h: r.height };
      });
    }
    return out;
  }, PARTS);
}

/** The parts present in both snapshots whose position or size differs by more than `tol` px. */
function shifts(a: Boxes, b: Boxes, tol = 2) {
  const out: string[] = [];
  for (const k of Object.keys(b)) {
    const p = a[k];
    const q = b[k];
    if (!p || !q) continue;
    const d = Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y), Math.abs(p.w - q.w), Math.abs(p.h - q.h));
    if (d > tol) out.push(`${k}: ${JSON.stringify(p)} -> ${JSON.stringify(q)} (${d.toFixed(1)} px)`);
  }
  return out;
}

const maxShift = (a: Boxes, b: Boxes) =>
  Math.max(
    0,
    ...Object.entries(b).map(([k, q]) => {
      const p = a[k];
      return p ? Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y), Math.abs(p.w - q.w), Math.abs(p.h - q.h)) : 0;
    }),
  );

test('material3 first paint: no unstyled md-* elements, nothing moves when Material Web loads', async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let requested = 0;
  await page.route('**/m3/material.js', async (route) => {
    requested += 1;
    await gate;
    await route.continue();
  });

  const t0 = Date.now();
  // no ?skin=: material3 is the default skin, stamped on <html> and reported by the server
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'material3');
  expect(await page.evaluate(() => !!customElements.get('md-tabs')), 'Material Web is held back at DOMContentLoaded').toBe(false);
  const atDcl = await boxes(page);
  await page.screenshot({ path: info.outputPath('fouc-domcontentloaded.png') });

  // the board's data has arrived, Material Web still has not: what the user saw unstyled before the fix
  await expect(page.locator('.lane .cell .card').first()).toBeVisible();
  await page.waitForTimeout(Math.max(0, 1500 - (Date.now() - t0)));
  expect(await page.evaluate(() => !!customElements.get('md-tabs')), 'Material Web is still held back').toBe(false);
  expect(requested, 'the boot script requested the bundle').toBe(1);
  const early = await boxes(page);
  await page.screenshot({ path: info.outputPath('fouc-before-material.png') });

  release();
  await page.waitForFunction(() => ['md-tabs', 'md-primary-tab', 'md-filter-chip', 'md-assist-chip', 'md-fab', 'md-icon-button', 'md-outlined-text-field', 'md-radio'].every((t) => !!customElements.get(t)));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  const final = await boxes(page);
  await page.screenshot({ path: info.outputPath('fouc-loaded.png') });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  // every part is on screen in both snapshots
  for (const [name] of PARTS) expect(Object.keys(final).some((k) => k === name || k.startsWith(`${name} `)), `${name} is drawn`).toBe(true);
  for (const k of Object.keys(final)) expect(early[k], `${k} is drawn before Material Web loads`).toBeTruthy();

  // the unstyled tabs used to collapse to bare text (≈ 150 × 17 px); the fallback keeps the final 520 × 49 box
  const [tabsEarly, tabsFinal] = [early['tabs'], final['tabs']];
  expect(tabsEarly && tabsFinal, 'the tabs are drawn').toBeTruthy();
  expect(Math.abs(tabsEarly!.w - tabsFinal!.w), 'tabs: same total width').toBeLessThanOrEqual(2);
  expect(Math.abs(tabsEarly!.h - tabsFinal!.h), 'tabs: same height').toBeLessThanOrEqual(2);

  const report = { maxShiftBeforeMaterial: maxShift(early, final), maxShiftAtDomContentLoaded: maxShift(atDcl, final) };
  await info.attach('fouc.json', { body: JSON.stringify({ report, atDcl, early, final }, null, 2), contentType: 'application/json' });
  console.log(`FOUC max shift: before Material ${report.maxShiftBeforeMaterial.toFixed(1)} px, at DOMContentLoaded (parts present then) ${report.maxShiftAtDomContentLoaded.toFixed(1)} px`);
  expect(shifts(early, final), 'nothing moves or resizes when Material Web loads').toEqual([]);
  // at DOMContentLoaded the board data is not there yet: compare only the frame that does not depend on it
  const frame = Object.fromEntries(Object.entries(atDcl).filter(([k]) => /^(top bar|brand|search|bell|switcher|new task|side search|tabs|tab \d)/.test(k)));
  expect(shifts(frame, final), 'the frame drawn at DOMContentLoaded keeps its place').toEqual([]);
});
