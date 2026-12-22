import { expect, test } from '@playwright/test';

// A Google Antigravity (Gemini) conversation on the board (the mock's i_ag_cart): its card shows the Gemini mark,
// the filter row has a Gemini avatar with the same mark, and a click on it filters to the Gemini tasks.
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
        const chip = page.locator('.agents .agav[data-agent="gemini"]');
        await expect(chip).toHaveAttribute('title', 'Gemini');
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

// Its two sub-agents (verifier, monitor) are helpers on the same task: one card, not three; the newest sub-agent has
// no model yet and still draws the Gemini logo (from its source); the panel lists both under the conversation.
for (const skin of ['material3', 'board-v2'] as const) {
  test(`Antigravity sub-agents fold into one card and are listed in the panel · ${skin}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/?skin=${skin}`);
    const card = page.locator('.card[data-issue="i_ag_cart"]');
    await card.scrollIntoViewIfNeeded();
    await expect(page.locator('.card[data-issue^="i_ag"]')).toHaveCount(1);
    // the card's agent is the newest sub-agent (live, no model): still the Gemini logo
    const av = card.locator('.av.ag');
    await expect(av).toHaveAttribute('aria-label', 'Antigravity · Conversation "monitor"');
    await expect(av.locator('svg.agent-logo[data-vendor="gemini"]')).toBeVisible();
    await expect(card.locator('.av', { hasText: /^Ge$/ })).toHaveCount(0);
    await page.goto(`/?skin=${skin}&issue=i_ag_cart`);
    const panel = page.locator('.panel');
    await expect(panel.locator('h2')).toHaveText('Cart totals in the checkout');
    const ws = panel.locator('.ws');
    await expect(ws).toHaveCount(3);
    await expect(ws.filter({ hasText: 'verifier · gemini-test-pro' })).toHaveCount(1);
    const monitor = ws.filter({ hasText: 'monitor' });
    await expect(monitor.locator('svg.agent-logo[data-vendor="gemini"]')).toBeVisible();
    await expect(monitor.locator('.sub-of')).toHaveText('↳ Sub-agent of "Cart totals in the checkout"');
    await expect(panel.locator('.ws svg.agent-logo[data-vendor="gemini"]')).toHaveCount(3);
    expect(errors).toEqual([]);
  });
}
