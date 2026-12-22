// Track J2: workspace tabs (changes, git, processes, preview, chat), settings and worktrees, against the static export
// behind the dev fixture server (scripts/dev/mock_api.py + mock_j2.py). Both skins; 1440 and 390; no console errors;
// no horizontal overflow at 390. The mock keeps state for the whole run, so this file runs in order.
import { expect, type Page, test } from '@playwright/test';

const SKINS = ['board-v2', 'material3'] as const;
type SkinName = (typeof SKINS)[number];
const WID = 'w_r_hub12a';

test.describe.configure({ mode: 'serial' });

async function open(page: Page, skin: SkinName, path: string) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}skin=${skin}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  if (skin === 'material3') {
    await page.waitForFunction(
      () =>
        !!customElements.get('md-filled-button') && !!customElements.get('md-outlined-text-field'),
    );
  }
  return errors;
}

async function noOverflow(page: Page) {
  // once layout settles (Material elements can upgrade a frame late under a loaded run); a lasting overflow fails
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
      message: 'no horizontal overflow',
      timeout: 3000,
    })
    .toBeLessThanOrEqual(0);
}

/** Types into a board-v2 textarea / input or a material3 md-outlined-text-field. */
async function fill(page: Page, skin: SkinName, scope: string, text: string) {
  if (skin === 'material3') {
    const field = page.locator(`${scope} md-outlined-text-field`).first();
    await field.click();
    await field.locator('textarea, input').first().fill(text);
  } else {
    await page.locator(`${scope} textarea, ${scope} input`).first().fill(text);
  }
}

const btn = (page: Page, skin: SkinName, name: string | RegExp) =>
  skin === 'material3'
    ? page
        .locator(
          'md-filled-button, md-outlined-button, md-text-button, md-filled-tonal-button, md-icon-button, md-filled-icon-button',
        )
        .filter({ hasText: name })
    : page.getByRole('button', { name });

for (const skin of SKINS) {
  for (const width of [1440, 390] as const) {
    test(`workspace tabs render · ${skin} · ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const errors = await open(page, skin, `/worktrees/view?wid=${WID}&tab=changes`);
      await expect(page.locator('.title h1')).toHaveText('hub/hub-12-actions');
      await expect(page.locator('.ftree .ft-file')).toHaveCount(4);
      // the first file with unsent comments (the seed one on panel.js), else the first file of the tree
      await expect(page.locator('.dfile-h .p')).toHaveText(/\.(py|js|css)$/);
      await page.screenshot({ path: info.outputPath(`j2-changes-${skin}-${width}.png`) });
      if (width === 390) await noOverflow(page);
      for (const tab of ['git', 'processes', 'preview', 'chat']) {
        await page.goto(`/worktrees/view?wid=${WID}&tab=${tab}&skin=${skin}`);
        const ready = {
          git: '.gitc .brline',
          processes: '.procs .pitem',
          preview: '.pv .pvbar',
          chat: 'aside.chat.inline',
        }[tab]!;
        await expect(page.locator(ready).first()).toBeVisible();
        if (width === 390) await noOverflow(page);
      }
      expect(errors, 'no console errors').toEqual([]);
    });
  }

  test(`changes: line comment, then send review to the run · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, `/worktrees/view?wid=${WID}&tab=changes`);
    await page.locator('.ft-file', { hasText: 'panel.js' }).click();
    await expect(page.locator('.dfile-h .p')).toHaveText('web/js/views/panel.js');
    // the added line "  }));" (new line 47)
    const row = page
      .locator('.dtab tr.add')
      .filter({ has: page.locator('td.code', { hasText: /^\s*\}\)\);$/ }) })
      .first();
    await row.locator('td.ln').nth(1).click();
    await expect(row).toHaveClass(/sel/);
    await fill(page, skin, '.cbox', `${skin}: add a test here`);
    await btn(page, skin, 'Save comment').first().click();
    await expect(page.locator('.cmt', { hasText: `${skin}: add a test here` })).toBeVisible();
    await expect(
      page.locator('.cmt', { hasText: `${skin}: add a test here` }).locator('.who'),
    ).toContainText('not sent');
    await btn(page, skin, /Send review \(\d+\)/)
      .first()
      .click();
    const dialog =
      skin === 'material3'
        ? page.locator('md-dialog[open]')
        : page.getByRole('dialog', { name: 'Send review comments' });
    await expect(dialog).toBeVisible();
    await btn(page, skin, 'Send to the agent').first().click();
    await expect(page.locator('.toast').last()).toContainText(/Sent \d+ comments to the agent/);
    await expect(
      page.locator('.cmt', { hasText: `${skin}: add a test here` }).locator('.who'),
    ).toContainText('sent');
    expect(errors).toEqual([]);
  });

  test(`git: merge stays off with the rule; draft PR then its comments · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, `/worktrees/view?wid=${WID}&tab=git`);
    const merge = btn(page, skin, 'Merge').first();
    if (skin === 'material3') await expect(merge).toHaveAttribute('disabled', '');
    else await expect(merge).toBeDisabled();
    await expect(merge).toHaveAttribute('title', 'By your rules, PRs are not merged');
    await expect(page.locator('.gact .why')).toContainText(
      'Merge: By your rules, PRs are not merged',
    );
    if (skin === 'board-v2') {
      await btn(page, skin, 'Create draft PR').click();
      await btn(page, skin, 'Push and create PR').click();
      await expect(page.locator('.toast').last()).toContainText('Draft PR #41 created');
    }
    await expect(page.locator('.prc').first()).toContainText(
      'The Stop button should also work while queued',
    );
    await expect(btn(page, skin, 'Update PR').first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`chat: a dispatched run's own conversation, live, and a message queued into it · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // the mock's run may have finished during earlier specs: a message keeps it working (queued when it still is)
    const kick = await page.request.post('/api/v2/runs/r_hub12a/message', {
      headers: { 'X-Agent-Hub': '1' },
      data: { text: 'Go on' },
    });
    expect(kick.ok()).toBe(true);
    const errors = await open(page, skin, `/worktrees/view?wid=${WID}&tab=chat`);
    const pane = page.locator('aside.chat.livechat');
    await expect(pane).toBeVisible();
    await expect(pane.locator('.msg.sys').first()).toContainText('Dispatch · Claude Opus 5.5');
    await expect(
      pane.locator('details.tool summary', { hasText: 'IssueCard' }).first(),
    ).toBeVisible();
    await expect(pane.locator('.msg.u').first()).toContainText(
      'change the list page too while you are at it',
    );
    // events keep arriving while the run works (no reload)
    await expect(
      pane.locator('details.tool summary', { hasText: 'vitest run src/views' }).first(),
    ).toBeVisible({ timeout: 15000 });
    await expect(pane.locator('.livestat .doing')).toHaveText(/Running \S+|Thinking/);
    await expect(pane.locator('.livestat')).toContainText(/\d+ min \d+ s/);
    // an existing conversation has no model / permission / budget choice
    await expect(pane.locator('.cfg select, .cfg md-outlined-select, .cfg input')).toHaveCount(0);
    await fill(page, skin, 'aside.chat.livechat .composer', 'Add the tests while at it');
    await (
      skin === 'material3'
        ? pane.locator('.composer md-filled-icon-button')
        : pane.getByRole('button', { name: 'Queue' })
    ).click();
    await expect(page.locator('.toast').last()).toContainText('Queued');
    expect(errors).toEqual([]);
  });

  test(`chat: New session from a Desktop session, a copy with streamed text and a tool call · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, `/worktrees/view?wid=w_hub12&tab=chat`);
    await expect(page.locator('aside.chat.livechat')).toBeVisible();
    await btn(page, skin, 'New session').first().click();
    await expect(page.locator('.chat-new')).toBeVisible();
    await fill(page, skin, '.composer', 'Split store into store/board.py and store/runs.py');
    if (skin === 'material3') await page.locator('.composer md-filled-icon-button').click();
    else await page.getByRole('button', { name: 'Start chat' }).click();
    // a fork starts with the copied conversation (read back from the session file), then the new message
    await expect(page.locator('.msg.u')).toHaveCount(2);
    await expect(page.locator('.msg.u').first()).not.toContainText(
      'Split store into store/board.py',
    );
    await expect(page.locator('.msg.u').last()).toContainText(
      'Split store into store/board.py and store/runs.py',
    );
    // the streamed replies come from the mock (scripts/dev/mock_j2.py); only their code words are checked
    await expect(page.locator('.msg.a').nth(1)).toContainText('store.py');
    const tool = page.locator('details.tool').first();
    await expect(tool.locator('summary')).toContainText('rg -n "from .store import" agent_hub');
    await tool.locator('summary').click();
    await expect(tool.locator('pre')).toContainText('agent_hub/board.py:12');
    await expect(page.locator('.result')).toContainText('This turn finished');
    await expect(page.locator('.msg.a').last()).not.toBeEmpty();
    await expect(page.locator('.chat .cost')).toContainText('Spent $0.01');
    expect(errors).toEqual([]);
  });

  test(`settings: switch and profile save; locked fields read-only · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, '/settings');
    await expect(page.locator('.settings h2').first()).toContainText('Appearance');
    await page.getByRole('switch', { name: 'Sound' }).click(); // md-switch moves aria-label inside; the role stays
    await expect(page.locator('.toast').last()).toContainText(/Sound: now (on|off)/);
    await btn(page, skin, /^\s*Edit\s*$/) // not the section list's "Editor and terminal"
      .first()
      .click();
    const dlg =
      skin === 'material3'
        ? page.locator('md-dialog[open]')
        : page.getByRole('dialog', { name: 'Edit profile · opus' });
    await expect(dlg.locator('.lockv')).toHaveCount(2);
    await expect(dlg.locator('.lockv').first()).toContainText('--add-dir ../shared');
    await expect(dlg.locator('.lockv').first().locator('input')).toHaveCount(0);
    await btn(page, skin, 'Save').last().click();
    await expect(page.locator('.toast').last()).toContainText('Profile opus saved');
    expect(errors).toEqual([]);
  });

  test(`settings and worktrees render · ${skin} · 390`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const errors = await open(page, skin, '/settings');
    await expect(page.locator('.settings section').nth(2)).toBeVisible();
    await noOverflow(page);
    await page.goto(`/worktrees?skin=${skin}`);
    await expect(page.locator('.wtr').nth(1)).toBeVisible();
    await noOverflow(page);
    expect(errors).toEqual([]);
  });
}

test('worktrees: clean-up shows a dry run first; cancel keeps everything, confirm removes the orphans', async ({
  page,
}) => {
  for (const skin of SKINS) {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, '/worktrees');
    await expect(page.locator('.wtr.orph')).toHaveCount(2);
    await btn(page, skin, 'Clean up orphans…').first().click();
    const dlg =
      skin === 'material3'
        ? page.locator('md-dialog[open]')
        : page.getByRole('dialog', { name: 'Clean up orphan worktrees · dry run' });
    await expect(dlg.locator('.dry .it')).toHaveCount(2);
    await expect(dlg).toContainText('Dry run: 2 will be deleted');
    if (skin === 'board-v2') {
      await btn(page, skin, 'Cancel').last().click();
      await expect(page.locator('.wtr.orph')).toHaveCount(2);
    } else {
      await btn(page, skin, 'Delete 2').first().click();
      await expect(page.locator('.toast').last()).toContainText('Deleted 2 orphan worktrees');
      await expect(page.locator('.wtr.orph')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  }
});
