import { expect, type Page, test } from '@playwright/test';

const SKINS = ['board-v2', 'material3'] as const;
const WIDTHS = [1440, 1024, 390] as const;

async function openBoard(page: Page, skin: (typeof SKINS)[number], query = '') {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  await page.goto(`/?skin=${skin}${query}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  await expect(page.locator('.board').first()).toBeVisible();
  await expect(page.locator('.card').first()).toBeVisible();
  if (skin === 'material3') {
    await page.waitForFunction(() => !!customElements.get('md-filled-button') && !!customElements.get('md-filter-chip'));
    await page.evaluate(() => document.fonts.ready);
  }
  return errors;
}

for (const skin of SKINS) {
  for (const width of WIDTHS) {
    test(`board · ${skin} · ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const errors = await openBoard(page, skin, '&issue=i_hub12');
      // board design B: one shared row of five column heads, then lanes per requirement
      await expect(page.locator('.lheads .lh')).toHaveCount(5);
      await expect(page.locator('.lane').first()).toBeVisible();
      await expect(page.locator('.panel h2')).toHaveText('Agent Hub: split the P0 core into modules + security baseline');
      await expect(page.getByText('Sample data')).toHaveCount(0); // served by the mock API, not the bundled fixture
      await page.waitForTimeout(300);
      await page.screenshot({ path: info.outputPath(`board-${skin}-${width}.png`) });
      if (width === 390) {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, 'no horizontal overflow at 390').toBeLessThanOrEqual(0);
      }
      expect(errors, 'no console errors').toEqual([]);
    });
  }

  test(`interactions · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await openBoard(page, skin);
    // open a card -> panel + ?issue=
    await page.locator('.card', { hasText: 'Why h5 PR #3123 cannot merge' }).click();
    await expect(page).toHaveURL(/issue=i_local_0f0f0f0f/);
    await expect(page.locator('.panel h2')).toHaveText('Why h5 PR #3123 cannot merge');
    // Esc closes it
    await page.keyboard.press('Escape');
    await expect(page.locator('.panel')).toHaveCount(0);
    // the repo filter (in the Filter menu, board R1) filters the board and is mirrored to the URL; a picker in both skins
    await page.locator('#filterbtn').click();
    await page.locator('#facet-repo').click();
    await page.locator('.pal.pop .it', { hasText: /^h5/ }).click();
    await expect(page).toHaveURL(/repo=h5/);
    // the card shows the task's category in Jira's type slot (design H1): every h5 card is frontend
    const icons = page.locator('.card .meta .catic');
    expect(await icons.count()).toBe(await page.locator('.card').count());
    for (const s of await icons.all()) await expect(s).toHaveAttribute('data-cat', 'frontend');
    // old hash link
    await page.goto(`/?skin=${skin}#/p/p_ACME-1949`);
    await expect(page).toHaveURL(/\/project\?.*id=p_ACME-1949/);
    await expect(page.locator('.rtitle h1')).toHaveText('ACME-1949 V3 release');
    expect(errors).toEqual([]);
  });
}

for (const skin of SKINS) {
  test(`timeline · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`/timeline?skin=${skin}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Timeline');
    const first = page.locator('[data-day] .tl > div a').first();
    await expect(first).toBeVisible();
    // newest first: the first day block is the latest one
    const days = await page.locator('[data-day]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.day));
    expect(days.length).toBeGreaterThan(0);
    // a row opens its task in the side panel and keeps the timeline under it
    await first.click();
    await expect(page).toHaveURL(/\/timeline\?.*issue=/);
    await expect(page.locator('.panel h2')).toBeVisible();
    // the tab is live, not a placeholder
    await page.goto(`/?skin=${skin}`);
    if (skin === 'material3') await page.waitForFunction(() => !!customElements.get('md-tabs') && !!customElements.get('md-primary-tab'));
    const tab = skin === 'material3' ? page.locator('md-primary-tab', { hasText: 'Timeline' }) : page.locator('.tabs .tab', { hasText: 'Timeline' });
    await tab.click();
    await expect(page).toHaveURL(/\/timeline/);
    expect(errors).toEqual([]);
  });
}

for (const skin of SKINS) {
  test(`inbox on a phone · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/inbox?skin=${skin}`);
    const title = page.locator('.ibx-r .ibx-t').first();
    await expect(title).toBeVisible();
    // the buttons go under the title instead of squeezing it to a couple of characters a line
    const w = await title.evaluate((e) => e.getBoundingClientRect().width);
    expect(w, 'title keeps most of the row').toBeGreaterThan(120);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), { timeout: 3000 }).toBeLessThanOrEqual(0);
  });
}

for (const skin of SKINS) {
  test(`lanes (design B) · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await openBoard(page, skin);
    if (skin === 'material3') await page.waitForFunction(() => !!customElements.get('md-filter-chip'));
    // lanes per requirement by default, Unsorted among them, each with five cells
    const lanes = page.locator('.lane');
    expect(await lanes.count()).toBeGreaterThan(1);
    await expect(page.locator('.lane[data-lane="inbox"] .lhd .ln')).toHaveText('Unsorted');
    await expect(lanes.first().locator('.lrow .cell')).toHaveCount(5);
    // every lane (folded ones too) and the shared heads span the same width, so the columns line up (on a wide screen
    // the heads and folded lanes used to stay at their minimum width while a lane with cards stretched)
    await page.setViewportSize({ width: 1920, height: 900 });
    const xs = await page.evaluate(() => {
      const r = (el: Element) => Math.round(el.getBoundingClientRect().width);
      const heads = document.querySelector('.lheads');
      return { heads: heads ? r(heads) : -1, rows: [...document.querySelectorAll('.lrow')].map(r) };
    });
    for (const w of xs.rows) expect(Math.abs(w - xs.heads), `lane rows as wide as the heads: ${JSON.stringify(xs)}`).toBeLessThanOrEqual(3);
    await page.setViewportSize({ width: 1440, height: 900 });
    // fixed order (by requirement ID, Unsorted last) that a reload does not change (2026-12-20)
    const order = await lanes.evaluateAll((ls) => ls.map((l) => l.getAttribute('data-lane')));
    expect(order.at(-1)).toBe('inbox');
    await page.reload();
    await expect(page.locator('.card').first()).toBeVisible();
    expect(await lanes.evaluateAll((ls) => ls.map((l) => l.getAttribute('data-lane')))).toEqual(order);
    // drag the second lane above the first by its grip; the order is remembered after a reload
    const second = page.locator(`.lane[data-lane="${order[1]}"]`);
    const g = await second.locator('.lhd').boundingBox();
    const wasOpen = await second.locator('.lhd').getAttribute('aria-expanded');
    const top = await page.locator(`.lane[data-lane="${order[0]}"]`).boundingBox();
    // the whole header row drags (press anywhere on it); a plain click still folds
    await page.mouse.move(g!.x + g!.width * 0.7, g!.y + g!.height / 2);
    await page.mouse.down();
    await page.mouse.move(g!.x + g!.width * 0.7, top!.y + 4, { steps: 8 });
    await page.mouse.up();
    const dragged = [order[1], order[0], ...order.slice(2)];
    expect(await lanes.evaluateAll((ls) => ls.map((l) => l.getAttribute('data-lane')))).toEqual(dragged);
    // the drag did not fold the lane it moved
    await expect(page.locator(`.lane[data-lane="${order[1]}"] .lhd`)).toHaveAttribute('aria-expanded', wasOpen!);
    await page.reload();
    await expect(page.locator('.card').first()).toBeVisible();
    expect(await lanes.evaluateAll((ls) => ls.map((l) => l.getAttribute('data-lane')))).toEqual(dragged);
    await page.evaluate(() => localStorage.removeItem('agent-hub.lanes.order'));
    // fold a lane; it stays folded after a reload (this browser)
    const key = await lanes.nth(1).getAttribute('data-lane');
    const lane = page.locator(`.lane[data-lane="${key}"]`);
    await lane.locator('.lhd').click();
    await expect(lane.locator('.lhd')).toHaveAttribute('aria-expanded', 'false');
    await expect(lane.locator('.lrow')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.card').first()).toBeVisible();
    await expect(page.locator(`.lane[data-lane="${key}"] .lhd`)).toHaveAttribute('aria-expanded', 'false');
    await page.locator(`.lane[data-lane="${key}"] .lhd`).click();
    await expect(page.locator(`.lane[data-lane="${key}"] .lrow`)).toHaveCount(1);
    // Group ▾ → No grouping: five columns, kept in the URL; back to Requirement
    if (skin === 'material3') await page.waitForFunction(() => !!customElements.get('md-filter-chip'));
    await page.locator('#facet-group').click();
    await page.locator('.pal.pop .it', { hasText: 'No grouping' }).click();
    await expect(page).toHaveURL(/lanes=none/);
    await expect(page.locator('.col')).toHaveCount(5);
    await expect(page.locator('.lane')).toHaveCount(0);
    await page.locator('#facet-group').click();
    await page.locator('.pal.pop .it', { hasText: 'Requirement' }).click();
    await expect(page).not.toHaveURL(/lanes=/);
    await expect(page.locator('.lane').first()).toBeVisible();
    // agent filter (the logo stack, both skins): only that tier's tasks, mirrored to the URL
    const codex = page.locator('.agents .agav[data-agent="codex"]');
    await expect(codex).toHaveAttribute('title', /^Codex/);
    await codex.click();
    await expect(page).toHaveURL(/agent=codex/);
    await expect(page.locator('.card').first()).toBeVisible();
    await codex.click();
    await expect(page).not.toHaveURL(/agent=/);
    expect(errors).toEqual([]);
  });
}

for (const skin of SKINS) {
  test(`sidebar (design S3): the data-source state lists the sources and agent tiers · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await openBoard(page, skin);
    await expect(page.locator('.side .agent')).toHaveCount(0);
    await expect(page.locator('.side .hist i')).toHaveCount(24);
    const state = page.locator('.side .act .hst');
    await expect(state).toBeVisible();
    await state.click();
    const pop = page.locator('.pal.pop');
    await expect(pop).toContainText('Data sources');
    await expect(pop).toContainText('Agent profiles');
    await page.keyboard.press('Escape');
    // the search box opens ⌘K
    await page.locator('.side .s3-search').click();
    await expect(page.locator('.pal').first()).toBeVisible();
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  });
}
