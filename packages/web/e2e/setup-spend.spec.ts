import { expect, type Page, test } from '@playwright/test';

// Setup check (/setup, design T2) and Spend (/spend, design T3) against the mock (scripts/dev/mock_setup_spend.py).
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
    await expect(row('claude.runs').locator('.stp-detail')).toHaveText(/^claude 2\.1 · tested (2 min|just now|\d+ min) ago|claude 2\.1 · tested just now$/);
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
    await page.goto(`/spend?skin=${skin}`);
    await expect(page.locator('.spd-col')).toHaveCount(7);
    await expect(page.locator('.spd-stat')).toHaveCount(4);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`spend-${skin}-390.png`) });
    expect(errors).toEqual([]);
  });

  test(`spend · totals, chart, tables, range · ${skin} · 1440`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, '/spend', skin, 'light');
    await expect(page.locator('.spd h1')).toHaveText('Spend');
    await expect(page.locator('.spd-stat .l')).toHaveText(['Total, 7 days', 'Daily average', 'Tokens', 'Most expensive task']);
    await expect(page.locator('.spd-stat .v')).toHaveText(['$41.80est.', '$5.97est.', '38.2M', '$3.10est.']);
    await expect(page.locator('.spd-col')).toHaveCount(7);
    await expect(page.locator('.spd-legend span')).toHaveText(['Claude', 'Codex', 'Gemini']);
    // the tallest day fills the chart; a day's stack is Gemini over Codex over Claude
    const heights = await page.locator('.spd-col').evaluateAll((cols) =>
      cols.map((c) => Array.from(c.querySelectorAll<HTMLElement>('.spd-stack i')).reduce((n, i) => n + i.offsetHeight, 0)),
    );
    const stackH = await page.locator('.spd-stack').first().evaluate((el) => (el as HTMLElement).offsetHeight);
    expect(Math.max(...heights)).toBeGreaterThanOrEqual(stackH - 2);
    expect(await page.locator('.spd-col').last().locator('.spd-stack i').evaluateAll((els) => els.map((e) => e.getAttribute('data-vendor')))).toEqual([
      'gemini', 'openai', 'claude',
    ]);
    // the design's table columns
    const req = page.getByRole('region', { name: 'By requirement' });
    const cols = await req.locator('a.spd-row').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').slice(1));
    expect(cols).toEqual(['44px', '60px', '64px', '90px']);
    await expect(req.locator('.spd-row.hd span')).toHaveText(['Requirement', 'Tasks', 'Tokens', 'Cost', '']);
    await expect(req.locator('a.spd-row .n')).toHaveText([
      'Agent Hub local workspace', 'ACME-1949 V3 release', 'DATA-688 Orders total reads the counter table', 'Unsorted',
    ]);
    await expect(req.locator('a.spd-row').first()).toContainText('14.1M');
    await expect(req.locator('a.spd-row').first().locator('.c')).toHaveText('$15.20est.');
    const tiers = page.getByRole('region', { name: 'By agent' });
    await expect(tiers.locator('.spd-row.hd span')).toHaveText(['Profile', 'Conversations', 'Tokens', 'Cost', '']);
    await expect(tiers.locator('a.spd-row .n')).toHaveText(['Opus', 'Sonnet', 'Codex', 'Gemini']);
    await expect(tiers.locator('svg.agent-logo')).toHaveCount(4);
    // sources without usage are listed, not counted as 0
    await expect(page.getByRole('region', { name: 'Not counted' }).locator('.spd-ncrow')).toHaveText([
      'Antigravityno usage data · 2 conversations', 'codex-auto-reviewno price · 1.2M tokens',
    ]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`spend-${skin}-1440.png`) });
    // range switch
    const ranges = page.getByRole('group', { name: 'Range' });
    // by role: Material Web hands aria-pressed to the button inside its shadow root
    await expect(ranges.getByRole('button', { pressed: true })).toHaveText('7 days');
    await ranges.getByText('30 days', { exact: true }).click();
    await expect(page.locator('.spd-stat .l').first()).toHaveText('Total, 30 days');
    await expect(ranges.getByRole('button', { pressed: true })).toHaveText('30 days');
    await expect(page.locator('.spd-col')).toHaveCount(30);
    await ranges.getByText('Today', { exact: true }).click();
    await expect(page.locator('.spd-stat .l').first()).toHaveText('Total today');
    await expect(page.locator('.spd-col')).toHaveCount(1);
    await expect(page.locator('.spd-col > span')).toHaveText('Today');
    // a requirement row opens the requirement, without a reload
    await page.evaluate(() => ((window as unknown as { __stay: number }).__stay = 1));
    await req.locator('a.spd-row').first().click();
    await expect(page).toHaveURL(/\/project\?id=p_agent-hub/);
    expect(await page.evaluate(() => (window as unknown as { __stay?: number }).__stay)).toBe(1);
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
