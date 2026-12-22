import { expect, test } from '@playwright/test';

// "Only in progress" (in the View menu) keeps the requirement lanes that still have a task in progress (with all their
// tasks, done ones too) and hides the requirements whose tasks are all done. The choice lives in the URL (active=1).
for (const skin of ['material3', 'board-v2'] as const) {
  test(`Only in progress hides finished requirements · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/?skin=${skin}`);
    const lanes = page.locator('.lane');
    await expect(lanes.first()).toBeVisible();
    const before = await lanes.count();

    await page.locator('#viewbtn').click();
    const only = page.getByRole('button', { name: 'Only in progress', exact: true });
    await only.click();
    await expect(page).toHaveURL(/active=1/);
    await expect.poll(() => lanes.count()).toBeLessThan(before);
    // Every lane left has a task in the In progress column.
    const n = await lanes.count();
    expect(n).toBeGreaterThan(0);
    for (let k = 0; k < n; k++) {
      await expect(lanes.nth(k).locator('[data-col="running"] .card').first()).toBeAttached();
    }

    await only.click();
    await expect(page).not.toHaveURL(/active=1/);
    await expect.poll(() => lanes.count()).toBe(before);
  });
}

// The choice is kept in this browser: leaving the board and coming back (a link without ?active) keeps it on.
test('Only in progress survives a page switch', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('#viewbtn').click();
  await page.getByRole('button', { name: 'Only in progress', exact: true }).click();
  await expect(page).toHaveURL(/active=1/);
  await page.locator('#side .s3-nav').getByText('Docs', { exact: true }).click();
  await expect(page).toHaveURL(/\/docs/);
  await page.locator('#side .s3-nav').getByText('Board', { exact: true }).click();
  await expect(page).toHaveURL(/active=1/);
  await expect(page.locator('.fchips .fchip[data-filter="active"]')).toBeVisible();
  await page.locator('#viewbtn').click();
  await expect(page.getByRole('button', { name: 'Only in progress', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('an agent filter survives a page switch and a fresh open of the board', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?skin=board-v2');
  await page.locator('.agents .agav').first().click();
  await expect(page).toHaveURL(/agent=/);
  const agent = new URL(page.url()).searchParams.get('agent')!;
  await page.locator('#side .s3-nav').getByText('Docs', { exact: true }).click();
  await expect(page).toHaveURL(/\/docs/);
  expect(page.url()).not.toContain('agent=');
  await page.locator('#side .s3-nav').getByText('Board', { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`agent=${agent}`));
  await page.goto('/');
  await expect(page).toHaveURL(new RegExp(`agent=${agent}`));
});
