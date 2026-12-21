import { expect, type Page, test } from '@playwright/test';

// The task's full page (design/issue-page.html): opened from the side panel's 在新页面打开, the draft's parts with the
// panel's fields, 回到看板面板 back to the panel with browser Back / Forward both ways, and the 对话 tab following the
// mock's dispatched run live. The mock carries the draft's sample: HUB-1「本地 agent dashboard」with HUB-5 / HUB-8, run
// r_ip_dash (scripts/dev/mock_api.py, mock_issue_page).

const SKINS = ['material3', 'board-v2'] as const;
type SkinName = (typeof SKINS)[number];

async function open(page: Page, skin: SkinName, path: string, width = 1440) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}skin=${skin}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  if (skin === 'material3') await page.waitForFunction(() => !!customElements.get('md-icon-button') && !!customElements.get('md-outlined-text-field'));
  return errors;
}

/** Keeps the mock's run working: it finishes on its own after a while; a message starts another turn. */
async function kick(page: Page) {
  const r = await page.request.post('/api/v2/runs/r_ip_dash/message', { headers: { 'X-Agent-Hub': '1' }, data: { text: '继续' } });
  expect(r.ok()).toBe(true);
}

for (const skin of SKINS) {
  test(`task page: from the panel, the draft's parts, back to the panel and Back / Forward · ${skin}`, async ({ page }) => {
    const errors = await open(page, skin, '/?issue=i_ip_dash');
    const panel = page.locator('.panel');
    await expect(panel.locator('h2')).toHaveText('本地 agent dashboard');
    await panel.locator('[aria-label="在新页面打开"]').click();
    await expect(page).toHaveURL(/\/issue\?id=i_ip_dash&skin=/);
    const pg = page.getByTestId('issuepage');
    await expect(pg).toBeVisible();
    await expect(page.locator('.panel')).toHaveCount(0);
    // left: crumb 项目 / 需求 / 编号, title, actions, 描述, 子任务, tabs
    await expect(pg.getByRole('navigation', { name: '位置' })).toHaveText('Agent Hub / Agent Hub 本地工作台 / HUB-1');
    await expect(pg.locator('.ipnav')).toHaveText('⤡ 回到看板面板 · ⋯');
    await expect(pg.locator('.iptitle h1')).toHaveText('本地 agent dashboard');
    await expect(pg.locator('.ipacts button')).toHaveText(['＋ 子任务', '🔗 关联任务', '▶ 派一个 agent']);
    await expect(pg.getByRole('region', { name: '描述' })).toContainText('agent 自己通过 hook 和 MCP 上报状态、进度、类别');
    const subs = pg.getByRole('region', { name: '子任务' });
    await expect(subs.locator('.ipcount')).toHaveText('2/2 完成');
    await expect(subs.locator('.iprow .catchip')).toHaveText(['前端', '后端']);
    await expect(subs.locator('.iprow .ipkey')).toHaveText(['HUB-5', 'HUB-8']);
    await expect(subs.locator('.iprow .stchip')).toHaveText(['完成', '完成']);
    await expect(subs.locator('.iprow .agent-logo')).toHaveCount(2);
    await expect(pg.getByRole('tab')).toHaveText(['活动', '对话', '改动', 'Git', '进程']);
    await expect(pg.getByRole('tab', { name: '对话' })).toHaveAttribute('aria-selected', 'true');
    // right: status + source chips, 详情, footer
    const side = pg.getByRole('complementary', { name: '任务详情' });
    await expect(side.locator('.ipstat')).toHaveText(/^(进行中|完成) ▾$/);
    await expect(side.locator('.ipsrc')).toHaveText('hook 上报');
    const row = (label: string) => side.locator('.ipf', { has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) });
    await expect(row('负责 agent')).toContainText('Opus 5.5 · Agent Hub 派发');
    await expect(row('类型')).toContainText('前端由 agent 选');
    await expect(row('优先级').locator('.prio')).toContainText('高');
    await expect(row('进度')).toContainText('90%');
    await expect(row('标签').locator('.tag.lbl')).toHaveText(['Agent Hub', 'Jira']);
    await expect(row('估算')).toContainText(/^估算[345] 点$/); // 3 in the sample; the other skin's run may have set its own
    await expect(row('需求')).toContainText('Agent Hub 本地工作台');
    await expect(row('父任务')).toContainText('无');
    await expect(row('PR')).toContainText('#12 已合并');
    await expect(side.locator('.ipfoot')).toHaveText(/^创建于 \d\d-\d\d · 更新于 .+ · 由 hook 自动建$/);
    // the artboard's sizes
    const box = async (sel: string) => (await pg.locator(sel).first().boundingBox())!;
    expect(Math.round((await box('.ipside')).width)).toBe(340);
    expect(Math.round((await box('.iptitle .ipty')).width)).toBe(24);
    expect(await pg.locator('.iptitle h1').evaluate((e) => [getComputedStyle(e).fontSize, getComputedStyle(e).fontWeight])).toEqual(['24px', '600']);
    expect(await side.locator('.ipf').first().evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ')[0])).toBe('96px');
    // an edit works as in the panel: 估算 -> PATCH …/meta (each skin its own number: the specs share one mock)
    const n = skin === 'material3' ? 5 : 4;
    const patched = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/api/v2/issues/i_ip_dash/meta'));
    await row('估算').getByRole('button', { name: /^\d 点$/ }).click();
    await row('估算').getByLabel('估算（点数）').fill(String(n));
    await row('估算').getByLabel('估算（点数）').press('Enter');
    expect((await patched).postDataJSON()).toEqual({ estimate: n });
    await expect(row('估算')).toContainText(`${n} 点`);
    // a sub-task's ID opens its own page; Back returns
    await subs.locator('.ipkey', { hasText: 'HUB-5' }).click();
    await expect(page).toHaveURL(/\/issue\?id=i_ip_fe/);
    await expect(pg.locator('.iptitle h1')).toHaveText('看板卡片按 Jira 改');
    await expect(pg.getByRole('complementary', { name: '任务详情' }).locator('.ipf', { hasText: '父任务' })).toContainText('HUB-1 本地 agent dashboard');
    await page.goBack();
    await expect(pg.locator('.iptitle h1')).toHaveText('本地 agent dashboard');
    // 回到看板面板 -> the board with this task's panel; Back / Forward both ways
    await pg.getByRole('link', { name: '⤡ 回到看板面板' }).click();
    await expect(page).toHaveURL(/\/\?issue=i_ip_dash/);
    await expect(page.locator('.panel h2')).toHaveText('本地 agent dashboard');
    await page.goBack();
    await expect(page).toHaveURL(/\/issue\?id=i_ip_dash/);
    await expect(pg.locator('.iptitle h1')).toHaveText('本地 agent dashboard');
    await page.goForward();
    await expect(page.locator('.panel h2')).toHaveText('本地 agent dashboard');
    // the card's task ID links to the page for ⌘ / Ctrl-click
    await expect(page.locator('.card a.k', { hasText: /^HUB-1$/ })).toHaveAttribute('href', /^\/issue\?id=i_ip_dash/);
    expect(errors).toEqual([]);
  });

  test(`task page: 对话 follows the dispatched run live and sends into it · ${skin}`, async ({ page }) => {
    await kick(page);
    const errors = await open(page, skin, '/issue?id=HUB-1');
    const pg = page.getByTestId('issuepage');
    const chat = pg.getByRole('tabpanel', { name: '对话' }).locator('aside.chat.livechat');
    await expect(chat).toBeVisible();
    await expect(chat.locator('.msg.sys').first()).toContainText('派发 · Claude Opus 5.5');
    await expect(chat.locator('.msg.u').first()).toContainText('顺便把列表页也一起改了');
    // events keep arriving while the run works (no reload)
    await expect(chat.locator('.msg.a', { hasText: '测试通过了' }).first()).toBeVisible({ timeout: 15000 });
    await expect(chat.locator('.livestat .doing')).toHaveText(/正在运行 \S+|正在思考/);
    // the chat fills the tab body: the composer is inside the bordered box
    const body = (await pg.locator('.ipbody').boundingBox())!;
    const comp = (await chat.locator('.composer').boundingBox())!;
    expect(comp.y + comp.height).toBeLessThanOrEqual(body.y + body.height + 1);
    if (skin === 'material3') {
      const field = chat.locator('.composer md-outlined-text-field').first();
      await field.click();
      await field.locator('textarea').fill('顺便补一下测试');
      await chat.locator('.composer md-filled-icon-button').click();
    } else {
      await chat.locator('.composer textarea').fill('顺便补一下测试');
      await chat.getByRole('button', { name: '排队发送' }).click();
    }
    await expect(page.locator('.toast').last()).toContainText('已排队');
    // 活动 and back
    await pg.getByRole('tab', { name: '活动' }).click();
    await expect(pg.getByRole('tabpanel', { name: '活动' }).locator('.h1it').first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`task page at 390 px: one column, no horizontal overflow · ${skin}`, async ({ page }) => {
    const errors = await open(page, skin, '/issue?id=i_ip_dash', 390);
    const pg = page.getByTestId('issuepage');
    await expect(pg.locator('.iptitle h1')).toHaveText('本地 agent dashboard');
    // the page has the window's width (the folded nav must not leave it a 0 px column), details under the main column
    expect(Math.round((await pg.boundingBox())!.width)).toBe(390);
    const main = (await pg.locator('.ipmain').boundingBox())!;
    const side = (await pg.locator('.ipside').boundingBox())!;
    expect(side.y).toBeGreaterThan(main.y + main.height - 1);
    await expect(pg.locator('.iptitle h1')).toBeInViewport();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), { timeout: 3000 })
      .toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
}
