import { expect, test } from '@playwright/test';

// A Google Antigravity (Gemini) conversation on the board (the mock's i_ag_cart): its card shows the Gemini mark,
// the filter bar has a Gemini chip with the same mark, and the chip filters to the Gemini tasks.
for (const skin of ['material3', 'board-v2'] as const) {
  for (const width of [1440, 390] as const) {
    test(`Antigravity card shows the Gemini logo · ${skin} · ${width}`, async ({ page }) => {
      const errors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/?skin=${skin}`);
      const card = page.locator('.card[data-issue="i_ag_cart"]');
      await card.scrollIntoViewIfNeeded();
      await expect(card).toBeVisible();
      await expect(card.locator('svg.agent-logo[data-vendor="gemini"]')).toBeVisible();
      await expect(card.locator('svg.agent-logo[data-vendor="gemini"] linearGradient')).toHaveCount(1);
      if (width === 1440) {
        const chip = page.locator('.agents .agav', { hasText: 'Gemini' });
        await expect(chip.locator('svg.agent-logo[data-vendor="gemini"]')).toBeVisible();
        await chip.click();
        await expect(page).toHaveURL(/agent=gemini/);
        await expect(page.locator('.card[data-issue="i_ag_cart"]')).toBeVisible();
        await expect(page.locator('.card[data-issue="i_hub12"]')).toHaveCount(0);
        await chip.click();
        await expect(page).not.toHaveURL(/agent=/);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    });
  }
}
