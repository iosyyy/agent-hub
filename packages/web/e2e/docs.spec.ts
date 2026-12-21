import { expect, type Page, test } from '@playwright/test';

// Docs space, design D1 (docs/design-d1.md), against the mock's docs fixtures (scripts/dev/mock_docs.py).
const SKINS = ['board-v2', 'material3'] as const;

async function open(page: Page, skin: (typeof SKINS)[number], query: string) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  await page.goto(`/docs?skin=${skin}${query ? `&${query}` : ''}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  if (skin === 'material3') await page.waitForFunction(() => !!customElements.get('md-tabs'));
  return errors;
}

for (const skin of SKINS) {
  test(`docs · pages · ${skin} · 1440`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, 'doc=f_meet_hub');
    // sidebar entry after Unsorted, with the count
    const nav = page.locator('.side .nav', { hasText: 'Docs' });
    await expect(nav).toHaveClass(/on/);
    await expect(nav.locator('.c')).toHaveText('65');
    // tree: spaces, requirements, Unsorted last, the selected row
    await expect(page.locator('.dsh .sn')).toHaveText(['Shop', 'Agent Hub', 'Other']);
    await expect(page.locator('.drow.on')).toHaveText(/Meeting notes · Agent Hub/);
    const shop = page.locator('.dspace', { has: page.locator('.dsh', { hasText: 'Shop' }) });
    await expect(shop.locator('.dgh .gn')).toHaveText(['ACME-1949 V3 release', 'SHOP-033 EUR prices turn into USD', 'Unsorted']);
    await expect(shop.locator('.dmore')).toHaveText('Show 15 more');
    // reader + rail
    const reader = page.locator('.dreader');
    await expect(reader.locator('h2.dt')).toHaveText('Meeting notes · Agent Hub (local agent workspace) · 2026-12-18');
    await expect(reader.locator('.dpath')).toHaveText('~/.claude/reports/2026-12-18-meeting-agent-hub.md');
    await expect(reader.locator('.dby')).toContainText('Opus 5.5 · written by the conversation "Local agent dashboard"');
    await expect(reader.locator('.docbody table')).toBeVisible();
    await expect(page.locator('.crumb')).toHaveText('Docs / Agent Hub local workspace / Meeting notes');
    const rail = page.locator('.drail');
    await expect(rail).toBeVisible();
    await expect(rail.locator('h3')).toHaveText(['Contents', 'Linked tasks', 'Other docs in the same requirement', 'History']);
    // reader measurements from the artboard
    const box = await reader.evaluate((el) => {
      const s = getComputedStyle(el);
      const t = getComputedStyle(el.querySelector('h2.dt')!);
      return { radius: s.borderRadius, pad: s.padding, title: `${t.fontSize}/${t.lineHeight}`, tree: (document.querySelector('.dtree') as HTMLElement).offsetWidth };
    });
    expect(box.tree).toBe(300);
    if (skin === 'board-v2') {
      expect(box).toMatchObject({ radius: '12px', pad: '24px 32px', title: '24px/30px' });
      expect(await reader.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(24, 25, 26)');
      expect(await page.locator('.drow.on').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(28, 43, 65)');
    }
    // toc click scrolls the body
    await rail.locator('.ri.toc').last().click(); // the last heading (its text comes from the mock)
    await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    // pick another doc in the tree: URL + reader follow
    await page.locator('.drow', { hasText: 'Checkout Assistant PRD' }).click();
    await expect(page).toHaveURL(/doc=f_prd_assistant/);
    await expect(reader.locator('h2.dt')).toHaveText('Checkout Assistant PRD');
    await page.screenshot({ path: info.outputPath(`docs-${skin}-1440.png`) });
    expect(errors, 'no console errors').toEqual([]);
  });

  test(`docs · 390 · ${skin}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const errors = await open(page, skin, 'doc=f_meet_hub');
    await expect(page.locator('.dreader h2.dt')).toBeVisible();
    await expect(page.locator('.dtree')).toBeHidden();
    await expect(page.locator('.drail')).toBeHidden();
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await overflow(), 'no horizontal overflow at 390').toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`docs-${skin}-390.png`) });
    await page.getByRole('button', { name: '← Pages' }).click();
    await expect(page).not.toHaveURL(/doc=/);
    await expect(page.locator('.dtree')).toBeVisible();
    await expect(page.locator('.dreader')).toBeHidden();
    expect(await overflow()).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });

  test(`docs · blog · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, 'tab=blog');
    const posts = page.locator('.post');
    await expect(posts).toHaveCount(4);
    await expect(posts.first().locator('.pt')).toHaveText(/\b20\b.*\bagents?\b|\bagents?\b.*\b20\b/i) // the mock's daily post of Dec 20;
    await posts.first().getByRole('button', { name: 'Expand' }).click();
    await expect(posts.first().locator('.pl')).toContainText(['Codex review · board direction B']);
    await page.getByRole('button', { name: 'Older', exact: true }).click();
    await expect(posts).toHaveCount(7);
    await expect(page.getByText('Nothing older')).toBeVisible();
    await page.locator('.post', { hasText: 'V3 design review' }).getByRole('link', { name: 'Open the notes' }).click();
    await expect(page).toHaveURL(/doc=f_meet_p3/);
    await expect(page).not.toHaveURL(/tab=blog/);
    await expect(page.locator('.dreader h2.dt')).toHaveText('V3 design review');
    expect(errors).toEqual([]);
  });
}

test('docs · Link to a requirement… moves a doc and Back to automatic brings it back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await open(page, 'board-v2', 'doc=f_hub_spec');
  const hub = page.locator('.dspace', { has: page.locator('.dsh', { hasText: 'Agent Hub' }) });
  await expect(hub.locator('.dgroup', { hasText: 'Unsorted' }).locator('.drow', { hasText: 'Docs space, design D1' })).toBeVisible();
  await page.getByRole('button', { name: 'Link to a requirement…' }).click();
  await page.locator('.pal.pop .it', { hasText: 'Agent Hub local workspace' }).click();
  await expect(page.locator('.toast')).toHaveText('Linked to "Agent Hub local workspace"');
  await expect(hub.locator('.dgroup', { hasText: 'Agent Hub local workspace' }).locator('.drow', { hasText: 'Docs space, design D1' })).toBeVisible();
  await expect(page.locator('.dby')).toContainText('requirement Agent Hub local workspace');
  await page.getByRole('button', { name: 'Link to a requirement…' }).click();
  await page.locator('.pal.pop .it', { hasText: 'Back to automatic' }).click();
  await expect(hub.locator('.dgroup', { hasText: 'Unsorted' }).locator('.drow', { hasText: 'Docs space, design D1' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('docs · ⌘K and old #/d/ links open /docs?doc=', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await open(page, 'board-v2', '');
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.pal input').fill('V3 design');
  await page.locator('.pal .it', { hasText: 'V3 design review' }).click();
  await expect(page).toHaveURL(/\/docs\?.*doc=f_meet_p3/);
  await expect(page.locator('.dreader h2.dt')).toHaveText('V3 design review');
  await page.goto('/?skin=board-v2#/d/f_api_v2');
  await expect(page).toHaveURL(/\/docs\?.*doc=f_api_v2/);
  await expect(page.locator('.dreader h2.dt')).toHaveText('API v2 contract (phase 1)');
  expect(errors).toEqual([]);
});

test('settings · Doc directories add and remove', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  await page.goto('/settings?skin=board-v2');
  const sec = page.locator('section.docroots');
  await expect(sec.locator('.srow')).toHaveCount(4);
  await sec.getByRole('textbox', { name: 'New doc directory' }).fill('~/notes-e2e');
  await sec.getByRole('button', { name: 'Add directory' }).click();
  await expect(sec.locator('.srow', { hasText: '~/notes-e2e' })).toBeVisible();
  await sec.locator('.srow', { hasText: '~/notes-e2e' }).getByRole('button', { name: 'Remove' }).click();
  await expect(sec.locator('.srow', { hasText: '~/notes-e2e' })).toHaveCount(0);
});
