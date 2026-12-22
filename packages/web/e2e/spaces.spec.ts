import { expect, type Page, test } from './fixtures';

// The project switcher (design P2, picked 2026-12-20): the sidebar's top button picks a space; the board, list, PR,
// timeline, inbox and docs follow it through `?space=`, a view switch keeps it, and All projects clears it.
// The mock files the fixture's tasks into Shop (SHOP / ACME), Agent Hub (HUB) and Other (scripts/dev/mock_api.py).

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
    await expect(page.locator('#spacebtn')).toContainText('All projects');

    // the menu: All projects (current) and every space with its counts, the waiting one in yellow
    await page.locator('#spacebtn').click();
    const item = (name: string) => page.locator(skin === 'material3' ? 'md-menu.spmenu md-menu-item' : '.menu.spmenu .it', { hasText: name });
    await expect(item('All projects')).toHaveClass(/\bon\b/); // the current one (md-menu-item moves aria-current to data-aria-current)
    await expect(item('Shop').locator('.spn')).toHaveText('7');
    await expect(item('Shop').locator('.spw')).toHaveText('2');
    await expect(item('Agent Hub').locator('.spw')).toHaveCount(0);
    await page.getByRole('menuitem', { name: /Agent Hub/ }).click();

    // the board follows: URL, button, cards, sidebar counts and requirements (the board views have no crumb, board R1)
    await expect(page).toHaveURL(/space=HUB/);
    await expect(page.locator('#spacebtn')).toContainText('Agent Hub');
    const ids = await page.locator('.card').evaluateAll((cs) => cs.map((c) => c.getAttribute('data-issue')));
    expect(ids.length).toBeGreaterThan(0);
    // every card is in Agent Hub (other tests may add tasks to the shared mock, so ask the API rather than a fixed list)
    const api = (await (await page.request.get('/api/v2/board')).json()) as { issues: { id: string; space?: string }[] };
    for (const id of ids) expect(api.issues.find((i) => i.id === id)?.space, id ?? '').toBe('HUB');
    await expect(page.locator('.side .s3-nav .nav', { hasText: 'Board' }).locator('.c')).toHaveText(String(ids.length));
    // the sidebar's requirements are Agent Hub's (the mock adds design H1's sample requirements to it)
    const reqs = await page.locator('.side .reqc .rn').allTextContents();
    expect(reqs).toContain('Agent Hub local workspace');
    const hub = (await (await page.request.get('/api/v2/board')).json()) as { projects: { title: string; space?: string }[] };
    for (const r of reqs) expect(hub.projects.find((p) => p.title === r)?.space, r).toBe('HUB');

    // a view switch keeps the space
    if (skin === 'material3') await page.locator('md-primary-tab', { hasText: 'List' }).click();
    else await page.locator('.tabs .tab', { hasText: 'List' }).click();
    await expect(page).toHaveURL(/\/list\?.*space=HUB/);
    await expect(page.locator('#spacebtn')).toContainText('Agent Hub');

    // PRs & CI, Unsorted and Docs are scoped too (counts from the API: other tests share the mock)
    type ApiBoard = { issues: { id: string; space?: string; project_id: string | null; archived: boolean }[]; prs: { issue_id: string }[] };
    const now = (await (await page.request.get('/api/v2/board')).json()) as ApiBoard;
    const spaceOf = (id: string) => now.issues.find((i) => i.id === id)?.space;
    // the PRs page has no breadcrumb (design T4): its open rows are the chosen project's open PRs
    const openRows = page.locator('[data-sect="needs"] .td-row, [data-sect="open"] .td-row');
    await page.goto(`/prs?space=SHOP&skin=${skin}`);
    await expect(page.locator('#spacebtn')).toContainText('Shop');
    await expect(openRows).toHaveCount(now.prs.filter((p) => spaceOf(p.issue_id) === 'SHOP').length);
    expect(now.prs.filter((p) => spaceOf(p.issue_id) === 'SHOP').length).toBeGreaterThan(0);
    await page.goto(`/prs?space=HUB&skin=${skin}`);
    await expect(page.locator('#spacebtn')).toContainText('Agent Hub');
    await expect(page.locator('.td-sect').first()).toBeVisible();
    await expect(openRows).toHaveCount(now.prs.filter((p) => spaceOf(p.issue_id) === 'HUB').length);
    await page.goto(`/inbox?space=MISC&skin=${skin}`);
    const misc = now.issues.filter((i) => !i.project_id && !i.archived && i.space === 'MISC').length;
    expect(misc).toBeLessThan(now.issues.filter((i) => !i.project_id && !i.archived).length); // the filter drops some
    // Unsorted (design R2) has no crumb: the count next to the title is the space's own
    await expect(page.locator('[data-inbox-count]')).toHaveText(String(misc));
    await page.goto(`/docs?space=HUB&skin=${skin}`);
    // Docs (design U2) has no crumb: only the space's requirements and its one "No requirement" group are listed
    const loose = page.locator('.dgh .gn', { hasText: 'No requirement (' });
    await expect(loose).toHaveText(['No requirement (Agent Hub)']);
    await expect(page.locator('.dgh .gn', { hasText: 'V3 release' })).toHaveCount(0);

    // All projects clears it
    await choose(page, /All projects/);
    await expect(page).not.toHaveURL(/space=/);
    await expect(loose).toHaveCount(3);
    expect(errors).toEqual([]);
  });
}
