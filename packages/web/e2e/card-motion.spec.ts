import { expect, type Page, test } from '@playwright/test';

import { EN_PORT } from '../playwright.config';

// A card that changes column by itself (the next poll moves it) animates there (FLIP, class flip-move while it
// runs); a card the user moves does not. Runs on the English mock (EN_PORT) so its new cards do not shift the
// shared board of the other specs.
const W = { 'X-Agent-Hub': '1' };
test.use({ baseURL: `http://127.0.0.1:${EN_PORT}` });
test.describe.configure({ mode: 'serial' });

async function newIssue(page: Page, title: string) {
  const r = await page.request.post('/api/v2/issues', {
    headers: { ...W, Origin: `http://127.0.0.1:${EN_PORT}` },
    data: { title, then: 'todo', repo: 'agent-hub' },
  });
  expect(r.ok()).toBeTruthy();
  return ((await r.json()) as { issue_id: string }).issue_id;
}

async function watchFlips(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __flips: string[] };
    w.__flips = [];
    new MutationObserver((ms) => {
      for (const m of ms) {
        const el = m.target as HTMLElement;
        if (el.classList?.contains('flip-move') && el.dataset.issue) w.__flips.push(el.dataset.issue);
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
  });
}
const flips = (page: Page) => page.evaluate(() => (window as unknown as { __flips: string[] }).__flips);

for (const skin of ['material3', 'board-v2'] as const) {
  test(`a card moved by a refresh animates; a card the user moves does not · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const theirs = await newIssue(page, `motion theirs ${skin} ${Date.now()}`);
    const mine = await newIssue(page, `motion mine ${skin} ${Date.now()}`);
    await page.goto(`/?skin=${skin}`);
    const card = (id: string) => page.locator(`.card[data-issue="${id}"]`);
    await expect(card(theirs)).toBeVisible();
    await expect(card(mine)).toBeVisible();
    await watchFlips(page);

    // moved elsewhere: shows up in In progress on the next poll, animated
    const r = await page.request.post('/api/v2/_mock/move', {
      headers: { ...W, Origin: `http://127.0.0.1:${EN_PORT}` },
      data: { id: theirs, column: 'running' },
    });
    expect(r.ok()).toBe(true);
    await expect(page.locator(`[data-col="running"] .card[data-issue="${theirs}"]`)).toBeVisible({ timeout: 12000 });
    await expect.poll(() => flips(page)).toContain(theirs);

    // moved by the user (keyboard; the drop and the "Move to" menu take the same path): no animation
    await page.waitForTimeout(400); // let the first move's animations settle, then watch only the user's move
    await page.evaluate(() => ((window as unknown as { __flips: string[] }).__flips = []));
    await card(mine).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.locator(`[data-col="attention"] .card[data-issue="${mine}"]`)).toBeVisible();
    await page.waitForTimeout(5500); // the next poll confirms the move (still inside the user-move window)
    expect(await flips(page)).not.toContain(mine);
  });
}
