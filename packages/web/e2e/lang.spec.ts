import { expect, test } from '@playwright/test';

import { EN_PORT } from '../playwright.config';
import { zh } from '../src/i18n/zh';
import { ZH_NATIVE_NAME } from '../src/i18n/zh-data';

// English is the default; the settings page switches the language at once (no reload) and the choice is saved in the
// config (ui.lang), so a reload keeps it. A second mock (--lang en) so the mock the other specs share is never
// switched. The Chinese text comes from the dictionary.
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
    await lang.getByRole('button', { name: ZH_NATIVE_NAME }).click();
    await expect(page.getByRole('heading', { name: zh['Settings'] })).toBeVisible();
    await expect(page.locator('#side .s3-nav').getByText(zh['Board'], { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    expect(await page.evaluate(() => (window as unknown as { __stay?: number }).__stay)).toBe(1); // no reload

    await page.reload();
    await expect(page.locator('#side .s3-nav').getByText(zh['Board'], { exact: true })).toBeVisible();
    await page.getByRole('group', { name: zh['Language'] }).getByRole('button', { name: 'English' }).click();
    await expect(page.locator('#side .s3-nav').getByText('Board', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    expect(errors).toEqual([]);
  });
}
