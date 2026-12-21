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
    await fill(page, skin, '.cbox', `${skin}：这里要加测试`);
    await btn(page, skin, '保存评论').first().click();
    await expect(page.locator('.cmt', { hasText: `${skin}：这里要加测试` })).toBeVisible();
    await expect(
      page.locator('.cmt', { hasText: `${skin}：这里要加测试` }).locator('.who'),
    ).toContainText('未发送');
    await btn(page, skin, /发送评审（\d+ 条）/)
      .first()
      .click();
    const dialog =
      skin === 'material3'
        ? page.locator('md-dialog[open]')
        : page.getByRole('dialog', { name: '发送评审意见' });
    await expect(dialog).toBeVisible();
    await btn(page, skin, '发给 agent').first().click();
    await expect(page.locator('.toast').last()).toContainText(/已发给 agent（\d+ 条意见）/);
    await expect(
      page.locator('.cmt', { hasText: `${skin}：这里要加测试` }).locator('.who'),
    ).toContainText('已发送');
    expect(errors).toEqual([]);
  });

  test(`git: merge stays off with the rule; draft PR then its comments · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, `/worktrees/view?wid=${WID}&tab=git`);
    const merge = btn(page, skin, '合并').first();
    if (skin === 'material3') await expect(merge).toHaveAttribute('disabled', '');
    else await expect(merge).toBeDisabled();
    await expect(merge).toHaveAttribute('title', '按你的规矩不合并 PR');
    await expect(page.locator('.gact .why')).toContainText('合并：按你的规矩不合并 PR');
    if (skin === 'board-v2') {
      await btn(page, skin, '建草稿 PR').click();
      await btn(page, skin, '推送并建草稿 PR').click();
      await expect(page.locator('.toast').last()).toContainText('已建草稿 PR #41');
    }
    await expect(page.locator('.prc').first()).toContainText('停止按钮在 queued 状态也应该能点');
    await expect(btn(page, skin, '更新 PR').first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`chat: a dispatched run's own conversation, live, and a message queued into it · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // the mock's run may have finished during earlier specs: a message keeps it working (queued when it still is)
    const kick = await page.request.post('/api/v2/runs/r_hub12a/message', {
      headers: { 'X-Agent-Hub': '1' },
      data: { text: '继续' },
    });
    expect(kick.ok()).toBe(true);
    const errors = await open(page, skin, `/worktrees/view?wid=${WID}&tab=chat`);
    const pane = page.locator('aside.chat.livechat');
    await expect(pane).toBeVisible();
    await expect(pane.locator('.msg.sys').first()).toContainText('派发 · Claude Opus 5.5');
    await expect(pane.locator('details.tool summary', { hasText: 'IssueCard' }).first()).toBeVisible();
    await expect(pane.locator('.msg.u').first()).toContainText('顺便把列表页也一起改了');
    // events keep arriving while the run works (no reload)
    await expect(pane.locator('.msg.a', { hasText: '测试通过了' }).first()).toBeVisible({ timeout: 15000 });
    await expect(pane.locator('.livestat .doing')).toHaveText(/正在运行 \S+|正在思考/);
    await expect(pane.locator('.livestat')).toContainText(/\d+ 分 \d+ 秒/);
    // an existing conversation has no model / permission / budget choice
    await expect(pane.locator('.cfg select, .cfg md-outlined-select, .cfg input')).toHaveCount(0);
    await fill(page, skin, 'aside.chat.livechat .composer', '顺便补一下测试');
    await (skin === 'material3'
      ? pane.locator('.composer md-filled-icon-button')
      : pane.getByRole('button', { name: '排队发送' })
    ).click();
    await expect(page.locator('.toast').last()).toContainText('已排队');
    expect(errors).toEqual([]);
  });

  test(`chat: 新开会话 from a Desktop session, a copy with streamed text and a tool call · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, `/worktrees/view?wid=w_hub12&tab=chat`);
    await expect(page.locator('aside.chat.livechat')).toBeVisible();
    await btn(page, skin, '新开会话').first().click();
    await expect(page.locator('.chat-new')).toBeVisible();
    await fill(page, skin, '.composer', '把 store 拆成 store/board.py 和 store/runs.py');
    if (skin === 'material3') await page.locator('.composer md-filled-icon-button').click();
    else await page.getByRole('button', { name: '开始对话' }).click();
    // a fork starts with the copied conversation (read back from the session file), then the new message
    await expect(page.locator('.msg.u').first()).toContainText('（复制过来的对话）');
    await expect(page.locator('.msg.u').last()).toContainText(
      '把 store 拆成 store/board.py 和 store/runs.py',
    );
    await expect(page.locator('.msg.a').nth(1)).toHaveText(
      '先看现在的 store.py 有哪些表和调用方。',
    );
    const tool = page.locator('details.tool').first();
    await expect(tool.locator('summary')).toContainText('rg -n "from .store import" agent_hub');
    await tool.locator('summary').click();
    await expect(tool.locator('pre')).toContainText('agent_hub/board.py:12');
    await expect(page.locator('.msg.a').last()).toHaveText('两个文件拆好了，import 都改到新位置。');
    await expect(page.locator('.result')).toContainText('这一轮完成');
    await expect(page.locator('.chat .cost')).toContainText('已花 $0.01');
    expect(errors).toEqual([]);
  });

  test(`settings: switch and profile save; locked fields read-only · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, '/settings');
    await expect(page.locator('.settings h2').first()).toContainText('外观');
    await page.getByRole('switch', { name: '提示音' }).click(); // md-switch moves aria-label inside; the role stays
    await expect(page.locator('.toast').last()).toContainText(/提示音：已(打开|关闭)/);
    await btn(page, skin, '编辑').first().click();
    const dlg =
      skin === 'material3'
        ? page.locator('md-dialog[open]')
        : page.getByRole('dialog', { name: '编辑档位 · opus' });
    await expect(dlg.locator('.lockv')).toHaveCount(2);
    await expect(dlg.locator('.lockv').first()).toContainText('--add-dir ../shared');
    await expect(dlg.locator('.lockv').first().locator('input')).toHaveCount(0);
    await btn(page, skin, '保存').last().click();
    await expect(page.locator('.toast').last()).toContainText('档位 opus 已保存');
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
    await btn(page, skin, '清理孤儿…').first().click();
    const dlg =
      skin === 'material3'
        ? page.locator('md-dialog[open]')
        : page.getByRole('dialog', { name: '清理孤儿 worktree · 预演' });
    await expect(dlg.locator('.dry .it')).toHaveCount(2);
    await expect(dlg).toContainText('预演结果');
    if (skin === 'board-v2') {
      await btn(page, skin, '取消').last().click();
      await expect(page.locator('.wtr.orph')).toHaveCount(2);
    } else {
      await btn(page, skin, '确认删除 2 个').first().click();
      await expect(page.locator('.toast').last()).toContainText('删掉了 2 个孤儿 worktree');
      await expect(page.locator('.wtr.orph')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  }
});
