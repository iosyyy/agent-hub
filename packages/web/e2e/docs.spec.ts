import { expect, type Page, test } from './fixtures';

// Docs page, design U2 (docs/design-d1.md § U2; the blog is D1's), against the mock's docs fixtures (scripts/dev/mock_docs.py).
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
    // the list: type chips with counts, the last 7 days, then folded groups with counts
    await expect(page.locator('.pchips .pchip')).toHaveText(['All58', 'Spec2', 'Report48', 'Minutes3', 'Design draft1', 'More ▾']);
    await expect(page.locator('.dsec')).toHaveText(['Last 7 days', 'By requirement']);
    await expect(page.locator('.dgh .gn')).toHaveText([
      'ACME-1949 V3 release',
      'SHOP-033 EUR prices turn into USD',
      'Agent Hub local workspace',
      'No requirement (Shop)',
      'No requirement (Agent Hub)',
      'No requirement (Other)',
    ]);
    await expect(page.locator('.dgh[aria-expanded="true"]')).toHaveCount(0);
    const row = page.locator('.drow.on');
    await expect(row).toHaveText(/Meeting notes · Agent Hub/);
    await expect(row.locator('.dty')).toHaveText('Minutes');
    await expect(row.locator('.dsub')).toHaveText('HUB-12 · Opus · 2 d ago');
    const loose = page.locator('.dgroup', { hasText: 'No requirement (Shop)' });
    await loose.locator('.dgh').click();
    await expect(loose.locator('.drow')).toHaveCount(30);
    await loose.locator('.dmore').click();
    await expect(loose.locator('.drow')).toHaveCount(45);
    await loose.locator('.dgh').click();
    // reader: the facts in one line, the actions, the rail inside the card
    const reader = page.locator('.dreader');
    await expect(reader.locator('h2.dt')).toHaveText('Meeting notes · Agent Hub (local agent workspace) · 2026-12-18');
    await expect(reader.locator('.dtchip')).toHaveText('Minutes');
    await expect(reader.locator('.dmeta')).toHaveText(/^HUB-12 · Opus 5\.5 · .+ · reports\/2026-12-18-meeting-agent-hub\.md$/);
    await expect(reader.locator('.dact')).toHaveText(['⤢ Full screen', 'Open the original', 'File under…']);
    await expect(reader.locator('.docbody table')).toBeVisible();
    const rail = reader.locator('.drail');
    await expect(rail.locator('h3')).toHaveText(['Contents', 'Related items', 'Same requirement', 'History']);
    // measurements from the artboard: the list 340 px, the title 22 px, the rail right of the body
    const box = await reader.evaluate((el) => {
      const s = getComputedStyle(el);
      const x = (q: string) => el.querySelector(q)!.getBoundingClientRect();
      return {
        radius: s.borderRadius,
        pad: s.padding,
        title: getComputedStyle(el.querySelector('h2.dt')!).fontSize,
        list: (document.querySelector('.dtree') as HTMLElement).offsetWidth,
        railRight: x('.drail').left >= x('.dmain').right,
      };
    });
    expect(box).toEqual({ radius: '10px', pad: '18px 24px', title: '22px', list: 340, railRight: true });
    // toc click scrolls the body
    await rail.locator('.ri.toc').last().click(); // the last heading (its text comes from the mock)
    await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    // pick another doc in a group: URL + reader follow
    await page.locator('.dgh', { hasText: 'V3 release' }).click();
    await page.locator('.dgroup .drow', { hasText: 'Checkout Assistant PRD' }).click();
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
    // the rail goes under the body
    expect(
      await page.locator('.dreader').evaluate((el) => {
        const y = (q: string) => el.querySelector(q)!.getBoundingClientRect();
        return y('.drail').top >= y('.dmain').bottom;
      }),
    ).toBe(true);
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

for (const skin of SKINS)
  test(`docs · no doc chosen: the most recent one opens, on a phone the list · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, '');
    await expect(page.locator('.dreader h2.dt')).toHaveText('Docs space, design D1');
    await expect(page.locator('.drow.on')).toHaveCount(1);
    await expect(page).not.toHaveURL(/doc=/);
    // a type behind More: picked from its menu, it takes the chip's place and narrows the list
    await page.locator('.pchip[data-id="more"]').click();
    await page.locator('.pal.pop .it', { hasText: 'PRD' }).click();
    await expect(page.locator('.pchip.on')).toHaveText(/PRD\s*2/);
    await expect(page).toHaveURL(/type=prd/);
    await expect(page.locator('.dgh')).toHaveCount(1);
    await expect(page.locator('.dreader h2.dt')).toHaveText('Docs space, design D1'); // what is being read stays
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/docs?skin=${skin}`);
    await expect(page.locator('.dtree .drow').first()).toBeVisible();
    await expect(page.locator('.dreader')).toBeHidden();
    expect(errors).toEqual([]);
  });

test('docs · File under… moves a doc and Set to auto brings it back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await open(page, 'board-v2', 'doc=f_hub_spec');
  const group = (name: string) => page.locator('.dgroup', { has: page.locator('.dgh', { hasText: name }) });
  const count = (name: string) => group(name).locator('.gc');
  await expect(count('No requirement (Agent Hub)')).toHaveText('2');
  await page.getByRole('button', { name: 'File under…' }).click();
  await page.locator('.pal.pop .it', { hasText: 'Agent Hub local workspace' }).click();
  await expect(page.locator('.toast')).toHaveText('Linked to "Agent Hub local workspace"');
  await expect(count('No requirement (Agent Hub)')).toHaveText('1');
  await group('Agent Hub local workspace').locator('.dgh').click();
  await expect(group('Agent Hub local workspace').locator('.drow', { hasText: 'Docs space, design D1' })).toBeVisible();
  await expect(page.locator('.drail').getByRole('link', { name: 'Agent Hub local workspace' })).toBeVisible();
  await page.getByRole('button', { name: 'File under…' }).click();
  await page.locator('.pal.pop .it', { hasText: 'Set to auto' }).click();
  await expect(count('No requirement (Agent Hub)')).toHaveText('2');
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
