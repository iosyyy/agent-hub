import { expect, type Locator, type Page, test } from '@playwright/test';

import { EN_PORT } from '../playwright.config';

// The Today page (design T1), the "Maybe stuck" mark on the board card and the PRs page (design T4), against the
// mock's sample: a stuck task, an approval and a dispatch request waiting, a PR with failed checks, merged PRs.
type Skin = 'material3' | 'board-v2';
const SKINS: readonly Skin[] = ['material3', 'board-v2'];
const STUCK = 'i_assistant_fx';

async function open(page: Page, skin: Skin, path: string, origin = '') {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${origin}${path}${path.includes('?') ? '&' : '?'}skin=${skin}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  if (skin === 'material3') {
    await page.waitForFunction(() => !!customElements.get('md-outlined-button'));
    await page.evaluate(() => document.fonts.ready);
  }
  return errors;
}

/** A button's link target. Material's buttons take href / target as properties (their own <a> is in the shadow
 *  root); board-v2 renders an <a>. */
const linkOf = (b: Locator) =>
  b.evaluate((el) => {
    const x = el as HTMLAnchorElement;
    return [x.getAttribute('href') ?? x.href, x.getAttribute('target') ?? x.target];
  });

const noOverflow = async (page: Page) => {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
      message: 'no horizontal overflow at 390',
    })
    .toBeLessThanOrEqual(0);
};

for (const skin of SKINS) {
  for (const width of [1440, 390] as const) {
    test(`today · ${skin} · ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const errors = await open(page, skin, '/today');
      await expect(page.locator('.td[data-today="ready"]')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
      await expect(page.locator('.td-since')).toHaveText(/^Since you last looked \((today|yesterday) \d\d:\d\d\)$/);

      // the five numbers
      const tile = (k: string) => page.locator(`.td-tile[data-count="${k}"] b`);
      await expect(page.locator('.td-tile span')).toHaveText([
        'Needs you',
        'Running now',
        'Got done',
        'Maybe stuck',
        "Today's spend",
      ]);
      await expect(tile('stuck')).toHaveText('1');
      await expect(tile('done')).toHaveText('5');
      await expect(tile('spend')).toHaveText(/^\$\d+\.\d\d$/);

      // Needs you: an approval, a failed CI and the stuck task, each with one "Take a look"
      const needs = page.locator('[data-sect="needs"]');
      await expect(needs.locator('.td-row[data-kind="approval"]').first()).toContainText('wants to run');
      await expect(needs.locator('.td-row[data-kind="approval"] code').first()).not.toBeEmpty();
      await expect(needs.locator('.td-row[data-kind="ci_failed"]')).toContainText("'s PR #3150: lint, unit failed");
      await expect(needs.locator('.td-row[data-kind="stuck"]')).toContainText('is In progress but quiet for 42 min');
      await expect(tile('needs')).toHaveText(String((await needs.locator('.td-row').count()) - 1)); // stuck has its own number
      await expect(needs.locator('.td-row .td-r').filter({ hasText: 'Take a look' })).toHaveCount(await needs.locator('.td-row').count());

      // Done: three rows, "2 more" shows the rest
      const done = page.locator('[data-sect="done"]');
      await expect(done.locator('.td-row')).toHaveCount(3);
      await expect(done.locator('.td-row').first()).toContainText('Local agent dashboard · PR #12');
      await expect(done.locator('.td-row .td-st')).toHaveText(['Merged', 'Done', 'In review']);
      await done.getByRole('button', { name: '2 more' }).click();
      await expect(done.locator('.td-row')).toHaveCount(5);

      // Running: at least one agent, never the stuck task; spend: one bar per hour and the split
      const running = page.locator('[data-sect="running"]');
      await expect(running.locator('.td-row').first()).toBeVisible();
      await expect(running.locator('.td-row .td-st svg.agent-logo').first()).toBeVisible();
      await expect(running).not.toContainText('Assistant falls back');
      await expect(page.locator('[data-sect="spend"] .td-bars i')).toHaveCount(24);
      await expect(page.locator('[data-sect="spend"] .td-by')).toContainText(/Opus \$\d+\.\d\d · Codex \$\d+\.\d\d · Gemini/);

      await page.waitForTimeout(200);
      await page.screenshot({ path: info.outputPath(`today-${skin}-${width}.png`) });
      if (width === 390) await noOverflow(page);
      expect(errors, 'no console errors').toEqual([]);
    });
  }

  test(`today: "Take a look" opens the task panel on the board · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, skin, '/today');
    await page.evaluate(() => ((window as unknown as { __stay: number }).__stay = 1));
    await page.locator('[data-sect="needs"] .td-row[data-kind="stuck"] .td-r').getByText('Take a look').click();
    await expect(page).toHaveURL(new RegExp(`/\\?issue=${STUCK}`));
    await expect(page.locator('.panel h2')).toContainText('Assistant falls back');
    expect(await page.evaluate(() => (window as unknown as { __stay?: number }).__stay)).toBe(1); // no reload
  });

  test(`board card of a stuck task says "Maybe stuck · 42 min" · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, skin, '/');
    const card = page.locator(`.card[data-issue="${STUCK}"]`);
    await card.scrollIntoViewIfNeeded();
    const mark = card.locator('.stuck');
    await expect(mark).toHaveText('Maybe stuck · 42 min');
    await expect(page.locator('.card .stuck')).toHaveCount(1); // only that task
    // red, inside the card and not cut short, on its own line above the meta row
    const box = await card.boundingBox();
    const m = await mark.boundingBox();
    expect(m!.x + m!.width).toBeLessThanOrEqual(box!.x + box!.width);
    expect(await mark.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(m!.y + m!.height).toBeLessThanOrEqual((await card.locator('.meta').boundingBox())!.y + 1);
    const [color, red] = await mark.evaluate((el) => {
      const probe = document.createElement('i');
      probe.style.color = 'var(--red)';
      el.appendChild(probe);
      const out = [getComputedStyle(el).color, getComputedStyle(probe).color];
      probe.remove();
      return out;
    });
    expect(color).toBe(red);
    const key = card.locator('.meta .k');
    expect(await key.evaluate((k) => k.scrollWidth <= k.clientWidth + 1)).toBe(true);
  });

  for (const width of [1440, 390] as const) {
    test(`PRs & CI · ${skin} · ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const errors = await open(page, skin, '/prs');
      await expect(page.locator('.td-sect').first()).toBeVisible();
      await expect(page.locator('.td-h')).toHaveText([
        'Needs you · 3',
        'Still open · 3',
        'Merged in the last 7 days · 6',
      ]);
      await expect(page.locator('.crumb')).toHaveCount(0);

      // Needs you: the failed one first with its checks and "View log"; then the ones that wait for a review
      const needs = page.locator('[data-sect="needs"] .td-row');
      await expect(needs.locator('.td-st')).toHaveText(['CI failed', 'Needs review', 'Needs review']);
      await expect(needs.first().locator('.td-t')).toHaveText(/^backend #3150 · /);
      await expect(needs.first().locator('.td-m')).toHaveText('ACME-1949 · lint, unit 2 failed · 12 passed · Sonnet');
      const log = needs.first().locator('.td-r > *');
      await expect(log).toHaveText('View log');
      expect(await linkOf(log)).toEqual(['https://github.com/acme/acme-backend/actions/runs/1', '_blank']);
      await expect(needs.nth(1).locator('.td-m')).toContainText('CI passed · +412 −88 · Opus');
      await expect(needs.nth(1).locator('.td-r')).toHaveText('Review');

      // Open: checks running and the draft show when they last changed; the approved one has "Merge…" (GitHub)
      const open_ = page.locator('[data-sect="open"] .td-row');
      await expect(open_.locator('.td-st')).toHaveText(['CI running', 'Draft', 'Mergeable']);
      await expect(open_.first().locator('.td-m')).toContainText('7/9 passed, 2 running · Fable');
      await expect(open_.first().locator('.td-r')).toHaveText('12 min ago');
      await expect(open_.nth(1).locator('.td-m')).toContainText('Draft · Sonnet');
      const merge = open_.nth(2).locator('.td-r > *');
      await expect(merge).toHaveText('Merge…');
      expect(await linkOf(merge)).toEqual(['https://github.com/acme/acme-data/pull/4', '_blank']);

      // Merged: two rows, the rest behind "4 more"
      const merged = page.locator('[data-sect="merged"]');
      await expect(merged.locator('.td-row')).toHaveCount(2);
      await expect(merged.locator('.td-row .td-st')).toHaveText(['Merged', 'Merged']);
      await expect(merged.locator('.td-row').first().locator('.td-r')).toHaveText('2 h ago');
      await page.waitForTimeout(200);
      await page.screenshot({ path: info.outputPath(`prs-${skin}-${width}.png`) });
      await merged.getByRole('button', { name: '4 more' }).click();
      await expect(merged.locator('.td-row')).toHaveCount(6);
      if (width === 390) await noOverflow(page);

      // the task ID opens the task; the row never shows the task's own title
      await expect(needs.nth(1)).not.toContainText('EUR orders turn into USD');
      await needs.nth(1).locator('.td-m a').click();
      await expect(page).toHaveURL(/\/\?issue=i_shop033/);
      expect(errors, 'no console errors').toEqual([]);
    });
  }
}

// "Mark all as seen" changes the mock for everyone, so it runs on the second mock (the one e2e/lang.spec.ts switches
// between languages: nothing below reads a word) and puts the mock back when it is done.
test.describe('mark all as seen', () => {
  test.describe.configure({ mode: 'serial' });
  const EN = `http://127.0.0.1:${EN_PORT}`;
  const reset = (page: Page) =>
    page.request.post(`${EN}/api/v2/_mock/today-reset`, { headers: { 'X-Agent-Hub': '1' }, data: {} });

  for (const skin of SKINS) {
    test(`moves the time the page counts from and reads every notification · ${skin}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await reset(page);
      try {
        await open(page, skin, '/today', EN);
        await expect(page.locator('.td[data-today="ready"]')).toBeVisible();
        const done = page.locator('[data-sect="done"] .td-row');
        await expect(done).toHaveCount(3);
        // the bell's tooltip carries the unread count ("Notifications, 3 unread"), whatever the language
        const bell = page.locator('#bellbtn');
        await expect(bell).toHaveAttribute('title', /\d/);
        const before = (await page.locator('.td-since').textContent()) ?? '';
        const unread = async () =>
          ((await (await page.request.get(`${EN}/api/v2/board`)).json()) as { events: { seen: boolean }[] }).events.filter(
            (e) => !e.seen,
          ).length;
        expect(await unread()).toBeGreaterThan(0);
        // opening the page did not move anything
        const first = (await (await page.request.get(`${EN}/api/v2/today`)).json()) as { seen_at: number };
        await page.locator('.td-top .td-act > *').click();
        await expect(done).toHaveCount(0);
        await expect(page.locator('.td-tile[data-count="done"] b')).toHaveText('0');
        await expect(page.locator('.td-since')).not.toHaveText(before);
        const after = (await (await page.request.get(`${EN}/api/v2/today`)).json()) as { seen_at: number };
        expect(after.seen_at).toBeGreaterThan(first.seen_at);
        expect(await unread()).toBe(0);
        await expect(bell).not.toHaveAttribute('title', /\d/);
        // what still needs the user stays: it is not history
        await expect(page.locator('[data-sect="needs"] .td-row[data-kind="stuck"]')).toBeVisible();
      } finally {
        await reset(page);
      }
    });
  }
});
