import { expect, type Page, test } from '@playwright/test';

// The live chat (task page Conversation tab): assistant markdown renders as elements, images (a pasted one and a tool's
// image result) are thumbnails that open in a lightbox, the chat goes full screen and back, and a "↓ Latest" button
// appears once the reader scrolls up and brings them back to the bottom.
const SKINS = ['material3', 'board-v2'] as const;
const W = { 'X-Agent-Hub': '1' };

async function open(page: Page, skin: (typeof SKINS)[number]) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1440, height: 900 });
  const r = await page.request.post('/api/v2/runs/r_ip_dash/message', { headers: W, data: { text: 'Go on' } });
  expect(r.ok()).toBe(true);
  await page.goto(`/issue?id=HUB-1&skin=${skin}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  const chat = page.getByTestId('issuepage').getByRole('tabpanel', { name: 'Conversation' }).locator('aside.chat.livechat');
  await expect(chat).toBeVisible();
  return { chat, errors };
}

for (const skin of SKINS) {
  test(`chat: markdown, images and the lightbox · ${skin}`, async ({ page }) => {
    const { chat, errors } = await open(page, skin);
    const md = chat.locator('.msg.a .md', { hasText: 'Root cause' }).first();
    await expect(md.locator('h5')).toHaveText('Root cause');
    await expect(md.locator('strong')).toHaveText('one line');
    await expect(md.locator('em')).toHaveText('two');
    await expect(md.locator('li code').first()).toHaveText('IssueCard.tsx');
    await expect(md.locator('pre.md-code code')).toContainText('-webkit-line-clamp: 2');
    await expect(md.locator('table td').first()).toHaveText('390');
    await expect(md.locator('blockquote')).toContainText('Screenshots are on the progress page.');
    await expect(md).not.toContainText('**');
    // the user's pasted image and the Read tool's image result
    const userImg = chat.locator('.msg.u .chat-img img');
    await expect(userImg).toBeVisible();
    await expect(chat.locator('details + .chat-imgs .chat-img img')).toBeVisible();
    expect((await userImg.boundingBox())!.width).toBeLessThanOrEqual(360);
    await chat.locator('.msg.u .chat-img').click();
    const box = page.locator('.chat-lightbox');
    await expect(box).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test(`chat: full screen and back; ↓ Latest after scrolling up · ${skin}`, async ({ page }) => {
    const { chat, errors } = await open(page, skin);
    await expect(chat.locator('.msg.a .md', { hasText: 'Root cause' }).first()).toBeVisible();
    await chat.locator('[aria-label="Full screen"]').click();
    await expect(chat).toHaveClass(/chat-full/);
    const full = (await chat.boundingBox())!;
    expect(full.x).toBeLessThanOrEqual(1);
    expect(full.width).toBeGreaterThanOrEqual(1439);
    expect(full.height).toBeGreaterThanOrEqual(899);
    await page.keyboard.press('Escape');
    await expect(chat).not.toHaveClass(/chat-full/);
    await chat.locator('[aria-label="Full screen"]').click();
    await chat.locator('[aria-label="Exit full screen (Esc)"]').click();
    await expect(chat).not.toHaveClass(/chat-full/);

    const msgs = chat.locator('.msgs');
    await expect.poll(() => msgs.evaluate((el) => el.scrollHeight > el.clientHeight + 100)).toBe(true);
    await msgs.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    });
    const jump = chat.locator('.chat-jump');
    await expect(jump).toBeVisible();
    await expect(jump).toContainText('Latest');
    await jump.click();
    await expect.poll(() => msgs.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(50);
    await expect(jump).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
