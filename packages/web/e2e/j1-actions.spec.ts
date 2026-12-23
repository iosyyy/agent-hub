import { expect, type Page, test } from './fixtures';

// Track J1: every board-level action, both skins, against the dev fixture server (scripts/dev/mock_api.py). Each test
// makes its own data (a new issue, a new approval) on top of the mock's seed data (reset before each test).
const SKINS = ['board-v2', 'material3'] as const;
type Skin = (typeof SKINS)[number];
const W = { 'X-Agent-Hub': '1', 'Content-Type': 'application/json' };

async function open(page: Page, skin: Skin, path = '/', query = '') {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  // init scripts also run in the doc iframe, which is sandboxed without allow-same-origin (no localStorage there)
  await page.addInitScript(() => {
    if (window === window.top) localStorage.setItem('agent-hub.theme', '"dark"');
  });
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}skin=${skin}${query}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  if (skin === 'material3') {
    await page.waitForFunction(() => !!customElements.get('md-filled-button') && !!customElements.get('md-dialog'));
    await page.evaluate(() => document.fonts.ready);
  }
  return errors;
}

/** A text field by label in either skin. */
const field = (page: Page, _skin: Skin, label: string) => page.getByRole('textbox', { name: label, exact: true });

const button = (page: Page, text: string) => page.locator('button, md-filled-button, md-outlined-button, md-text-button, md-filled-tonal-button').filter({ hasText: new RegExp(`^\\s*${text}\\s*$`) });

const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });

async function newIssue(page: Page, title: string) {
  const r = await page.request.post('/api/v2/issues', { headers: W, data: { title, then: 'todo', repo: 'agent-hub' } });
  expect(r.ok()).toBeTruthy();
  return ((await r.json()) as { issue_id: string }).issue_id;
}

for (const skin of SKINS) {
  test.describe(`J1 · ${skin}`, () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test('hand a running conversation over to another agent', async ({ page }) => {
      const errors = await open(page, skin);
      const id = await newIssue(page, `J1 hand over ${skin}`);
      await page.request.post(`/api/v2/issues/${id}/dispatch`, { headers: W, data: { profile: 'opus' } });
      await page.goto(`/?skin=${skin}&issue=${id}`);
      const ws = page.locator('.panel .ws');
      await expect(ws).toHaveCount(1);
      await ws.getByText('Hand over…', { exact: true }).click();
      const dlg = page.locator('.runform');
      await expect(dlg.locator('.ho-code')).toContainText('3 commits · 2 uncommitted files');
      await dlg.locator('.who label, .opt', { hasText: 'Codex' }).first().click();
      await dlg.locator('.ho-brief summary').click();
      await expect(dlg.locator('.ho-text')).toContainText('What the user asked');
      // nothing sticks out of the dialog, and its blocks do not touch
      const [a, z] = [await dlg.locator('.ho').boundingBox(), await dlg.locator('.who, .opts').first().boundingBox()];
      expect(z!.y - (a!.y + a!.height)).toBeGreaterThan(20);
      expect(await dlg.locator('.ho').evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      await button(page, 'Stop and hand over').click();
      await expect(toast(page, /Handed over/)).toBeVisible();
      await expect(ws).toHaveCount(2);
      await expect(ws.filter({ hasText: 'Handed over to' })).toHaveCount(1);
      await expect(ws.filter({ hasText: 'Handed over from' })).toHaveCount(1);
      expect(errors).toEqual([]);
    });

    test('create → dispatch → stop', async ({ page }) => {
      const errors = await open(page, skin);
      await expect(page.locator('.card').first()).toBeVisible();
      await page.keyboard.press('c');
      const title = `J1 dispatch test ${skin} ${Date.now()}`;
      await field(page, skin, 'Title').fill(title);
      // the fields are chips now: Profile stays on Any free, Budget opens a one-field popover
      await expect(page.locator('.nt-chip[data-chip="profile"] b')).toHaveText('Any free');
      await page.locator('.nt-chip[data-chip="budget"]').click();
      await field(page, skin, 'Budget cap ($)').fill('2');
      await field(page, skin, 'Budget cap ($)').press('Enter');
      await expect(page.locator('.nt-chip[data-chip="budget"] b')).toHaveText('$2');
      await button(page, 'Create and dispatch.*').click(); // the label carries the ⌘↵ hint
      await expect(toast(page, /Created/)).toBeVisible();
      await expect(page.locator('.panel h2')).toHaveText(title);
      const ws = page.locator('.panel .ws', { hasText: 'Agent Hub dispatch' });
      await expect(ws.locator('.runline')).toContainText(/Running|Queued/);
      await page.locator('.panel .btnrow').getByText('Stop', { exact: true }).click();
      await expect(toast(page, 'Stopped')).toBeVisible();
      await expect(ws.locator('.runline')).toContainText('Stopped');
      // run log of the stopped run
      await ws.getByText(/Run log/).click();
      // the stop is logged as a system line (its text comes from the mock)
      await expect(ws.locator('.runlog .ll.system').first()).toBeVisible();
      await expect(ws.locator('.runlog')).not.toContainText('No output yet');
      expect(errors).toEqual([]);
    });

    test('approvals: allow from the panel (sends the page token)', async ({ page }) => {
      const tool = `Bash-${skin}-${Date.now() % 100000}`;
      const r = await page.request.post('/api/v2/approvals', {
        headers: { ...W, 'X-Agent-Hub-Caller': 'mcp' },
        data: { tool_name: tool, input: { command: 'pnpm vitest run' }, run_id: 'r_appr' },
      });
      expect(r.ok()).toBeTruthy();
      // without the page token the decision is refused
      const { approval } = (await r.json()) as { approval: { id: string } };
      expect((await page.request.post(`/api/v2/approvals/${approval.id}`, { headers: W, data: { decision: 'allow' } })).status()).toBe(403);
      const errors = await open(page, skin, '/', '&issue=i_local_0f0f0f0f');
      const row = page.locator('.panel .box.appr .ap', { hasText: tool });
      await expect(row).toBeVisible();
      await expect(row.locator('pre')).toHaveText('pnpm vitest run');
      await row.locator('button, md-filled-tonal-button').filter({ hasText: /^\s*Allow\s*$/ }).click();
      await expect(toast(page, `Allowed ${tool}`)).toBeVisible();
      await expect(row).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test('drag a card to another column with the mouse (the copy follows the pointer, no toast); Shift+→ moves it on', async ({ page }) => {
      const title = `J1 drag ${skin} ${Date.now()}`;
      const id = await newIssue(page, title);
      const errors = await open(page, skin);
      const card = page.locator(`.card[data-issue="${id}"]`);
      await expect(card).toBeVisible();
      // board design B: lanes per requirement; a card moves between the columns of its own lane
      const lane = page.locator('.lane', { has: card });
      const target = lane.locator('.cell[aria-label="In review"]');
      // the middle of the part of a cell the board shows (cells grow tall when the shared board fills up)
      const visibleMid = () =>
        target.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const row = el.parentElement!.getBoundingClientRect(); // the lane row: its whole height is the drop zone
          const b = el.closest('[data-scroll="board"]')!.getBoundingClientRect();
          const top = Math.max(row.top, b.top + 60);
          const bottom = Math.min(row.bottom, b.bottom - 60, window.innerHeight - 60);
          return { x: r.left + r.width / 2, y: (top + Math.max(top, bottom)) / 2 };
        });
      // records every toast that appears from here on, however short-lived
      await page.evaluate(() => {
        const w = window as unknown as { __toasts: string[] };
        w.__toasts = [];
        new MutationObserver(() => document.querySelectorAll('.toast').forEach((t) => w.__toasts.push(t.textContent ?? ''))).observe(document.body, { childList: true, subtree: true });
      });
      await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      const from = (await card.locator('.t').boundingBox())!;
      const cardBox = (await card.boundingBox())!;
      const { x: x1, y: y1 } = await visibleMid();
      const x0 = from.x + 10;
      const y0 = from.y + from.height / 2;
      await page.mouse.move(x0, y0);
      await page.mouse.down();
      const xm = (x0 + x1) / 2;
      const ym = (y0 + y1) / 2;
      await page.mouse.move(xm, ym, { steps: 12 });
      // mid-drag: an opaque copy follows the pointer exactly (within 2 px), the card dims in place, the cell lights up
      const clone = page.locator('.drag-clone');
      await expect(clone).toHaveCount(1);
      const at = await clone.evaluate((el) => {
        const m = new DOMMatrix(getComputedStyle(el).transform);
        return { left: parseFloat(el.style.left) + m.m41, top: parseFloat(el.style.top) + m.m42, opacity: getComputedStyle(el).opacity };
      });
      expect(Math.abs(at.left + (x0 - cardBox.x) - xm)).toBeLessThanOrEqual(2);
      expect(Math.abs(at.top + (y0 - cardBox.y) - ym)).toBeLessThanOrEqual(2);
      expect(at.opacity).toBe('1');
      await expect(card).toHaveClass(/dragging/);
      // the other tests add cards to the shared board while this one drags: lanes can shift, so aim at the cell
      // where it is now
      await expect(async () => {
        const t = await visibleMid();
        await page.mouse.move(t.x, t.y, { steps: 4 });
        await expect(target).toHaveClass(/drop/, { timeout: 500 });
      }).toPass({ timeout: 5000 });
      await page.mouse.up();
      await expect(clone).toHaveCount(0);
      await expect(lane.locator(`.cell[aria-label="In review"] .card[data-issue="${id}"]`)).toBeVisible();
      await expect(page.locator('.toast')).toHaveCount(0); // no hint on drag start, no success toast after the drop
      await expect(page.locator('.panel')).toHaveCount(0); // the release did not open the card
      await page.locator(`.card[data-issue="${id}"]`).focus();
      await page.keyboard.press('Shift+ArrowRight');
      await expect(lane.locator(`.cell[aria-label="Done"] .card[data-issue="${id}"]`)).toBeVisible();
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => (window as unknown as { __toasts: string[] }).__toasts)).toEqual([]);
      expect(errors).toEqual([]);
    });

    test('Escape during a drag puts the card back; a click without movement opens it', async ({ page }) => {
      const id = await newIssue(page, `J1 drag cancel ${skin} ${Date.now()}`);
      const errors = await open(page, skin);
      const card = page.locator(`.card[data-issue="${id}"]`);
      await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      const b = (await card.locator('.t').boundingBox())!;
      await page.mouse.move(b.x + 10, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + 260, b.y + b.height / 2 + 10, { steps: 10 });
      await expect(page.locator('.drag-clone')).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(page.locator('.drag-clone')).toHaveCount(0);
      await page.mouse.up();
      await expect(page.locator(`.cell[aria-label="To do"] .card[data-issue="${id}"]`)).toBeVisible();
      await expect(page.locator('.panel')).toHaveCount(0);
      await page.locator(`.card[data-issue="${id}"] .t`).click();
      await expect(page.locator('.panel')).toBeVisible();
      expect(errors).toEqual([]);
    });

    test('⌘K searches and opens; actions are listed', async ({ page }) => {
      const errors = await open(page, skin);
      await expect(page.locator('.card').first()).toBeVisible();
      await page.keyboard.press('ControlOrMeta+k');
      const pal = page.locator('.pal[cmdk-root]');
      await expect(pal).toBeVisible();
      await pal.locator('input').fill('merge');
      const hit = pal.locator('.it', { hasText: 'Why h5 PR #3123 cannot merge' });
      await expect(hit).toBeVisible();
      await expect(pal.locator('.it', { hasText: 'New task: "merge"' })).toBeVisible();
      await expect(pal.locator('.it', { hasText: 'Open PRs & CI' })).toBeVisible();
      await hit.click();
      await expect(page).toHaveURL(/issue=i_local_0f0f0f0f/);
      await expect(pal).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test('keyboard: ? help, Esc, J/K focus, G L / G B', async ({ page }) => {
      const errors = await open(page, skin);
      await expect(page.locator('.card').first()).toBeVisible();
      await page.keyboard.press('Shift+?');
      await expect(page.getByText('Keyboard shortcuts').first()).toBeVisible();
      await expect(page.locator('.krow', { hasText: 'Command palette / search' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.krow')).toHaveCount(0);
      await page.keyboard.press('j');
      await expect(page.locator('.card').first()).toBeFocused();
      await page.keyboard.press('j');
      await expect(page.locator('.card').nth(1)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('.panel')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.panel')).toHaveCount(0);
      await page.keyboard.press('g');
      await page.keyboard.press('l');
      await expect(page).toHaveURL(/\/list/);
      await expect(page.locator('table.lt')).toBeVisible();
      await page.keyboard.press('g');
      await page.keyboard.press('b');
      await expect(page).toHaveURL(/\/(\?|$)/);
      expect(errors).toEqual([]);
    });

    test('panel: priority, tag, relation, then list view sorts and filters by them', async ({ page }) => {
      const title = `J1 metadata ${skin} ${Date.now()}`;
      const id = await newIssue(page, title);
      const errors = await open(page, skin, '/', `&issue=${id}`);
      await expect(page.locator('.panel h2')).toHaveText(title);
      await page.locator('.panel .row').filter({ hasText: 'Priority' }).locator('.prio').click();
      await page.locator('.pal.pop .it').filter({ has: page.locator('.prio.urgent') }).click();
      await expect(page.locator('.panel .row').filter({ hasText: 'Priority' }).locator('.prio.urgent')).toBeVisible();
      await page.locator('.panel .row').filter({ hasText: 'Tags' }).getByText('+ Tag').click();
      await page.locator('.pal.pop .it', { hasText: 'Design' }).click();
      await page.keyboard.press('Escape');
      await expect(page.locator('.panel .row').filter({ hasText: 'Tags' }).locator('.lbl', { hasText: 'Design' })).toBeVisible();
      await page.locator('.panel .pmore-b').click(); // Relations sit under More
      await page.locator('.panel .row').filter({ hasText: 'Relations' }).getByText('+ Relation').click();
      await page.locator('.pal.pop input').fill('Catalog card');
      await page.locator('.pal.pop .it', { hasText: 'Catalog card title shrinks to one line at 390px' }).click();
      await expect(toast(page, 'Related (Related)')).toBeVisible();
      await expect(page.locator('.panel .rel', { hasText: 'Catalog card title shrinks to one line at 390px' })).toBeVisible();
      // list view: filter by the tag + priority from the URL, grouped by requirement
      await page.goto(`/list?skin=${skin}&prio=urgent&tag=t_design&group=project&sort=updated&dir=desc`);
      await expect(page.locator(`tr.lr[data-issue="${id}"]`)).toBeVisible();
      for (const p of await page.locator('tr.lr .c-prio .prio').all()) await expect(p).toHaveClass(/urgent/);
      await expect(page.locator('tr.lgh').first()).toBeVisible();
      await page.locator('th', { hasText: 'Title' }).locator('button').click();
      await expect(page).toHaveURL(/sort=title/);
      expect(errors).toEqual([]);
    });
  });

  test(`J1 · ${skin} · Esc in a dialog keeps the issue panel; focus is trapped and returns`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, '/', '&issue=i_hub12');
    await expect(page.locator('.panel h2')).toBeVisible();
    await page.locator('.panel h2').click();
    await page.keyboard.press('c');
    const title = page.getByRole('textbox', { name: 'Title', exact: true });
    await expect(title).toBeVisible();
    if (skin === 'board-v2') {
      await expect(title).toBeFocused();
      await expect(page.locator('main#main')).toHaveAttribute('inert', '');
    }
    await page.keyboard.press('Escape');
    await expect(title).toHaveCount(0);
    await expect(page.locator('.panel h2')).toHaveText('Agent Hub: split the P0 core into modules + security baseline');
    await expect(page.locator('main#main')).not.toHaveAttribute('inert', '');
    expect(errors).toEqual([]);
  });

  test.describe(`J1 · ${skin} · touch`, () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test('cards get a Move to… button that moves them without dragging', async ({ page }) => {
      const title = `J1 touch ${skin} ${Date.now()}`;
      const id = await newIssue(page, title);
      const errors = await open(page, skin);
      const card = page.locator(`.card[data-issue="${id}"]`);
      await card.scrollIntoViewIfNeeded();
      const btn = card.locator('.cmove');
      await expect(btn).toBeVisible();
      await btn.click();
      await page.locator('.pal.pop .it', { hasText: 'In review' }).click();
      await expect(page.locator(`.cell[aria-label="In review"] .card[data-issue="${id}"]`)).toHaveCount(1);
      await expect(page.locator('.toast')).toHaveCount(0); // no success toast
      await expect(page.locator('.panel')).toHaveCount(0); // the button did not open the card
      expect(errors).toEqual([]);
    });
  });

  for (const width of [1440, 390] as const) {
    test(`J1 pages · ${skin} · ${width}: no console errors, no horizontal overflow`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const errors = await open(page, skin, '/', '&issue=i_hub12');
      await page.locator('.panel .pmore-b').click(); // subtasks and relations sit under More
      await expect(page.locator('.panel .box', { hasText: 'Subtasks 2' })).toBeVisible();
      for (const [path, ready] of [
        ['/list', 'table.lt'],
        ['/inbox', '.ibx-r'],
        ['/prs', '.td-row'],
        ['/doc?id=d_7', '.docbar'],
        ['/project?id=p_agent-hub', '.rtitle h1'],
      ] as const) {
        await page.goto(`${path}${path.includes('?') ? '&' : '?'}skin=${skin}`);
        await expect(page.locator(ready).first()).toBeVisible();
        if (width === 390) {
          // measured once layout settles: under a loaded full run the Material elements can upgrade a frame after
          // the first row shows; an overflow that lasts still fails
          await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
              message: `no horizontal overflow at 390 on ${path}`,
              timeout: 3000,
            })
            .toBeLessThanOrEqual(0);
        }
      }
      expect(errors).toEqual([]);
    });
  }
}
