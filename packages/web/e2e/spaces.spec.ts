import { expect, type Page, test } from '@playwright/test';

// The project switcher (design P2, picked 2026-12-20): the sidebar's top button picks a space; the board, list, PR,
// timeline, inbox and docs follow it through `?space=`, a view switch keeps it, and 全部项目 clears it.
// The mock files the fixture's tasks into Shop (SHOP / ACME), Agent Hub (HUB) and 其他 (scripts/dev/mock_api.py).

const SKINS = ['material3', 'board-v2'] as const;

async function open(page: Page, skin: string, path = '/') {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}skin=${skin}`);
  if (skin === 'material3') await page.waitForFunction(() => !!customElements.get('md-menu') && !!customElements.get('md-menu-item'));
  await expect(page.locator('#spacebtn')).toBeVisible();
  return errors;
}

async function choose(page: Page, name: RegExp) {
  await page.locator('#spacebtn').click();
  await page.getByRole('menuitem', { name }).click();
}

for (const skin of SKINS) {
  test(`project switcher · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin);
    await expect(page.locator('.card').first()).toBeVisible();
    await expect(page.locator('#spacebtn')).toContainText('全部项目');
    await expect(page.locator('.crumb').first()).toHaveText('全部项目 / 看板');

    // the menu: 全部项目 (current) and every space with its counts, the waiting one in yellow
    await page.locator('#spacebtn').click();
    const item = (name: string) => page.locator(skin === 'material3' ? 'md-menu.spmenu md-menu-item' : '.menu.spmenu .it', { hasText: name });
    await expect(item('全部项目')).toHaveClass(/\bon\b/); // the current one (md-menu-item moves aria-current to data-aria-current)
    await expect(item('Shop').locator('.spn')).toHaveText('7');
    await expect(item('Shop').locator('.spw')).toHaveText('2');
    await expect(item('Agent Hub').locator('.spw')).toHaveCount(0);
    await page.getByRole('menuitem', { name: /Agent Hub/ }).click();

    // the board follows: URL, button, crumb, cards, sidebar counts and requirements
    await expect(page).toHaveURL(/space=HUB/);
    await expect(page.locator('#spacebtn')).toContainText('Agent Hub');
    await expect(page.locator('.crumb').first()).toHaveText('Agent Hub / 看板');
    const ids = await page.locator('.card').evaluateAll((cs) => cs.map((c) => c.getAttribute('data-issue')));
    expect(ids.length).toBeGreaterThan(0);
    // every card is in Agent Hub (other tests may add tasks to the shared mock, so ask the API rather than a fixed list)
    const api = (await (await page.request.get('/api/v2/board')).json()) as { issues: { id: string; space?: string }[] };
    for (const id of ids) expect(api.issues.find((i) => i.id === id)?.space, id ?? '').toBe('HUB');
    await expect(page.locator('.side .s3-nav .nav', { hasText: '看板' }).locator('.c')).toHaveText(String(ids.length));
    // the sidebar's requirements are Agent Hub's (the mock adds design H1's sample requirements to it)
    const reqs = await page.locator('.side .reqc .rn').allTextContents();
    expect(reqs).toContain('Agent Hub 本地工作台');
    const hub = (await (await page.request.get('/api/v2/board')).json()) as { projects: { title: string; space?: string }[] };
    for (const r of reqs) expect(hub.projects.find((p) => p.title === r)?.space, r).toBe('HUB');

    // a view switch keeps the space
    if (skin === 'material3') await page.locator('md-primary-tab', { hasText: '列表' }).click();
    else await page.locator('.tabs .tab', { hasText: '列表' }).click();
    await expect(page).toHaveURL(/\/list\?.*space=HUB/);
    await expect(page.locator('.crumb').first()).toHaveText('Agent Hub / 列表');

    // PR 与 CI, 未归类 and 文档 are scoped too (counts from the API: other tests share the mock)
    type ApiBoard = { issues: { id: string; space?: string; project_id: string | null; archived: boolean }[]; prs: { issue_id: string }[] };
    const now = (await (await page.request.get('/api/v2/board')).json()) as ApiBoard;
    const spaceOf = (id: string) => now.issues.find((i) => i.id === id)?.space;
    await page.goto(`/prs?space=SHOP&skin=${skin}`);
    await expect(page.locator('.crumb').first()).toHaveText('Shop / PR 与 CI');
    await expect(page.locator('.prrow')).toHaveCount(now.prs.filter((p) => spaceOf(p.issue_id) === 'SHOP').length);
    expect(now.prs.filter((p) => spaceOf(p.issue_id) === 'SHOP').length).toBeGreaterThan(0);
    await page.goto(`/prs?space=HUB&skin=${skin}`);
    await expect(page.locator('.crumb').first()).toHaveText('Agent Hub / PR 与 CI');
    await expect(page.locator('.prrow')).toHaveCount(now.prs.filter((p) => spaceOf(p.issue_id) === 'HUB').length);
    await page.goto(`/inbox?space=MISC&skin=${skin}`);
    await expect(page.locator('.crumb').first()).toHaveText('其他 / 未归类');
    const misc = now.issues.filter((i) => !i.project_id && !i.archived && i.space === 'MISC').length;
    expect(misc).toBeLessThan(now.issues.filter((i) => !i.project_id && !i.archived).length); // the filter drops some
    await expect(page.locator('.sug')).toHaveCount(misc);
    await page.goto(`/docs?space=HUB&skin=${skin}`);
    await expect(page.locator('.crumb').first()).toHaveText('Agent Hub / 文档');
    await expect(page.locator('.dspace')).toHaveCount(1);
    await expect(page.locator('.dspace')).toHaveAttribute('aria-label', 'Agent Hub');

    // 全部项目 clears it
    await choose(page, /全部项目/);
    await expect(page).not.toHaveURL(/space=/);
    await expect(page.locator('.dspace')).toHaveCount(3);
    expect(errors).toEqual([]);
  });
}
