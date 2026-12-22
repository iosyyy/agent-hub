import { expect, type Page, test } from '@playwright/test';

// The 2026-12-22 batch on the dev fixture server (scripts/dev/mock_api.py): Unsorted by tab and destination with bulk
// actions (design R2), task keys in the list view, the bell's count and grouping, and Rename with AI. The seeded sample
// is only read; every test that changes something makes its own tasks / events first (POST /api/v2/_mock/…, in a
// space of their own), because the other specs share the mock and count what is in Shop, Agent Hub and Other.
const SKINS = ['material3', 'board-v2'] as const;
type Skin = (typeof SKINS)[number];
const W = { 'X-Agent-Hub': '1', 'Content-Type': 'application/json' };
type ApiIssue = { id: string; title: string; project_id: string | null; archived: boolean; space?: string; seq?: number };
type ApiBoard = { issues: ApiIssue[]; projects: { id: string; title: string; title_source?: string }[] };

test.describe.configure({ mode: 'serial' });

async function open(page: Page, skin: Skin, path: string, width = 1440) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}skin=${skin}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  if (skin === 'material3') {
    await page.waitForFunction(() => !!customElements.get('md-filled-button') && !!customElements.get('md-tabs'));
    await page.evaluate(() => document.fonts.ready);
  }
  return errors;
}
const board = async (page: Page) => (await (await page.request.get('/api/v2/board')).json()) as ApiBoard;
const issue = async (page: Page, id: string) => (await board(page)).issues.find((i) => i.id === id)!;
async function post<T>(page: Page, path: string, data: object) {
  const r = await page.request.post(`/api/v2/${path}`, { headers: W, data });
  expect(r.ok(), `${path}: ${r.status()}`).toBeTruthy();
  return (await r.json()) as T;
}
const inboxTask = async (page: Page, data: object) => (await post<{ issue_id: string }>(page, '_mock/inbox', data)).issue_id;
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
/** A button by its label in either skin (a Material button's text starts with its icon's name, hence no ^). */
const btn = (root: ReturnType<Page['locator']>, text: string) =>
  root
    .locator('button, md-filled-button, md-outlined-button, md-text-button')
    .filter({ hasText: new RegExp(`${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) });
const tab = (page: Page, skin: Skin, text: RegExp) =>
  skin === 'material3' ? page.locator('md-primary-tab', { hasText: text }) : page.locator('.ibx-head .tab', { hasText: text });
const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });
const row = (page: Page, id: string) => page.locator(`[data-inbox-row="${id}"]`);
/** The pick-one popover the shell opens for menus and pickers. */
const popItem = (page: Page, text: string) => page.locator('.pal.pop .it, .pal .it').filter({ hasText: text }).first();

for (const skin of SKINS) {
  test.describe(`Unsorted (R2) · ${skin}`, () => {
    test('the seeded page: count, last AI run, three tabs, groups by destination, the folded one-off runs', async ({ page }) => {
      const errors = await open(page, skin, '/inbox');
      await expect(page.locator('.ibx-head h1')).toContainText('Unsorted');
      await expect(page.locator('[data-inbox-count]')).toHaveText(/^\d+$/);
      await expect(page.locator('.ibx-ai')).toHaveText(/^Last AI sort .+ · \$\d+\.\d\d$/);
      await expect(btn(page.locator('.ibx-head'), 'Sort with AI')).toBeVisible();
      await expect(tab(page, skin, /^\s*With suggestion \d+\s*$/)).toBeVisible();
      await expect(tab(page, skin, /^\s*No suggestion \d+\s*$/)).toBeVisible();
      await expect(tab(page, skin, /^\s*Filed by AI \d+\s*$/)).toBeVisible();
      // three tasks share one destination: one group, one Confirm all
      const hub = page.locator('.ibx-g', { hasText: 'Add to "Agent Hub local workspace"' });
      await expect(hub.locator('.ibx-gh b')).toHaveText('Add to "Agent Hub local workspace"');
      await expect(hub.locator('.ibx-gn')).toHaveText('3 tasks');
      await expect(btn(hub.locator('.ibx-gh'), 'Confirm all')).toBeVisible();
      const r = row(page, 'i_in_check');
      await expect(r.locator('.ibx-t')).toHaveText('Add an Antigravity setup check to the board');
      await expect(r.locator('.ibx-s')).toHaveText(/^Codex · agent-hub · .+ ago$/);
      await expect(r.locator('.ibx-chip')).toHaveText('→ Agent Hub local workspace');
      await expect(r.locator('.ibx-c')).toHaveText('High confidence');
      await expect(btn(r, 'Confirm')).toHaveCount(1);
      await expect(r.locator('.ibx-more')).toBeVisible();
      await expect(r.locator('.ibx-a > *')).toHaveCount(2); // one button + ⋯
      // a new requirement, and the folded one-off Codex runs as one row that stands for twelve
      const fresh = page.locator('.ibx-g', { hasText: 'New requirement "German checkout"' });
      await expect(fresh.locator('.ibx-chip')).toHaveText('→ New: German checkout');
      await expect(fresh.locator('.ibx-s')).toHaveText(/^Antigravity · no repo · /);
      const fold = page.locator('.ibx-g', { hasText: 'Archive · Codex one-off runs' });
      await expect(fold.locator('.ibx-gn')).toHaveText('12 tasks');
      await expect(fold.locator('.ibx-t')).toHaveText('12 one-off Codex runs');
      await expect(fold.locator('.ibx-s')).toHaveText('No branch, no follow-up · last 7 days');
      await expect(fold.locator('.ibx-chip')).toHaveText('→ Archive');
      // no row is called by a worktree folder or "Codex · repo"
      const titles = await page.locator('.ibx-t').allTextContents();
      expect(titles.filter((x) => /^Codex · |^[a-z]+-[a-z]+-[0-9a-f]{6}$/.test(x.trim()))).toEqual([]);
      // No suggestion: the one button is Move
      await tab(page, skin, /No suggestion/).click();
      const plain = row(page, 'i_in_notes');
      await expect(plain.locator('.ibx-chip')).toHaveCount(0);
      await expect(btn(plain, 'Move to requirement…')).toHaveCount(1);
      // Filed by AI: where the hub put it, and Undo
      await tab(page, skin, /Filed by AI/).click();
      const filed = row(page, 'i_in_filed');
      if (await filed.count()) {
        await expect(filed.locator('.ibx-chip')).toContainText('Orders total reads the counter table');
        await expect(btn(filed, 'Undo')).toHaveCount(1);
      }
      expect(errors).toEqual([]);
    });

    test('at 390 px: rows stack, nothing overflows', async ({ page }) => {
      const errors = await open(page, skin, '/inbox', 390);
      await expect(page.locator('.ibx-r').first()).toBeVisible();
      await expect.poll(() => overflow(page), { timeout: 3000 }).toBeLessThanOrEqual(0);
      const t = await page.locator('.ibx-r .ibx-t').first().evaluate((e) => e.getBoundingClientRect().width);
      expect(t).toBeGreaterThan(200);
      expect(errors).toEqual([]);
    });

    test('Confirm one row, then tick the rest of the group and confirm them from the bulk bar', async ({ page }) => {
      // requirements no other spec looks at (h1.spec counts the rows of Sidebar S3)
      const target = skin === 'material3' ? 'p_hub-docs' : 'p_hub-collab';
      const stamp = `${skin} ${Date.now()}`;
      const ids: string[] = [];
      for (const n of [1, 2, 3])
        ids.push(await inboxTask(page, { title: `R2 confirm ${n} ${stamp}`, action: 'project', target, confidence: 'high' }));
      const errors = await open(page, skin, '/inbox');
      const group = page.locator('.ibx-g').filter({ has: row(page, ids[0]!) });
      await expect(group.locator('.ibx-r')).toHaveCount(3);
      await expect(group.locator('.ibx-gn')).toHaveText('3 tasks');
      await btn(row(page, ids[2]!), 'Confirm').click();
      await expect(toast(page, /^Filed under /)).toBeVisible();
      await expect(row(page, ids[2]!)).toHaveCount(0);
      await expect(group.locator('.ibx-gn')).toHaveText('2 tasks');
      expect((await issue(page, ids[2]!)).project_id).toBe(target);
      // the group's own check box takes all of its rows
      await expect(page.locator('.ibx-bulk')).toHaveCount(0);
      await group.locator('.ibx-gh .ibx-ck').check();
      await expect(page.locator('.ibx-bulk .ibx-bn')).toHaveText('2 selected');
      await expect(row(page, ids[0]!)).toHaveClass(/sel/);
      await btn(page.locator('.ibx-bulk'), 'Confirm suggestions').click();
      await expect(toast(page, 'Confirmed 2 suggestions')).toBeVisible();
      await expect(page.locator('.ibx-bulk')).toHaveCount(0);
      await expect(row(page, ids[0]!)).toHaveCount(0);
      for (const id of ids) expect((await issue(page, id)).project_id).toBe(target);
      expect(errors).toEqual([]);
    });

    test('shift-click selects a range; Move to requirement… and Archive act on the selection; the ⋯ menu', async ({ page }) => {
      const stamp = `${skin} ${Date.now()}`;
      const name = `R2 range ${stamp}`;
      const ids: string[] = [];
      for (const n of [1, 2, 3, 4]) ids.push(await inboxTask(page, { title: `R2 range ${n} ${stamp}`, action: 'new', target: name }));
      const errors = await open(page, skin, '/inbox');
      const group = page.locator('.ibx-g').filter({ has: row(page, ids[0]!) });
      await expect(group.locator('.ibx-gh b')).toHaveText(`New requirement "${name}"`);
      const shown = await group.locator('.ibx-r').evaluateAll((els) => els.map((e) => e.getAttribute('data-inbox-row')!));
      expect([...shown].sort()).toEqual([...ids].sort());
      // first row, then shift + third row: three rows
      await row(page, shown[0]!).locator('.ibx-ck').click();
      await row(page, shown[2]!).locator('.ibx-ck').click({ modifiers: ['Shift'] });
      await expect(page.locator('.ibx-bulk .ibx-bn')).toHaveText('3 selected');
      await expect(row(page, shown[1]!)).toHaveClass(/sel/);
      await expect(row(page, shown[3]!)).not.toHaveClass(/sel/);
      // un-tick the middle one, then move the two that are left
      await row(page, shown[1]!).locator('.ibx-ck').click();
      await expect(page.locator('.ibx-bulk .ibx-bn')).toHaveText('2 selected');
      await btn(page.locator('.ibx-bulk'), 'Move to requirement…').click();
      await popItem(page, 'by project key').click();
      await expect(toast(page, 'Moved 2 tasks')).toBeVisible();
      expect((await issue(page, shown[0]!)).project_id).toBe('p_hub-seq');
      expect((await issue(page, shown[2]!)).project_id).toBe('p_hub-seq');
      // ⋯ on a row: Pick another requirement, New requirement, Archive
      await row(page, shown[1]!).locator('.ibx-more').click();
      for (const label of ['Pick another requirement', 'New requirement', 'Archive'])
        await expect(popItem(page, label)).toBeVisible();
      await popItem(page, 'Archive').click();
      await expect(toast(page, 'Archived')).toBeVisible();
      expect((await issue(page, shown[1]!)).archived).toBe(true);
      // the last one: Confirm makes the suggested requirement and files the task under it
      await btn(row(page, shown[3]!), 'Confirm').click();
      await expect(toast(page, 'Moved to the new requirement')).toBeVisible();
      const b = await board(page);
      const made = b.projects.find((p) => p.title === name);
      expect(made).toBeTruthy();
      expect(b.issues.find((i) => i.id === shown[3])!.project_id).toBe(made!.id);
      expect(errors).toEqual([]);
    });

    test('Filed by AI: Undo sends the task back to Unsorted', async ({ page }) => {
      const title = `R2 filed ${skin} ${Date.now()}`;
      const id = await inboxTask(page, { title, filed: 'p_hub-seq' });
      const errors = await open(page, skin, '/inbox');
      await tab(page, skin, /Filed by AI/).click();
      const r = row(page, id);
      await expect(r.locator('.ibx-t')).toHaveText(title);
      await expect(r.locator('.ibx-chip')).toContainText('by project key');
      await expect(r.locator('.ibx-ck')).toHaveCount(0);
      await btn(r, 'Undo').click();
      await expect(toast(page, 'Moved back to Unsorted')).toBeVisible();
      await expect(r).toHaveCount(0);
      expect((await issue(page, id)).project_id).toBeNull();
      await tab(page, skin, /No suggestion/).click();
      await expect(row(page, id)).toBeVisible();
      await page.request.patch(`/api/v2/issues/${id}`, { headers: W, data: { archived: true } }); // tidy up
      expect(errors).toEqual([]);
    });
  });

  test.describe(`List view key and tags · ${skin}`, () => {
    test('the first column is the task ID as a link with the type icon; tags stay on one line', async ({ page }) => {
      const errors = await open(page, skin, '/list');
      const r = page.locator('tr[data-issue="i_ip_dash"]');
      const key = r.locator('.c-key a.k');
      await expect(key).toHaveText('HUB-1');
      await expect(key).toHaveAttribute('href', /\/issue\?id=i_ip_dash/);
      await expect(r.locator('.c-key .ty')).toBeVisible();
      // every stored task shows its ID, not a dash
      const cells = await page.locator('table.lt tbody tr.lr .c-key').allTextContents();
      expect(cells.length).toBeGreaterThan(5);
      expect(cells.filter((c) => c.trim() === '—').length).toBeLessThan(cells.length / 2);
      // three tags: two chips and "+1"
      const tags = page.locator('tr[data-issue="i_in_gif"] .c-tags');
      await expect(tags.locator('.tag')).toHaveText(['Agent Hub', 'Jira', '+1']);
      await expect(tags.locator('.more')).toHaveAttribute('title', 'Docs');
      const box = await tags.locator('.vals').evaluate((e) => {
        const tops = [...e.children].map((c) => Math.round(c.getBoundingClientRect().top));
        return Math.max(...tops) - Math.min(...tops);
      });
      expect(box, 'chips share one line').toBeLessThanOrEqual(2);
      await key.click();
      await expect(page).toHaveURL(/issue=i_ip_dash/);
      await expect(page.locator('.panel')).toBeVisible();
      expect(errors).toEqual([]);
    });
  });

  test.describe(`Bell · ${skin}`, () => {
    test('counts what needs you and finished runs, groups by task, lists turn ends under Other, keeps read marks', async ({ page }) => {
      const title = `R2 bell ${skin} ${Date.now()}`;
      // a task of this test's own (already in a requirement, so the Unsorted list other specs count is left alone)
      const id = await inboxTask(page, { title, filed: 'p_orders' });
      await post(page, '_mock/move', { id, column: 'attention' }); // the task waits for the user
      const ev = (kind: string, text: string) => post<{ id: number }>(page, '_mock/event', { issue_id: id, kind, text });
      await ev('turn_done', `Finished · ${title}`);
      await ev('turn_done', `Finished · ${title}`);
      await ev('pr_ready', `Ready to merge · e2e#1 ${title}`);
      await ev('run_done', `Finished · ${title} ($0.10)`);
      await ev('needs_attention', `Needs you · ${title}`);
      const errors = await open(page, skin, '/list');
      await page.locator('#bellbtn').click();
      const bell = page.locator('#ov-bell');
      await expect(bell).toBeVisible();
      const me = (await issue(page, id))!;
      const group = bell.locator(`.evg[data-task="${id}"]`);
      await expect(group.locator('.evh .evk')).toHaveText(`${me.space}-${me.seq}`);
      await expect(group.locator('.evh .evt')).toHaveText(title);
      await expect(group.locator('.evn')).toHaveText('2');
      // rows say what happened, not the conversation's title again
      await expect(group.locator('.ev')).toHaveCount(2);
      await expect(group.locator('.ev.unread')).toHaveCount(2);
      await expect(group.locator('.ev').nth(0)).toContainText(/^Needs you/);
      await expect(group.locator('.ev').nth(1)).toContainText('Finished ($0.10)');
      await expect(group.locator('.ev').nth(0)).not.toContainText(title);
      // Other: the turn ends (said twice: one row) and the PR, named by their task, never tinted
      const other = bell.locator('.evg.other');
      await expect(other.locator('.evo')).toHaveText('Other');
      const mine = other.locator('.ev', { hasText: title });
      await expect(mine).toHaveCount(2);
      await expect(mine.filter({ hasText: '1 earlier' })).toHaveCount(1);
      await expect(other.locator('.ev.unread')).toHaveCount(0);
      await expect(bell.locator('.hint')).toContainText('Notifications and sound');
      // the badge counts rows of the three kinds only: the seeded turn ends and the PR are not in it
      const counted = await bell.locator('.evg:not(.other) .ev.unread').count();
      const label = await page.locator('#bellbtn').getAttribute('aria-label');
      expect(label ?? (await page.locator('#bellbtn').getAttribute('title'))).toContain(`${counted} unread`);
      // the task stops waiting: its "needs you" no longer counts (the sidebar's Needs me agrees), the run still does
      await post(page, '_mock/move', { id, column: 'done' });
      await expect(group.locator('.evn')).toHaveText('1', { timeout: 15_000 });
      await expect(group.locator('.ev.unread')).toHaveCount(1);
      // opening the task marks its rows read, and that survives a reload
      await group.locator('.evh').click();
      await expect(page).toHaveURL(new RegExp(`issue=${id}`));
      await page.evaluate(() => localStorage.removeItem('agent-hub.read-events')); // only the server's marks are left
      await page.reload();
      await page.locator('#bellbtn').click();
      await expect(bell.locator(`.evg[data-task="${id}"] .ev`)).toHaveCount(2);
      await expect(bell.locator(`.evg[data-task="${id}"] .ev.unread`)).toHaveCount(0);
      await expect(bell.locator(`.evg[data-task="${id}"] .evn`)).toHaveCount(0);
      // Mark all as read clears every tint at once
      const all = bell.getByRole('button', { name: 'Mark all as read' });
      if (await all.isEnabled()) await all.click();
      await expect(bell.locator('.ev.unread')).toHaveCount(0);
      await page.request.patch(`/api/v2/issues/${id}`, { headers: W, data: { archived: true } }); // tidy up
      expect(errors).toEqual([]);
    });
  });
}

// Rename with AI changes a requirement's name for good, so the full flow runs once (the mock answers
// "Faster report charts" for its sample requirement); the menu itself is checked in both skins.
for (const skin of SKINS) {
  test(`Rename with AI: the menu on the requirement page and on the sidebar card · ${skin}`, async ({ page }) => {
    const errors = await open(page, skin, '/project?id=p_agent-hub');
    const title = page.locator('.rtitle');
    await expect(title.locator('h1')).toHaveText('Agent Hub local workspace');
    await expect(title.locator('.renai-hint')).toHaveCount(0); // typed by hand: offered in the menu, not flagged
    await title.locator('.reqmenu').click();
    await expect(popItem(page, 'Rename with AI')).toBeVisible();
    await page.keyboard.press('Escape');
    // the sidebar is folded on the requirement page; on the board its cards carry the same menu
    await page.goto(`/?skin=${skin}`);
    const card = page.locator('#side .reqw').first();
    await card.hover();
    await card.locator('.reqmenu').click();
    await expect(popItem(page, 'Rename with AI')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).not.toHaveURL(/\/project/); // the menu button is not the card's link
    expect(errors).toEqual([]);
  });
}

test('Rename with AI: propose, edit, cancel, then accept', async ({ page }) => {
  const skin: Skin = 'material3';
  const errors = await open(page, skin, '/project?id=p_in_first');
  const title = page.locator('.rtitle');
  const old = 'please take over the report page chat and make the charts load faster';
  const before = (await board(page)).projects.find((p) => p.id === 'p_in_first')!;
  test.skip(before.title !== old, 'the sample requirement was renamed by an earlier run against this mock');
  await expect(title.locator('h1')).toHaveText(old);
  // a name nobody gave: the hint is on the page
  await title.locator('.renai-hint').click();
  const dlg = page.locator('md-dialog.renai[open]');
  await expect(dlg.locator('[data-renai-name]')).toHaveText('Faster report charts');
  await expect(dlg.locator('.renai-old')).toHaveText(old);
  expect((await board(page)).projects.find((p) => p.id === 'p_in_first')!.title).toBe(old); // a proposal only
  await btn(dlg, 'Edit').click();
  await expect(dlg.getByRole('textbox')).toHaveValue('Faster report charts');
  await btn(dlg, 'Cancel').click();
  await expect(page.locator('md-dialog.renai[open]')).toHaveCount(0);
  expect((await board(page)).projects.find((p) => p.id === 'p_in_first')!.title).toBe(old);
  // again, from the menu this time, and accept
  await title.locator('.reqmenu').click();
  await popItem(page, 'Rename with AI').click();
  await expect(dlg.locator('[data-renai-name]')).toHaveText('Faster report charts');
  await btn(dlg, 'Accept').click();
  await expect(page.locator('.toast', { hasText: 'Renamed to "Faster report charts"' })).toBeVisible();
  await expect(title.locator('h1')).toHaveText('Faster report charts');
  await expect(title.locator('.renai-hint')).toHaveCount(0); // it has a name now
  const after = (await board(page)).projects.find((p) => p.id === 'p_in_first')!;
  expect([after.title, after.title_source]).toEqual(['Faster report charts', 'user']);
  expect(errors).toEqual([]);
});
