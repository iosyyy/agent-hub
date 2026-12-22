import { expect, type Page, test } from '@playwright/test';

// Design H1 (docs/design-h1.md, artboard design/hierarchy-h1.dc.html): the requirement page (themes tree, crumb with
// the requirement ID, child tasks by category, details), category icons on the board in both skins, the task panel's
// ✦ after what the agent set, + New subtask with a category, and column WIP limits. The mock carries the artboard's sample:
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
    // left: the space's themes and their requirements, this one selected
    const tree = pg.getByRole('navigation', { name: 'Themes and requirements' });
    await expect(tree.locator('.h1cap')).toHaveText('Agent Hub — themes and requirements');
    await expect(tree.locator('.h1th')).toHaveText([/Frontend\s*theme/i, /Collaboration\s*theme/i, /Data\s*theme/i]);
    await expect(tree.locator('.h1rq.h1on')).toHaveText('Jira-style board');
    // centre: crumb project / theme / requirement ID, title, description, the child table by category
    await expect(pg.locator('.rcrumb')).toHaveText('Agent Hub / Frontend (theme) / HUB-R3');
    await expect(pg.locator('.rtitle h1')).toHaveText('Jira-style board');
    await expect(pg.locator('.rdesc')).toContainText('Board, cards, sidebar and docs space work like Jira');
    const rows = pg.locator('table.rtab tbody tr');
    await expect(rows).toHaveCount(5);
    await expect(rows.locator('.catchip')).toHaveText(['PM', 'Design', 'Backend', 'Frontend', 'QA']);
    await expect(rows.locator('a.h1k')).toHaveText(['HUB-22', 'HUB-23', 'HUB-24', 'HUB-21', 'HUB-25']);
    await expect(rows.locator('.stchip')).toHaveText(['Complete', 'Complete', 'Complete', 'In progress', 'To do']);
    await expect(rows.nth(4).locator('.h1noag')).toBeVisible(); // nobody handles the QA task yet: dashed circle
    await expect(pg.locator('.rsec .h1r').first()).toHaveText(/^60% done · estimate 11 · \+ New subtask$/);
    const flex = await pg.locator('.rbar > span').evaluateAll((s) => s.map((x) => getComputedStyle(x).flexGrow));
    expect(flex).toEqual(['3', '1', '1']);
    // right: status, theme, space, owner, priority, ETAs (QA is past due and not done), docs, PR
    const side = pg.getByRole('complementary', { name: 'Requirement details' });
    await expect(side.locator('.h1st')).toHaveText('In progress ▾');
    await expect(side.locator('.h1thchip')).toHaveText('Frontend');
    await expect(side).toContainText('Agent Hub (HUB)');
    await expect(side).toContainText('You · this machine');
    await expect(side.locator('.h1eta.h1over')).toHaveCount(1);
    await expect(side.locator('.h1eta.h1over .catchip')).toHaveText('QA');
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
  // + New subtask -> pick QA -> New task prefilled with the requirement and the category
  await pg.getByRole('button', { name: '+ New subtask' }).click();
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
