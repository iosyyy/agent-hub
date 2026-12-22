import { expect, test } from '@playwright/test';

// The meta row never pushes the agent avatar out of its card.
for (const skin of ['material3', 'board-v2'] as const) {
  for (const width of [1280, 1440]) {
    test(`card avatars stay inside their cards · ${skin} · ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/?skin=${skin}`);
      await expect(page.locator('.card').first()).toBeVisible();
      const out = await page.evaluate(() =>
        [...document.querySelectorAll('.card')].flatMap((c) => {
          const r = c.getBoundingClientRect();
          return [...c.querySelectorAll('.meta > *')]
            .map((x) => x.getBoundingClientRect())
            .filter((x) => x.width && x.right > r.right - 4)
            .map((x) => `${(c.textContent || '').slice(0, 20)} ${Math.round(x.right - r.right)}px`);
        }),
      );
      expect(out).toEqual([]);
      // The task key (HUB-1) is never cut to "H…"; the sub-task count and progress give way first.
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.card .meta .k')]
          .filter((k) => k.scrollWidth > k.clientWidth + 1)
          .map((k) => k.textContent),
      );
      expect(cut).toEqual([]);
      // A badge (sub-task count, PR number) shows whole or not at all, and it shows on a card with room for it.
      const badges = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.card .meta .metain')].map((x) => {
          const i = x.getBoundingClientRect();
          const o = x.parentElement!.getBoundingClientRect();
          return i.top >= o.bottom - 1 ? 'hidden' : i.right <= o.right + 1 && i.top >= o.top - 1 ? 'whole' : `cut ${x.textContent}`;
        }),
      );
      expect(badges.filter((x) => x.startsWith('cut'))).toEqual([]);
      if (width === 1440) expect(badges).toContain('whole');
    });
  }
}

// The green "running" dot is drawn on top of the vendor logo, not under it or clipped.
for (const skin of ['material3', 'board-v2'] as const) {
  test(`live dot sits on top of the avatar · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/?skin=${skin}`);
    await expect(page.locator('.card').first()).toBeVisible();
    const dots = await page.evaluate(() =>
      [...document.querySelectorAll('.card .av .lv')]
        .filter((d) => { const r = d.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })
        .map((d) => {
        const r = d.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width * 0.75, r.top + r.height * 0.75);
        return top === d;
      }),
    );
    expect(dots.length).toBeGreaterThan(0);
    expect(dots.every(Boolean)).toBe(true);
  });
}

// The panel breadcrumb stays on one line.
for (const skin of ['material3', 'board-v2'] as const) {
  test(`panel breadcrumb is one line · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/?skin=${skin}&issue=i_hub12`);
    const crumb = page.locator('.panel .pcrumb');
    await expect(crumb).toBeVisible();
    // every part on the same line: their vertical centres agree (a wrapped crumb has a second row)
    const centres = await crumb.evaluate((e) => [...e.querySelectorAll('a')].map((a) => { const r = a.getBoundingClientRect(); return r.top + r.height / 2; }));
    expect(Math.max(...centres) - Math.min(...centres)).toBeLessThan(4);
    await expect(crumb.locator('a.pcur')).toBeVisible();
  });
}

// State changes ease in instead of jumping; off under reduced motion.
test('cards ease in; reduced motion turns it off', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?skin=material3');
  await expect(page.locator('.card').first()).toBeVisible();
  const anim = await page.locator('.card').first().evaluate((e) => getComputedStyle(e).animationName);
  expect(anim).toBe('ah-in');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const off = await page.locator('.card').first().evaluate((e) => getComputedStyle(e).animationName);
  expect(off).toBe('none');
});
