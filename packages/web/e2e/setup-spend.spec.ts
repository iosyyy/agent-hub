import { expect, type Page, test } from './fixtures';

// Setup check (/setup, design T2) and Usage (/usage) against the mock (scripts/dev/mock_setup_spend.py).
const SKINS = ['board-v2', 'material3'] as const;
type Skin = (typeof SKINS)[number];

async function open(page: Page, path: string, skin: Skin, theme: 'light' | 'dark' = 'dark') {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((t) => localStorage.setItem('agent-hub.theme', JSON.stringify(t)), theme);
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}skin=${skin}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  return errors;
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const skin of SKINS) {
  test(`setup · rows, states and actions · ${skin} · 1440`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, '/setup', skin, 'light');
    await expect(page.locator('.stp h1')).toHaveText('Setup check');
    await expect(page.locator('.stp-sum')).toHaveText(/^\d+ OK · 2 need attention$/);
    await expect(page.locator('.stp-card h2')).toHaveText(['Claude Code', 'Codex', 'Antigravity / Gemini', 'The hub']);
    await expect(page.locator('.stp-row')).toHaveCount(12);
    await expect(page.locator('.stp-row .stp-name')).toHaveText([
      'Hooks', 'MCP', 'Can it run', 'Hooks', 'MCP', 'Can it run', 'Hooks', 'MCP', 'Gemini CLI', 'Data dir', 'Live proxy', 'GitHub',
    ]);
    const row = (id: string) => page.locator(`[data-row="${id}"]`);
    await expect(row('claude.hooks').locator('.stp-detail')).toHaveText('7 events · in ~/.claude/settings.json');
    await expect(row('claude.mcp').locator('.stp-detail')).toHaveText('agent-hub · 23 tools');
    await expect(row('claude.runs').locator('.stp-detail')).toHaveText(/^claude 2\.1 · tested (just now|\d+ min ago)$/);
    await expect(row('codex.hooks').locator('.stp-state')).toHaveText('! Needs your trust');
    await expect(row('antigravity.hooks').locator('.stp-state')).toHaveText('! Restart needed');
    await expect(row('hub.data').locator('.stp-detail')).toHaveText('~/.claude/live-hub · database v12 · 48 MB');
    await expect(row('hub.proxy').locator('.stp-detail')).toHaveText('Ports 18810–18889');
    await expect(row('hub.github').locator('.stp-detail')).toHaveText('gh signed in · PRs refreshed 3 min ago');
    // the design's grid: name 200, state 170, action 130
    const cols = await row('claude.hooks').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' '));
    expect([cols[0], cols[2], cols[3]]).toEqual(['200px', '170px', '130px']);
    // state colours: green / amber / red
    const color = (id: string) => row(id).locator('.stp-state').evaluate((el) => getComputedStyle(el).color);
    expect(new Set([await color('claude.hooks'), await color('codex.hooks'), await color('gemini.cli')]).size).toBe(3);
    // How: steps in a popover, Esc closes it
    await row('codex.hooks').getByText('How', { exact: true }).click();
    const pop = page.getByRole('dialog', { name: 'Trust the hooks in Codex' });
    await expect(pop.locator('li')).toHaveCount(3);
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();
    // Test: the executor check, then a fresh check
    await row('codex.runs').getByText('Test', { exact: true }).click();
    await expect(page.getByText('codex works (1.4 s)')).toBeVisible();
    await expect(row('codex.runs').locator('.stp-detail')).toHaveText('codex 0.177 · tested just now');
    // Check again asks for fresh facts
    const fresh = page.waitForRequest((r) => r.url().includes('/api/v2/setup?fresh=1'));
    await page.locator('.stp-head').getByText('Check again').click();
    await fresh;
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`setup-${skin}-1440.png`) });
    expect(errors).toEqual([]);
  });

  test(`setup · install asks first · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // this page's own view of the install, so the mock the other specs share keeps Gemini CLI not installed
    const posts: unknown[] = [];
    let installed = false;
    await page.route('**/api/v2/setup/install', async (route) => {
      const body = route.request().postDataJSON() as { agent: string; dry_run: boolean };
      posts.push(body);
      if (!body.dry_run) installed = true;
      await route.fulfill({
        json: {
          ok: true,
          agent: body.agent,
          dry_run: body.dry_run,
          files: [{ path: '~/.gemini/settings.json', change: 'update', backup: true }],
          commands: [],
          notes: [],
        },
      });
    });
    await page.route(/\/api\/v2\/setup(\?fresh=1)?$/, async (route) => {
      const res = await route.fetch();
      const json = await res.json();
      if (installed) {
        const rows = json.groups[2].rows;
        rows[2] = { id: 'gemini.cli', kind: 'gemini', state: 'ok', agent: 'gemini', events: 6, mcp: true, version: '0.74.1' };
      }
      await route.fulfill({ response: res, json });
    });
    const errors = await open(page, '/setup', skin);
    const gemini = page.locator('[data-row="gemini.cli"]');
    await expect(gemini.locator('.stp-state')).toHaveText('✕ Not installed');
    await gemini.getByText('Install', { exact: true }).click();
    const dlg = skin === 'material3' ? page.locator('md-dialog[open]') : page.getByRole('dialog', { name: 'Install for Gemini CLI?' });
    await expect(dlg).toContainText('Install for Gemini CLI?');
    await expect(dlg.locator('.stp-files li')).toHaveText(['~/.gemini/settings.jsonchanged, backup kept']);
    expect(posts).toEqual([{ agent: 'gemini', dry_run: true }]); // the dialog is the dry run: nothing written yet
    await dlg.getByText('Install', { exact: true }).last().click();
    await expect(page.getByText('Installed', { exact: true })).toBeVisible();
    expect(posts).toEqual([{ agent: 'gemini', dry_run: true }, { agent: 'gemini', dry_run: false }]);
    await expect(gemini.locator('.stp-state')).toHaveText('✓ OK');
    await expect(gemini.locator('.stp-detail')).toHaveText('6 events · MCP configured · gemini 0.74');
    expect(errors).toEqual([]);
  });

  test(`setup and spend · 390 fits · ${skin}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const errors = await open(page, '/setup', skin);
    await expect(page.locator('.stp-row')).toHaveCount(12);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.locator('[data-row="codex.hooks"]').getByText('How', { exact: true }).click();
    const pop = page.getByRole('dialog', { name: 'Trust the hooks in Codex' });
    const box = (await pop.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath(`setup-${skin}-390.png`) });
    await page.goto(`/usage?skin=${skin}`);
    await expect(page.locator('.uc-col')).toHaveCount(7);
    await expect(page.locator('.stats-c')).toHaveCount(4);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`usage-${skin}-390.png`) });
    expect(errors).toEqual([]);
  });

  test(`usage · figures, chart by model, hours, measures · ${skin} · 1440`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, '/usage', skin, 'light');
    await expect(page.locator('.spd h1')).toHaveText('Usage');
    await expect(page.locator('.stats-c b')).toHaveText(['$2.23', '$41.80', '38.2M', '$0.19']);
    const measure = page.getByRole('group', { name: 'Measure' });
    await measure.getByText('API billing', { exact: true }).click();
    await expect(page.locator('.uc-legend button')).toHaveText([/^claude-opus-5-5/, /^gpt-6.3-astra/, /^claude-fable-5-2/, /^gemini-4-neon/, /^claude-sonnet-5-5/, /^Other/]);
    // the drawing is there, and its columns sit under the ones that take the pointer
    const paths = page.locator('.uc-draw svg [fill^="var(--viz-0)"]');
    await expect(paths.first()).toBeVisible();
    await page.waitForTimeout(700); // the bars have grown
    const hit = (await page.locator('.uc-col').last().boundingBox())!;
    // the shape itself: a bounding box would add the outline that parts two models
    const bar = await paths.last().evaluate((el) => {
      const [b, o] = [(el as SVGPathElement).getBBox(), el.closest('svg')!.getBoundingClientRect()];
      return { x: b.x + o.x, y: b.y + o.y, width: b.width, height: b.height };
    });
    expect(bar.width).toBeLessThanOrEqual(24);
    expect(bar.height).toBeGreaterThan(10);
    expect(Math.abs(bar.x + bar.width / 2 - (hit.x + hit.width / 2))).toBeLessThanOrEqual(1.5);
    expect(Math.abs(bar.y + bar.height - (hit.y + hit.height))).toBeLessThanOrEqual(1.5);
    // hover names the models; the card stays inside the chart
    await page.locator('.uc-col').last().hover();
    const tip = page.locator('.uc-tip');
    await expect(tip).toContainText('claude-opus-5-5');
    const [t, c] = [(await tip.boundingBox())!, (await page.locator('.uc-plot').boundingBox())!];
    expect(t.x).toBeGreaterThanOrEqual(c.x - 1);
    expect(t.x + t.width).toBeLessThanOrEqual(c.x + c.width + 1);
    // another measure: no column goes through zero on the way to its new height
    const seen = await page.evaluate(async () => {
      const bars = () => Math.max(...[...document.querySelectorAll<SVGGraphicsElement>('.uc-draw svg [fill^="var(--viz-0)"]')].map((e) => e.getBBox().height));
      [...document.querySelectorAll<HTMLElement>('[role="group"][aria-label="Measure"] button')].find((b) => b.textContent === 'Tokens')!.click();
      const heights: number[] = [];
      for (let i = 0; i < 30; i += 1) {
        await new Promise((r) => requestAnimationFrame(r));
        heights.push(bars());
      }
      return Math.min(...heights);
    });
    expect(seen).toBeGreaterThan(20);
    await measure.getByText('API billing', { exact: true }).click();
    // a day opens on its hours, and back
    await page.locator('.uc-col').last().click();
    await expect(page.locator('.uc-col')).toHaveCount(24);
    await page.locator('.spd-back').click();
    await expect(page.locator('.uc-col')).toHaveCount(7);
    // measure
    await measure.getByText('Plan quota', { exact: true }).click();
    // Gemini has no quota data: it is not in the plan view
    await expect(page.locator('.uc-legend')).not.toContainText('gemini-4-neon');
    await expect(page.getByRole('table', { name: 'By model' }).locator('.spd-tr', { hasText: 'gemini-4-neon' })).toContainText('—');
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`usage-${skin}-1440.png`), fullPage: true });
    // range; the old address still works
    const ranges = page.getByRole('group', { name: 'Range' });
    await expect(ranges.getByRole('button', { pressed: true })).toHaveText('7 days');
    await ranges.getByText('30 days', { exact: true }).click();
    await expect(page.locator('.uc-col')).toHaveCount(30);
    await page.goto(`/spend?skin=${skin}`);
    await expect(page.locator('.spd h1')).toHaveText('Usage');
    expect(errors).toEqual([]);
  });
}

test('board · first-run banner links to the setup check and can be dismissed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // only this page sees a hub no agent reports to
  await page.route(/\/api\/v2\/setup$/, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), hooks_installed: false } });
  });
  await page.goto('/?skin=board-v2');
  const banner = page.locator('.stp-banner');
  await expect(banner).toContainText('No agent reports to the hub yet');
  expect((await banner.boundingBox())!.height).toBeLessThan(48); // one line
  await expect(page.locator('.card').first()).toBeVisible(); // the board is still there under it
  await banner.getByRole('button', { name: 'Dismiss' }).click();
  await expect(banner).toBeHidden();
  await page.reload();
  await expect(page.locator('.card').first()).toBeVisible();
  await expect(banner).toBeHidden(); // stays dismissed
  await page.evaluate(() => localStorage.removeItem('agent-hub.setup-banner.dismissed'));
  await page.reload();
  await page.locator('.stp-banner').getByRole('link', { name: 'Set up' }).click();
  await expect(page).toHaveURL(/\/setup/);
  await expect(page.locator('.stp h1')).toHaveText('Setup check');
});

test('board · no banner once an agent reports', async ({ page }) => {
  const asked = page.waitForResponse((r) => /\/api\/v2\/setup$/.test(r.url()));
  await page.goto('/?skin=material3');
  await asked;
  await expect(page.locator('.card').first()).toBeVisible();
  await expect(page.locator('.stp-banner')).toHaveCount(0);
});
