import { expect, type Page, test } from '@playwright/test';

// The task's full page (design/issue-page.html): opened from the side panel's Open in a new page, the draft's parts with the
// panel's fields, Back to the board panel with browser Back / Forward both ways, and the Conversation tab following the
// mock's dispatched run live. The mock carries the draft's sample: HUB-1 "Local agent dashboard" with HUB-5 / HUB-8, run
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
  const r = await page.request.post('/api/v2/runs/r_ip_dash/message', { headers: { 'X-Agent-Hub': '1' }, data: { text: 'Go on' } });
  expect(r.ok()).toBe(true);
}

for (const skin of SKINS) {
  test(`task page: from the panel, the draft's parts, back to the panel and Back / Forward · ${skin}`, async ({ page }) => {
    const errors = await open(page, skin, '/?issue=i_ip_dash');
    const panel = page.locator('.panel');
    await expect(panel.locator('h2')).toHaveText('Local agent dashboard');
    await panel.locator('[aria-label="Open in a new page"]').click();
    await expect(page).toHaveURL(/\/issue\?id=i_ip_dash&skin=/);
    const pg = page.getByTestId('issuepage');
    await expect(pg).toBeVisible();
    await expect(page.locator('.panel')).toHaveCount(0);
    // left: crumb project / requirement / ID, title, actions, Description, Subtasks, tabs
    await expect(pg.getByRole('navigation', { name: 'Location' })).toHaveText('Agent Hub / Agent Hub local workspace / HUB-1');
    await expect(pg.locator('.ipnav')).toHaveText('⤡ Board panel · ⋯');
    await expect(pg.locator('.iptitle h1')).toHaveText('Local agent dashboard');
    await expect(pg.locator('.ipacts button')).toHaveText(['+ Subtask', '🔗 Link a task', '▶ Dispatch']);
    await expect(pg.getByRole('region', { name: 'Description' })).toContainText('agents report their state, progress and category through hooks and MCP');
    const subs = pg.getByRole('region', { name: 'Subtasks' });
    await expect(subs.locator('.ipcount')).toHaveText('2/2 done');
    await expect(subs.locator('.iprow .catchip')).toHaveText(['Frontend', 'Backend']);
    await expect(subs.locator('.iprow .ipkey')).toHaveText(['HUB-5', 'HUB-8']);
    await expect(subs.locator('.iprow .stchip')).toHaveText(['Complete', 'Complete']);
    await expect(subs.locator('.iprow .agent-logo')).toHaveCount(2);
    await expect(pg.getByRole('tab')).toHaveText(['Conversation', 'Activity', 'Changes', 'Git', 'Processes']);
    await expect(pg.getByRole('tab', { name: 'Conversation' })).toHaveAttribute('aria-selected', 'true');
    // right: status + source chips, Details, footer
    const side = pg.getByRole('complementary', { name: 'Task details' });
    await expect(side.locator('.ipstat')).toHaveText(/^(In progress|Complete) ▾$/);
    await expect(side.locator('.stsrc.is-live')).toHaveText('Live from the agent');
    await expect(side.locator('.stsrc')).toHaveAttribute('title', "Reported by the agent's hooks");
    const row = (label: string) => side.locator('.ipf', { has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) });
    await expect(row('Agent')).toContainText('Opus 5.5 · Agent Hub dispatch');
    await expect(row('Type')).toContainText('Frontend✦');
    await expect(row('Type').locator('.byagent')).toHaveAttribute('title', 'Set by the agent; your change locks it');
    await expect(row('Priority').locator('.prio')).toContainText('High');
    await expect(row('Progress')).toContainText('90%');
    await expect(row('Tags').locator('.tag.lbl')).toHaveText(['Agent Hub', 'Jira']);
    await expect(row('Estimate')).toContainText(/^Estimate[345] pts$/); // 3 in the sample; the other skin's run may have set its own
    await expect(row('Requirement')).toContainText('Agent Hub local workspace');
    await expect(row('Parent task')).toContainText('None');
    await expect(row('PR')).toContainText('#12 Merged');
    await expect(side.locator('.ipfoot')).toHaveText(/^Created \d\d-\d\d · Updated .+ · created by a hook$/);
    // the artboard's sizes
    const box = async (sel: string) => (await pg.locator(sel).first().boundingBox())!;
    expect(Math.round((await box('.ipside')).width)).toBe(340);
    expect(Math.round((await box('.iptitle .ipty')).width)).toBe(24);
    expect(await pg.locator('.iptitle h1').evaluate((e) => [getComputedStyle(e).fontSize, getComputedStyle(e).fontWeight])).toEqual(['24px', '600']);
    expect(await side.locator('.ipf').first().evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ')[0])).toBe('96px');
    // an edit works as in the panel: Estimate -> PATCH …/meta (each skin its own number: the specs share one mock)
    const n = skin === 'material3' ? 5 : 4;
    const patched = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/api/v2/issues/i_ip_dash/meta'));
    await row('Estimate').getByRole('button', { name: /^\d pts$/ }).click();
    await row('Estimate').getByLabel('Estimate (pts)').fill(String(n));
    await row('Estimate').getByLabel('Estimate (pts)').press('Enter');
    expect((await patched).postDataJSON()).toEqual({ estimate: n });
    await expect(row('Estimate')).toContainText(`${n} pts`);
    // a sub-task's ID opens its own page; Back returns
    await subs.locator('.ipkey', { hasText: 'HUB-5' }).click();
    await expect(page).toHaveURL(/\/issue\?id=i_ip_fe/);
    await expect(pg.locator('.iptitle h1')).toHaveText('Board cards reworked like Jira');
    await expect(pg.getByRole('complementary', { name: 'Task details' }).locator('.ipf', { hasText: 'Parent task' })).toContainText('HUB-1 Local agent dashboard');
    await page.goBack();
    await expect(pg.locator('.iptitle h1')).toHaveText('Local agent dashboard');
    // Back to the board panel -> the board with this task's panel; Back / Forward both ways
    await pg.getByRole('link', { name: '⤡ Board panel' }).click();
    await expect(page).toHaveURL(/\/\?issue=i_ip_dash/);
    await expect(page.locator('.panel h2')).toHaveText('Local agent dashboard');
    await page.goBack();
    await expect(page).toHaveURL(/\/issue\?id=i_ip_dash/);
    await expect(pg.locator('.iptitle h1')).toHaveText('Local agent dashboard');
    await page.goForward();
    await expect(page.locator('.panel h2')).toHaveText('Local agent dashboard');
    // the card's task ID links to the page for ⌘ / Ctrl-click
    await expect(page.locator('.card a.k', { hasText: /^HUB-1$/ })).toHaveAttribute('href', /^\/issue\?id=i_ip_dash/);
    expect(errors).toEqual([]);
  });

  test(`task page: Conversation follows the dispatched run live and sends into it · ${skin}`, async ({ page }) => {
    await kick(page);
    const errors = await open(page, skin, '/issue?id=HUB-1');
    const pg = page.getByTestId('issuepage');
    const chat = pg.getByRole('tabpanel', { name: 'Conversation' }).locator('aside.chat.livechat');
    await expect(chat).toBeVisible();
    await expect(chat.locator('.msg.sys').first()).toContainText('Dispatch · Claude Opus 5.5');
    await expect(chat.locator('.msg.u').first()).toContainText('change the list page too while you are at it');
    // events keep arriving while the run works (no reload)
    await expect(chat.locator('details.tool summary', { hasText: 'vitest run src/views' }).first()).toBeVisible({ timeout: 15000 });
    await expect(chat.locator('.livestat .doing')).toHaveText(/Running \S+|Thinking/);
    // the chat fills the tab body: the composer is inside the bordered box
    const body = (await pg.locator('.ipbody').boundingBox())!;
    const comp = (await chat.locator('.composer').boundingBox())!;
    expect(comp.y + comp.height).toBeLessThanOrEqual(body.y + body.height + 1);
    if (skin === 'material3') {
      const field = chat.locator('.composer md-outlined-text-field').first();
      await field.click();
      await field.locator('textarea').fill('Add the tests while at it');
      await chat.locator('.composer md-filled-icon-button').click();
    } else {
      await chat.locator('.composer textarea').fill('Add the tests while at it');
      await chat.getByRole('button', { name: 'Queue' }).click();
    }
    await expect(page.locator('.toast').last()).toContainText('Queued');
    // Activity and back
    await pg.getByRole('tab', { name: 'Activity' }).click();
    await expect(pg.getByRole('tabpanel', { name: 'Activity' }).locator('.h1it').first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`task page at 390 px: one column, no horizontal overflow · ${skin}`, async ({ page }) => {
    const errors = await open(page, skin, '/issue?id=i_ip_dash', 390);
    const pg = page.getByTestId('issuepage');
    await expect(pg.locator('.iptitle h1')).toHaveText('Local agent dashboard');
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
