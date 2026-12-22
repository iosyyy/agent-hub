import { expect, type Page, test } from './fixtures';

// Design H1 (docs/design-h1.md, artboard design/hierarchy-h1.dc.html) and the requirement page's design U4: crumb with
// the requirement ID, four numbers, child tasks by category with their planned finish, tabs, details; category icons on the board in both skins, the task panel's
// ✦ after what the agent set, + Subtask with a category, and column WIP limits. The mock carries the artboard's sample:
// HUB-R3 "Jira-style board" (theme Frontend) with five tasks (scripts/dev/mock_api.py, H1_PROJECTS / H1_TASKS).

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
    await expect(pg.getByRole('navigation')).toHaveCount(0); // no tree of all themes and requirements
    // crumb project / theme / requirement ID, title, description, the child table by category
    await expect(pg.locator('.rcrumb')).toHaveText('Agent Hub / Frontend / HUB-R3');
    await expect(pg.locator('.rtitle h1')).toHaveText('Jira-style board');
    await expect(pg.locator('.rdesc')).toContainText('Board, cards, sidebar and docs space work like Jira');
    const rows = pg.locator('table.rtab tbody tr');
    await expect(rows).toHaveCount(5);
    await expect(rows.locator('.catchip')).toHaveText(['PM', 'Design', 'Backend', 'Frontend', 'QA']);
    await expect(rows.locator('a.h1k')).toHaveText(['HUB-22', 'HUB-23', 'HUB-24', 'HUB-21', 'HUB-25']);
    await expect(rows.locator('.stchip')).toHaveText(['Complete', 'Complete', 'Complete', 'In progress', 'To do']);
    await expect(rows.nth(4).locator('.h1noag')).toBeVisible(); // nobody handles the QA task yet: dashed circle
    await expect(pg.locator('.rqp-stats > * > span')).toHaveText(['Complete', 'In progress', 'PRs merged so far', 'Plan quota, last 7 days']);
    await expect(pg.locator('.rqp-stats b')).toHaveText(['3/5', '1', '0', '$0.00']);
    await expect(pg.locator('.rbar')).toHaveAttribute('aria-label', 'Done 3 · In progress 1 · To do 1 · estimate 11');
    const flex = await pg.locator('.rbar > span').evaluateAll((s) => s.map((x) => getComputedStyle(x).flexGrow));
    expect(flex).toEqual(['3', '1', '1']);
    // the planned finish of each task's type; QA is past due and not done
    await expect(rows.locator('.rqp-dt')).toHaveText(['12-10', '—', '—', '12-24', '12-15']);
    await expect(rows.locator('.rqp-date.over')).toHaveCount(1);
    await expect(pg.locator('input[type=date]')).toHaveCount(0);
    // right: status, theme, project, priority, planned finish, pinned
    const side = pg.getByRole('complementary', { name: 'Requirement details' });
    await expect(side.locator('.h1st')).toHaveText('In progress ▾');
    await expect(side.locator('.h1thchip')).toHaveText('Frontend');
    await expect(side.locator('.h1fld > :first-child')).toHaveText(['Status', 'Theme', 'Project', 'Priority', 'Planned finish', 'Pinned']);
    await expect(side.locator('.h1ov')).toHaveText('QA Overdue');
    // the design's sizes
    const box = async (sel: string) => (await pg.locator(sel).first().boundingBox())!;
    const [aside, main] = [await box('.rside'), await box('.rbody')];
    expect(Math.round(aside.width)).toBe(300);
    expect(Math.round(aside.x - main.x - main.width)).toBe(28);
    expect(Math.round((await box('.rbar')).height)).toBe(8);
    const fs = await pg.locator('.rtitle h1').evaluate((e) => getComputedStyle(e).fontSize);
    expect(fs).toBe('24px');
    const chip = await rows.first().locator('.catchip').evaluate((e) => [getComputedStyle(e).fontSize, getComputedStyle(e).fontWeight, getComputedStyle(e).backgroundColor]);
    expect(chip).toEqual(['12px', '600', 'rgb(28, 51, 41)']);
    // the ID opens the task panel next to the page; the panel says the agent picked the category
    await rows.nth(3).locator('a.h1k').click();
    await expect(page).toHaveURL(/issue=i_h1_fe/);
    const panel = page.locator('.panel');
    await expect(panel.locator('h2')).toHaveText('[Frontend] Jira-style board - Material 3, S3 sidebar, docs page');
    const typeRow = panel.locator('.row', { has: page.locator('span', { hasText: /^Type$/ }) });
    await expect(typeRow.locator('.catchip')).toHaveText('Frontend');
    await expect(typeRow.locator('.byagent')).toHaveText('✦');
    await expect(typeRow.locator('.byagent')).toHaveAttribute('title', 'Set by the agent; your change locks it');
    await panel.getByRole('tab', { name: 'Activity' }).click();
    await expect(panel.locator('.rlist .h1it').first()).toBeVisible();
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
    const qa = page.locator('.card', { hasText: 'side-by-side check against the design' }).locator('svg.catic');
    await expect(qa).toHaveAttribute('data-cat', 'qa');
    const fill = await qa.locator('rect.catbg').evaluate((r) => getComputedStyle(r).fill);
    expect(fill).toBe('rgb(245, 205, 71)');
    // lanes and sidebar cards carry the theme before the requirement's name
    await expect(page.locator('.lane', { hasText: 'Jira-style board' }).locator('.lhd .themelbl')).toHaveText('Frontend');
    await expect(page.locator('.reqc', { hasText: 'Jira-style board' }).locator('.themelbl')).toHaveText('Frontend');
    expect(errors).toEqual([]);
  });
}

test('new child task with a category, the user picks a category, WIP limit turns the head red', async ({ page }) => {
  const errors = await open(page, 'board-v2', '/project?id=p_hub-side');
  const pg = page.getByTestId('reqpage');
  await expect(pg.locator('table.rtab .h1empty')).toContainText('No subtasks yet');
  // + Subtask -> pick QA -> New task prefilled with the requirement and the category
  await pg.getByRole('button', { name: '+ Subtask' }).click();
  await page.locator('.pal.pop .it', { hasText: 'QA / testing' }).click();
  const dlg = page.getByRole('dialog', { name: 'New task' });
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.nt-chip[data-chip="type"] b')).toHaveText('QA / testing');
  await expect(dlg.locator('.nt-chip[data-chip="project"] b')).toHaveText(/Sidebar S3$/);
  await dlg.getByLabel('Title').fill('[QA] Sidebar S3 - narrow screen regression');
  await dlg.getByRole('button', { name: 'Create only' }).click();
  await expect(pg.locator('table.rtab tbody tr')).toHaveCount(1);
  const row = pg.locator('table.rtab tbody tr').first();
  await expect(row.locator('.catchip')).toHaveText('QA');
  // the user's own pick from the chip: the PATCH carries the category, the chip follows, no "chosen by the agent"
  const patched = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/meta'));
  await row.locator('.catchip').click();
  await page.locator('.pal.pop .it', { hasText: 'Bug fix' }).click();
  expect((await patched).postDataJSON()).toEqual({ category: 'bug' });
  await expect(row.locator('.catchip')).toHaveText('Bug fix');
  // Settings › Column limits: In review at most 1 -> the board's head turns red when over, then back to no limit
  await page.goto('/settings?skin=board-v2');
  const review = page.getByLabel('Column limit of In review');
  await review.fill('1');
  await review.press('Enter');
  await expect(page.getByText('"In review" limit 1')).toBeVisible();
  await page.goto('/?skin=board-v2&lanes=none');
  const head = page.locator('.col[data-col="review"] .colh');
  await expect(head).toHaveClass(/wipover/);
  await expect(head.locator('.wipn')).toHaveText('Over limit 1');
  expect(await head.evaluate((e) => getComputedStyle(e).color)).toBe('rgb(248, 113, 104)');
  await page.goto('/settings?skin=board-v2');
  await page.getByLabel('Column limit of In review').fill('');
  await page.getByLabel('Column limit of In review').press('Enter');
  await expect(page.getByText('"In review" has no limit')).toBeVisible();
  expect(errors).toEqual([]);
});

const W = { 'X-Agent-Hub': '1' };

for (const skin of SKINS) {
  test(`requirement page: dates, tabs, menu · ${skin}`, async ({ page }) => {
    const errors = await open(page, skin, '/project?id=p_agent-hub');
    const pg = page.getByTestId('reqpage');
    await expect(pg.locator('.rqp-stats b').nth(3)).toHaveText('$0.84est.');
    // a date cell: the field shows only while editing; typed dates save on Enter and reach every task of the type
    const row = pg.locator('tr[data-issue-row]', { has: page.locator('.catchip', { hasText: 'Frontend' }) }).first();
    await row.locator('.rqp-date').click();
    const field = pg.locator('input[type=date]');
    await expect(field).toBeFocused();
    await field.press('Escape'); // the calendar
    if (await field.count()) await field.press('Escape'); // the field
    await expect(field).toHaveCount(0);
    await expect(page).not.toHaveURL(/issue=/);
    const patched = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/projects/p_agent-hub'));
    await row.locator('.rqp-date').click();
    await field.fill('2030-01-08');
    expect((await patched).postDataJSON()).toEqual({ eta: { frontend: '2030-01-08' } });
    await expect(row.locator('.rqp-date')).toHaveText('2030-01-08');
    await expect(pg.locator('.rside')).toContainText('2030-01-08');
    // tabs
    const tab = (name: RegExp) => pg.locator('.rqp-tabs :is(md-primary-tab, .tab)', { hasText: name });
    await expect(pg.locator('.rlist .h1it').first()).toBeVisible();
    await tab(/Docs \d+/).click();
    await expect(pg.locator('.td-row[data-kind=doc]').first()).toBeVisible();
    await expect(pg.locator('.td-row[data-kind=doc] a.td-t').first()).toHaveAttribute('href', /^\/docs\?doc=/);
    await tab(/PRs \d+/).click();
    await expect(pg.locator('.td-row[data-kind=pr] .td-st', { hasText: 'Merged' }).first()).toBeVisible();
    // the menu holds what used to be links at the bottom of the details
    await pg.locator('.rqp-acts .reqmenu').click();
    await expect(page.locator('.pal.pop .it')).toHaveText(['Rename', 'Rename with AI', 'Unpin', 'Archive']);
    await page.locator('.pal.pop .it', { hasText: 'Unpin' }).click();
    await expect(pg.locator('.rside')).toContainText(/No\s*Pin/);
    // the spend card opens the Usage page; a row opens the task
    await row.locator('.h1ct').click();
    await expect(page.locator('.panel')).toBeVisible();
    await page.locator('.panel').getByRole('button', { name: /close/i }).first().click();
    await pg.locator('.rqp-stats a').click();
    await expect(page).toHaveURL(/\/usage/);
    expect(errors).toEqual([]);
  });

  test(`requirement page at 390: one column, no sideways scroll · ${skin}`, async ({ page }) => {
    const errors = await open(page, skin, '/project?id=p_hub-jira');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.request.patch('/api/v2/projects/p_hub-jira', { headers: W, data: { title: 'A requirement with a name that goes on and on, well past sixty characters' } });
    await page.reload();
    const pg = page.getByTestId('reqpage');
    await expect(pg.locator('tr[data-issue-row]')).toHaveCount(5);
    const y = async (sel: string) => (await pg.locator(sel).first().boundingBox())!.y;
    expect(await y('.rhead')).toBeLessThan(await y('.rside'));
    expect(await y('.rside')).toBeLessThan(await y('.rqp-stats'));
    expect(await pg.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const over = await pg.locator('.rtab td').evaluateAll((xs) => xs.filter((x) => x.scrollWidth > x.clientWidth + 1).length);
    expect(over).toBe(0);
    expect(errors).toEqual([]);
  });
}
