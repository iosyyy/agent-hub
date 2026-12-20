import { expect, type Page, test } from '@playwright/test';

// Design H1 (docs/design-h1.md, artboard design/hierarchy-h1.dc.html): the requirement page (themes tree, crumb with
// the requirement ID, child tasks by category, details), category icons on the board in both skins, the task panel's
// 由 agent 选, ＋ 新建子任务 with a category, and column WIP limits. The mock carries the artboard's sample: HUB-R3
// 「模仿 Jira 看板」(theme 前端) with five tasks (scripts/dev/mock_api.py, H1_PROJECTS / H1_TASKS).

const SKINS = ['material3', 'board-v2'] as const;

async function open(page: Page, skin: string, path: string) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}skin=${skin}`);
  if (skin === 'material3') await page.waitForFunction(() => !!customElements.get('md-menu'));
  return errors;
}

for (const skin of SKINS) {
  test(`requirement page · ${skin}`, async ({ page }) => {
    const errors = await open(page, skin, '/project?id=p_hub-jira');
    const pg = page.getByTestId('reqpage');
    await expect(pg).toBeVisible();
    // left: the space's themes and their requirements, this one selected
    const tree = pg.getByRole('navigation', { name: '主题和需求' });
    await expect(tree.locator('.h1cap')).toHaveText('Agent Hub 的主题和需求');
    await expect(tree.locator('.h1th')).toHaveText([/前端\s*主题/, /协作\s*主题/, /数据\s*主题/]);
    await expect(tree.locator('.h1rq.h1on')).toHaveText('模仿 Jira 看板');
    // centre: crumb 项目 / 主题 / 需求 ID, title, description, the child table by category
    await expect(pg.locator('.rcrumb')).toHaveText('Agent Hub / 前端（主题） / HUB-R3');
    await expect(pg.locator('.rtitle h1')).toHaveText('模仿 Jira 看板');
    await expect(pg.locator('.rdesc')).toContainText('看板、卡片、侧栏和文档空间照 Jira 的交互做');
    const rows = pg.locator('table.rtab tbody tr');
    await expect(rows).toHaveCount(5);
    await expect(rows.locator('.catchip')).toHaveText(['PM', '设计', '后端', '前端', '测试']);
    await expect(rows.locator('a.h1k')).toHaveText(['HUB-22', 'HUB-23', 'HUB-24', 'HUB-21', 'HUB-25']);
    await expect(rows.locator('.stchip')).toHaveText(['完成', '完成', '完成', '进行中', '待办']);
    await expect(rows.nth(4).locator('.h1noag')).toBeVisible(); // nobody handles the QA task yet: dashed circle
    await expect(pg.locator('.rsec .h1r').first()).toHaveText(/^60% 完成 · 估算 11 · ＋ 新建子任务$/);
    const flex = await pg.locator('.rbar > span').evaluateAll((s) => s.map((x) => getComputedStyle(x).flexGrow));
    expect(flex).toEqual(['3', '1', '1']);
    // right: status, theme, space, owner, priority, ETAs (测试 is past due and not done), docs, PR
    const side = pg.getByRole('complementary', { name: '需求详情' });
    await expect(side.locator('.h1st')).toHaveText('进行中 ▾');
    await expect(side.locator('.h1thchip')).toHaveText('前端');
    await expect(side).toContainText('Agent Hub（HUB）');
    await expect(side).toContainText('你 · 本机');
    await expect(side.locator('.h1eta.h1over')).toHaveCount(1);
    await expect(side.locator('.h1eta.h1over .catchip')).toHaveText('测试');
    // the artboard's sizes (inline styles)
    const box = async (sel: string) => (await pg.locator(sel).first().boundingBox())!;
    expect(Math.round((await box('.rtree')).width)).toBe(260);
    expect(Math.round((await box('.rside')).width)).toBe(280);
    expect(Math.round((await box('.rtitle .h1ep')).width)).toBe(28);
    const fs = await pg.locator('.rtitle h1').evaluate((e) => getComputedStyle(e).fontSize);
    expect(fs).toBe('24px');
    const chip = await rows.first().locator('.catchip').evaluate((e) => [getComputedStyle(e).fontSize, getComputedStyle(e).fontWeight, getComputedStyle(e).backgroundColor]);
    expect(chip).toEqual(['11px', '700', 'rgb(28, 51, 41)']);
    // the ID opens the task panel next to the page; the panel says the agent picked the category
    await rows.nth(3).locator('a.h1k').click();
    await expect(page).toHaveURL(/issue=i_h1_fe/);
    const panel = page.locator('.panel');
    await expect(panel.locator('h2')).toHaveText('[前端] 模仿 Jira 看板 - Material 3、S3 侧栏、文档页');
    const typeRow = panel.locator('.row', { has: page.locator('span', { hasText: /^类型$/ }) });
    await expect(typeRow.locator('.catchip')).toHaveText('前端');
    await expect(typeRow.locator('.bytag')).toHaveText('由 agent 选');
    await expect(panel.locator('.rlist .h1it').first()).toBeVisible(); // 活动
    expect(errors).toEqual([]);
  });

  test(`board category icons and theme labels · ${skin}`, async ({ page }) => {
    const errors = await open(page, skin, '/?space=HUB');
    await expect(page.locator('.card').first()).toBeVisible();
    const cards = page.locator('.card');
    const icons = page.locator('.card .meta > svg.catic:first-child');
    expect(await icons.count()).toBe(await cards.count());
    const cats = await icons.evaluateAll((xs) => xs.map((x) => x.getAttribute('data-cat')));
    expect(new Set(cats)).toEqual(new Set(['backend', 'frontend', 'qa', 'misc', 'pm', 'design'].filter((c) => cats.includes(c))));
    expect(cats).toContain('qa');
    const qa = page.locator('.card', { hasText: '和设计稿并排核对' }).locator('svg.catic');
    await expect(qa).toHaveAttribute('data-cat', 'qa');
    const fill = await qa.locator('rect.catbg').evaluate((r) => getComputedStyle(r).fill);
    expect(fill).toBe('rgb(245, 205, 71)');
    // lanes and sidebar cards carry the theme before the requirement's name
    await expect(page.locator('.lane', { hasText: '模仿 Jira 看板' }).locator('.lhd .themelbl')).toHaveText('前端');
    await expect(page.locator('.reqc', { hasText: '模仿 Jira 看板' }).locator('.themelbl')).toHaveText('前端');
    expect(errors).toEqual([]);
  });
}

test('new child task with a category, the user picks a category, WIP limit turns the head red', async ({ page }) => {
  const errors = await open(page, 'board-v2', '/project?id=p_hub-side');
  const pg = page.getByTestId('reqpage');
  await expect(pg.locator('table.rtab .h1empty')).toContainText('还没有子任务');
  // ＋ 新建子任务 -> pick 测试 -> 新建任务 prefilled with the requirement and the category
  await pg.getByRole('button', { name: '＋ 新建子任务' }).click();
  await page.locator('.pal.pop .it', { hasText: '测试 / QA' }).click();
  const dlg = page.getByRole('dialog', { name: '新建任务' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByLabel('类型')).toHaveValue('qa');
  await expect(dlg.getByLabel('需求')).toHaveValue('p_hub-side');
  await dlg.getByLabel('标题').fill('[测试] 侧栏 S3 - 窄屏回归');
  await dlg.getByRole('button', { name: '只建任务' }).click();
  await expect(pg.locator('table.rtab tbody tr')).toHaveCount(1);
  const row = pg.locator('table.rtab tbody tr').first();
  await expect(row.locator('.catchip')).toHaveText('测试');
  // the user's own pick from the chip: the PATCH carries the category, the chip follows, no 由 agent 选
  const patched = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/meta'));
  await row.locator('.catchip').click();
  await page.locator('.pal.pop .it', { hasText: '修 bug' }).click();
  expect((await patched).postDataJSON()).toEqual({ category: 'bug' });
  await expect(row.locator('.catchip')).toHaveText('修 bug');
  // 设置 › 列上限: 待 review at most 1 -> the board's head turns red when over, then back to no limit
  await page.goto('/settings?skin=board-v2');
  const review = page.getByLabel('待 review 的列上限');
  await review.fill('1');
  await review.press('Enter');
  await expect(page.getByText('「待 review」上限 1')).toBeVisible();
  await page.goto('/?skin=board-v2&lanes=none');
  const head = page.locator('.col[data-col="review"] .colh');
  await expect(head).toHaveClass(/wipover/);
  await expect(head.locator('.wipn')).toHaveText('超上限 1');
  expect(await head.evaluate((e) => getComputedStyle(e).color)).toBe('rgb(248, 113, 104)');
  await page.goto('/settings?skin=board-v2');
  await page.getByLabel('待 review 的列上限').fill('');
  await page.getByLabel('待 review 的列上限').press('Enter');
  await expect(page.getByText('「待 review」不设上限')).toBeVisible();
  expect(errors).toEqual([]);
});
