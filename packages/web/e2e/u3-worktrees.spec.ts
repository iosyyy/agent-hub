// The worktrees page (design U3) against the static export behind the dev fixture server (scripts/dev/mock_j2.py has
// one row per maker and state). Both skins; 1440 and 390; no console errors; no horizontal overflow at 390.
// The mock keeps state for the whole run, so this file runs in order and the removal comes last.
import { expect, type Page, test } from './fixtures';

const SKINS = ['board-v2', 'material3'] as const;
type SkinName = (typeof SKINS)[number];

test.describe.configure({ mode: 'serial' });

async function open(page: Page, skin: SkinName) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`/worktrees?skin=${skin}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  if (skin === 'material3') {
    await page.waitForFunction(
      () => !!customElements.get('md-filled-button') && !!customElements.get('md-filter-chip'),
    );
  }
  await expect(page.locator('.wt-row:not(.hd)').first()).toBeVisible();
  return errors;
}

async function noOverflow(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
      message: 'no horizontal overflow',
      timeout: 3000,
    })
    .toBeLessThanOrEqual(0);
}

const btn = (page: Page, skin: SkinName, name: string | RegExp) =>
  skin === 'material3'
    ? page.locator('md-filled-button, md-outlined-button, md-text-button').filter({ hasText: name })
    : page.getByRole('button', { name });

const chip = (page: Page, skin: SkinName, name: RegExp) =>
  skin === 'material3'
    ? page.locator('md-filter-chip').filter({ has: page.getByRole('button', { name }) })
    : page.getByRole('button', { name });

const row = (page: Page, name: string) =>
  page.locator('.wt-row:not(.hd)').filter({ hasText: name });

for (const skin of SKINS) {
  for (const width of [1440, 390] as const) {
    test(`worktrees list · ${skin} · ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const errors = await open(page, skin);
      await expect(page.locator('.wt-head h1')).toHaveText('Worktree');
      await expect(page.locator('.stats-c')).toHaveCount(4);
      await expect(page.locator('.stats-c').first()).toContainText(/^Can clean up[\d.]+ GB\d+ worktrees$/);
      // disk use by last use: a band filters the list, a second click clears it
      await expect(page.locator('.wt-age')).toHaveCount(4);
      const rows = await page.locator('.wt-row:not(.hd)').count();
      await page.locator('.wt-agel').last().click();
      expect(await page.locator('.wt-row:not(.hd)').count()).toBeLessThan(rows);
      await page.locator('.wt-agel').last().click();
      await expect(page.locator('.wt-row:not(.hd)')).toHaveCount(rows);
      // who made it · task, size and state, for every maker
      await expect(row(page, 'welcome-fix')).toContainText('Claude · ACME-47');
      await expect(row(page, 'welcome-fix')).toContainText('2.4 GB');
      await expect(row(page, 'welcome-fix')).toContainText('Has uncommitted changes');
      await expect(row(page, 'task_one')).toContainText('Antigravity · ACME-84');
      await expect(row(page, 'r1-board')).toContainText('In use');
      await expect(row(page, 'ab12/acme-h5')).toContainText('Codex');
      await expect(row(page, 'ab12/acme-h5')).toContainText('Has unpushed commits');
      await expect(row(page, 'scratch-idea')).toContainText('Under 7 days');
      await expect(row(page, 'hub-be3150')).toContainText('Agent Hub · ACME-3150');
      await expect(row(page, 'hub-be3150')).toContainText('Task open');
      // Clean up only where it can be cleaned up
      await expect(row(page, 'welcome-fix').getByText('Clean up', { exact: true })).toHaveCount(0);
      await expect(row(page, 'r1-board').getByText('Clean up', { exact: true })).toHaveCount(0);
      await expect(row(page, 'old-spike').getByText('Clean up', { exact: true })).toHaveCount(1);
      await noOverflow(page);
      // filter chips
      await chip(page, skin, /^In use \d+$/).click();
      await expect(row(page, 'welcome-fix')).toHaveCount(0);
      await expect(row(page, 'r1-board')).toHaveCount(1);
      await chip(page, skin, /^Has uncommitted changes \d+$/).click();
      await expect(page.locator('.wt-row:not(.hd)')).toHaveCount(1);
      await chip(page, skin, /^All \d+$/).click();
      await expect(row(page, 'r1-board')).toHaveCount(1);
      await noOverflow(page);
      expect(errors).toEqual([]);
    });
  }

  test(`worktrees open menu · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin);
    await row(page, 'welcome-fix').getByText('Open', { exact: true }).click();
    const item =
      skin === 'material3'
        ? row(page, 'welcome-fix').locator('md-menu-item').filter({ hasText: 'Terminal' })
        : page.getByRole('menuitem', { name: 'Terminal' });
    await item.click();
    await expect(page.locator('.toast').last()).toContainText('welcome-fix');
    expect(errors).toEqual([]);
  });
}

test('worktrees clean-up: keyboard select, dry run first; cancel keeps everything, confirm removes', async ({
  page,
}) => {
  for (const skin of SKINS) {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin);
    await expect(btn(page, skin, 'Clean up selected…').first()).toHaveAttribute('disabled', '');
    await page.getByRole('checkbox', { name: /quiet-fox-91$/ }).focus();
    await page.keyboard.press('Space'); // the checkbox works from the keyboard
    await page.getByRole('checkbox', { name: /welcome-fix$/ }).check();
    await page.getByRole('checkbox', { name: /hub-task-9d8d$/ }).check();
    await btn(page, skin, 'Clean up selected…').first().click();
    const dlg =
      skin === 'material3'
        ? page.locator('md-dialog[open]')
        : page.getByRole('dialog', { name: 'Clean up worktrees' });
    await expect(dlg.locator('.wt-dry')).toContainText(
      'Dry run: removes 2, frees 1.9 GB. Branches stay',
    );
    await expect(dlg.locator('.wt-sec[aria-label="Made by Agent Hub"] .wt-it')).toHaveCount(1);
    await expect(dlg.locator('.wt-sec[aria-label="Made by other tools"]')).toContainText(
      'quiet-fox-91',
    );
    await expect(dlg.locator('.wt-sec[aria-label="Skipped"]')).toContainText(
      'Has uncommitted changes',
    );
    if (skin === 'board-v2') {
      await btn(page, skin, 'Cancel').last().click();
      await expect(row(page, 'quiet-fox-91')).toHaveCount(1);
      await page.reload();
      await expect(row(page, 'hub-task-9d8d')).toHaveCount(1); // the dry run removed nothing
    } else {
      await btn(page, skin, 'Clean up 2').first().click();
      // only what the dry run listed is sent, so nothing is skipped at this point
      await expect(page.locator('.toast').last()).toHaveText('Removed 2 worktrees, freed 1.9 GB');
      await expect(row(page, 'quiet-fox-91')).toHaveCount(0);
      await expect(row(page, 'hub-task-9d8d')).toHaveCount(0);
      await expect(row(page, 'welcome-fix')).toHaveCount(1);
    }
    expect(errors).toEqual([]);
  }
});
