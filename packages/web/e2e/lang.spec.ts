import { expect, test } from '@playwright/test';

import { EN_PORT } from '../playwright.config';

// English is the default; the settings page switches the language at once (no reload) and the choice is saved in the
// config (ui.lang), so a reload keeps it. A second mock (--lang en, English fictional data) so the shared Chinese mock
// of the other specs is never switched.
const EN = `http://127.0.0.1:${EN_PORT}`;
test.describe.configure({ mode: 'serial' }); // both skins switch the same mock

for (const skin of ['material3', 'board-v2'] as const) {
  test(`English by default; settings switches to Chinese and back · ${skin}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${EN}/?skin=${skin}`);
    const nav = page.locator('#side .s3-nav');
    await expect(nav.getByText('Board', { exact: true })).toBeVisible();
    await expect(nav.getByText('Unsorted', { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    await page.goto(`${EN}/settings?skin=${skin}`);
    const lang = page.getByRole('group', { name: 'Language' });
    await expect(lang.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => ((window as unknown as { __stay: number }).__stay = 1));
    await lang.getByRole('button', { name: '中文' }).click();
    await expect(page.getByRole('heading', { name: '设置' })).toBeVisible();
    await expect(page.locator('#side .s3-nav').getByText('看板', { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    expect(await page.evaluate(() => (window as unknown as { __stay?: number }).__stay)).toBe(1); // no reload

    await page.reload();
    await expect(page.locator('#side .s3-nav').getByText('看板', { exact: true })).toBeVisible();
    await page.getByRole('group', { name: '语言' }).getByRole('button', { name: 'English' }).click();
    await expect(page.locator('#side .s3-nav').getByText('Board', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    expect(errors).toEqual([]);
  });
}
