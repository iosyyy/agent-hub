import { expect, test } from '@playwright/test';

// Switching pages swaps only the main area. A marker on window
// survives an in-app navigation and is lost on a reload; the sidebar stays the same DOM node throughout.

for (const skin of ['material3', 'board-v2'] as const) {
  test(`sidebar and in-page links navigate without a reload · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/?skin=${skin}`);
    await expect(page.locator('.card').first()).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { __stay: number }).__stay = 1;
      (document.querySelector('#side') as unknown as { __node: number }).__node = 1;
    });
    const stayed = () =>
      page.evaluate(() => [(window as unknown as { __stay?: number }).__stay, (document.querySelector('#side') as unknown as { __node?: number }).__node]);

    for (const [name, path] of [
      ['Docs', '/docs'],
      ['Unsorted', '/inbox'],
      ['Worktree', '/worktrees'],
      ['Board', '/'],
    ] as const) {
      await page.locator('#side .s3-nav').getByText(name, { exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${path === '/' ? '/(\\?.*)?$' : path}`));
      expect(await stayed()).toEqual([1, 1]);
    }
    // a requirement card and the ⚙ button are links too
    await page.locator('#side .reqc').first().click();
    await expect(page).toHaveURL(/\/project\?id=/);
    await page.goBack(); // the requirement page folds the nav away; the gear is on the board's sidebar
    await page.locator('#side .gear').first().click();
    await expect(page).toHaveURL(/\/settings/);
    expect(await stayed()).toEqual([1, 1]);
  });
}

// The requirement page folds the left nav away (design H1 is full width); ≡ in the top bar opens it over the page.
for (const skin of ['material3', 'board-v2'] as const) {
  test(`requirement page folds the left nav; ≡ opens it · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/?skin=${skin}`);
    await expect(page.locator('#side')).toBeVisible();
    await page.locator('#side .reqc').first().click();
    await expect(page).toHaveURL(/\/project\?id=/);
    await expect(page.locator('#side')).toBeHidden();
    await page.locator('.top .navbtn').first().click();
    await expect(page.locator('#side')).toBeVisible();
    await page.locator('#side .s3-nav').getByText('Board', { exact: true }).click();
    await expect(page).toHaveURL(/\/(\?.*)?$/);
    await expect(page.locator('#side')).toBeVisible();
  });
}
