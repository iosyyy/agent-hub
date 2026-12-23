import { expect, type Page, test } from './fixtures';

// Auto rework: the PR card in all six states, its buttons, the board card's badge and the switch of the run dialogs.
const W = { 'X-Agent-Hub': '1', 'Content-Type': 'application/json' };
const button = (page: Page, text: string) => page.locator('.prcard-act').locator('button, a, md-filled-button, md-outlined-button, md-filled-tonal-button').filter({ hasText: text });

async function add(page: Page, state: string) {
  const r = await page.request.post('/api/v2/_mock/rework', { headers: W, data: { state } });
  return ((await r.json()) as { issue_id: string }).issue_id;
}
const run = async (page: Page, id: string) => {
  const b = (await (await page.request.get('/api/v2/board')).json()) as { issues: { id: string; column: string; workspaces: { run: { state: string; rework: { on: boolean; stopped: boolean; rounds: { state: string }[] } } }[] }[] };
  const i = b.issues.find((x) => x.id === id)!;
  return { column: i.column, ...i.workspaces[0]!.run };
};

const STATES = {
  off: { mark: '2 checks failed', rows: ['CI failed: e2e, lint'], act: ['Send it to fix'], badge: 'CI failed', col: 'attention' },
  fix: { mark: 'Checks running', rows: ['CI failed: e2e, lint', 'Round 1: sent to Claude, being fixed'], act: ['Stop it'], badge: 'Rework 1/3', col: 'running' },
  rev: { mark: 'Changes requested', rows: ['Round 1: CI failed, fixed', 'The review left 2 comments', 'Round 2: sent to Claude, being fixed'], act: ['Stop it'], badge: 'Rework 2/3', col: 'running' },
  ok: { mark: 'Can be merged', rows: ['Round 1: CI failed, fixed', 'Round 2: 2 review comments, addressed', 'All checks passed, waiting for you to merge'], act: ['Go to merge'], badge: 'Can be merged', col: 'review' },
  stop: { mark: '1 check failed', rows: ['Round 1: lint, fixed', 'Round 2: e2e still failing', 'Round 3: e2e still failing, waiting for you'], act: ['Write to it', 'Hand over…', 'Try another round'], badge: 'Not fixed in 3 rounds', col: 'attention' },
  desk: { mark: '2 checks failed', rows: ['CI failed: e2e, lint'], act: ['Hand over…', 'Copy the failure'], badge: 'CI failed', col: 'attention' },
};

for (const skin of ['material3', 'board-v2'] as const) {
  test.describe(`auto rework · ${skin}`, () => {
    for (const [state, x] of Object.entries(STATES)) {
      test(`the PR card: ${state}`, async ({ page }) => {
        await page.setViewportSize({ width: 1310, height: 900 });
        const id = await add(page, state);
        await page.goto(`/?skin=${skin}&issue=${id}`);
        const card = page.locator('.prcard');
        await expect(card.locator('.prcard-st')).toHaveText(x.mark);
        const rows = card.locator('.prcard-rows li');
        await expect(rows).toHaveCount(x.rows.length);
        for (const [n, text] of x.rows.entries()) await expect(rows.nth(n)).toContainText(text);
        await expect(card.locator('.prcard-act > *')).toHaveText(x.act);
        expect((await run(page, id)).column).toBe(x.col);
        // the board card: the badge shows whole and stays inside the card
        const badge = page.locator(`.card[data-issue="${id}"] .rwbadge`);
        await expect(badge).toHaveText(x.badge);
        const fit = await badge.evaluate((e) => {
          const [b, c] = [e.getBoundingClientRect(), e.closest('.card')!.getBoundingClientRect()];
          return { inside: b.left >= c.left && b.right <= c.right, cut: e.scrollWidth > e.clientWidth };
        });
        expect(fit).toEqual({ inside: true, cut: false });
        for (const width of [1310, 390]) {
          await page.setViewportSize({ width, height: 844 });
          expect(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
          // the switch and its text do not touch
          const sw = await card.locator('.rwswitch').evaluate((e) => (e.children.length > 1 ? e.children[1]!.getBoundingClientRect().left - e.children[0]!.getBoundingClientRect().right : 11));
          expect(sw).toBeGreaterThan(8);
        }
      });
    }

    test('send it, stop it, try another round', async ({ page }) => {
      const id = await add(page, 'off');
      await page.goto(`/?skin=${skin}&issue=${id}`);
      await button(page, 'Send it to fix').click();
      await expect(page.locator('.prcard-rows li').last()).toContainText('Round 1: sent to Claude, being fixed');
      expect(await run(page, id)).toMatchObject({ column: 'running', state: 'running', rework: { on: false } });
      await button(page, 'Stop it').click();
      await expect.poll(async () => (await run(page, id)).state).toBe('stopped');
      const gaveUp = await add(page, 'stop');
      await page.goto(`/?skin=${skin}&issue=${gaveUp}`);
      await button(page, 'Try another round').click();
      await expect(page.locator('.prcard-rows li').last()).toContainText('Round 4: sent to Claude, being fixed');
      expect((await run(page, gaveUp)).rework).toMatchObject({ on: true, stopped: false });
    });

    test('the switch on the card and in the dispatch dialog', async ({ page }) => {
      const id = await add(page, 'off');
      await page.goto(`/?skin=${skin}&issue=${id}`);
      const sw = page.locator('.prcard .rwswitch').locator('md-switch, button');
      await sw.click();
      await expect.poll(async () => (await run(page, id)).rework.on).toBe(true);
      await expect(page.locator('.prcard .rwswitch small')).toContainText("Paid from this task's budget: $1.30 / $2");
      await page.locator('.panel').getByText('+ Dispatch another').click();
      const dlg = page.locator('.runform');
      await expect(dlg.locator('.rwswitch')).toContainText('up to 3 rounds');
      const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/dispatch'));
      await dlg.locator('.rwswitch').locator('md-switch, button').click();
      await dlg.locator('button, md-filled-button').filter({ hasText: /^\s*Dispatch\s*$/ }).click();
      expect((await sent).postDataJSON()).toMatchObject({ rework: true });
    });
  });
}
