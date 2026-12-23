import { expect, type Page, test } from './fixtures';

// Split a requirement into tasks (docs/api-v3.md § R): ask, change the plan, start it, a task that stopped.
const REQ = '/project?id=p_orders';
const put = (page: Page, state: string) =>
  page.request.post('/api/v2/_mock/plan', { headers: { 'X-Agent-Hub': '1' }, data: { project_id: 'p_orders', state } });
const button = (page: Page, name: string) =>
  page.locator('button, md-outlined-button, md-filled-button, md-filled-tonal-button, md-text-button').filter({ hasText: name }).last();
const task = (page: Page, id: string) => page.locator(`[data-plan-task="${id}"]`);

for (const skin of ['material3', 'board-v2']) {
  test(`ask, change, start (${skin})`, async ({ page }) => {
    await page.goto(`${REQ}&skin=${skin}`);
    await button(page, 'Split into tasks').click();
    await page.getByRole('button', { name: 'backend', exact: true }).click();
    await button(page, 'Start splitting').click();
    await expect(page.locator('.pl-think')).toContainText('is splitting it');
    await expect(page.locator('.pl-sum')).toContainText('Plan: 5 tasks in 3 batches', { timeout: 10_000 });
    await expect(page.locator('.pl-lines g')).toHaveCount(5);

    // taking one dependency away moves the task into the first batch and its line with it
    await task(page, 't4').click();
    await page.locator('.pl-deps input').first().uncheck();
    await expect(page.locator('.pl-lines g')).toHaveCount(4);
    await expect(page.locator('.pl-col').first().locator('[data-plan-task]')).toHaveCount(2);
    await button(page, 'Remove this task').click();
    await expect(page.locator('.pl-sum')).toContainText('4 tasks');
    await expect(page.locator('.pl-total')).toContainText('At most $8');

    const sent = page.waitForRequest((r) => r.url().endsWith('/start'));
    await button(page, 'Agree and start').click();
    await sent;
    await expect(page.locator('.pl-sum')).toContainText('1/4 done');
    await expect(task(page, 't3')).toContainText('PR #43 is ready');
    await page.reload();
    await expect(task(page, 't4')).toHaveCount(0); // the change was saved before the start
    await task(page, 't3').click();
    await expect(page.locator('.panel')).toContainText('Enter a coupon in the cart');
  });
}

test('a task that stopped says what waits for it and can be skipped', async ({ page }) => {
  await put(page, 'stopped');
  await page.goto(REQ);
  await expect(page.getByRole('alert').first()).toContainText('Its budget is used up');
  await expect(page.getByRole('alert').first()).toContainText('1 later task waits for it');
  await expect(button(page, 'Add $2 and go on')).toBeVisible();
  await button(page, 'Skip it').click();
  await expect(page.locator('.pl-ban')).toHaveCount(0);
  await expect(page.locator('.pl-sum')).toContainText('4/5 done');
});

test('no plan state is wider than the page, on a phone neither', async ({ page }) => {
  for (const width of [390, 700, 1310])
    for (const state of ['splitting', 'failed', 'ready', 'run', 'asks']) {
      await page.setViewportSize({ width, height: 800 });
      await put(page, state);
      await page.goto(REQ);
      await expect(page.locator('.pl-think, .pl-ban, .pl-flow').first()).toBeVisible();
      const over = await page.locator('.reqpage').evaluate((e) => e.scrollWidth - e.clientWidth);
      expect(over, `${state} at ${width}`).toBeLessThanOrEqual(0);
    }
});
