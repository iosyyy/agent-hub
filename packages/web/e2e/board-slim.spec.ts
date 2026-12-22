import { expect, type Page, test } from './fixtures';

// Board R1, "the board, slimmer": the bell and a "⋯" menu in the top bar; no breadcrumb or big title on the board
// views; the tabs and the filter controls on one row (agent logos, Filter menu, Group, View menu); the filters that are
// set as removable chips; five equal columns, the empty ones take a drop too; lane headers with done/total and a bar;
// cards without the requirement picker inside a requirement lane and with two tags then "+N"; one Filter button and a
// sheet at phone width. Both skins, against the dev fixture server.
const SKINS = ['board-v2', 'material3'] as const;
type Skin = (typeof SKINS)[number];
const W = { 'X-Agent-Hub': '1', 'Content-Type': 'application/json' };

async function open(page: Page, skin: Skin, path = '/', query = '') {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('agent-hub.theme', '"dark"'));
  await page.goto(`${path}?skin=${skin}${query}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  if (skin === 'material3') {
    await page.waitForFunction(() => !!customElements.get('md-menu') && !!customElements.get('md-outlined-text-field'));
    await page.evaluate(() => document.fonts.ready);
  }
  return errors;
}

async function newIssue(page: Page, title: string) {
  const r = await page.request.post('/api/v2/issues', { headers: W, data: { title, then: 'todo', repo: 'agent-hub' } });
  expect(r.ok()).toBeTruthy();
  return ((await r.json()) as { issue_id: string }).issue_id;
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const skin of SKINS) {
  test.describe(`board R1 · ${skin}`, () => {
    test('head: no breadcrumb or big title; tabs and filter controls share one row', async ({ page }) => {
      test.setTimeout(60_000); // four pages
      await page.setViewportSize({ width: 1440, height: 900 });
      const errors = await open(page, skin);
      await expect(page.locator('.card').first()).toBeVisible();
      for (const [path, name] of [
        ['/', 'Board'],
        ['/list', 'List'],
        ['/prs', 'PRs & CI'],
        ['/timeline', 'Timeline'],
      ] as const) {
        if (path !== '/') await page.goto(`${path}?skin=${skin}`);
        const head = page.locator('#main .bhead');
        await expect(head).toBeVisible();
        await expect(page.locator('#main .crumb')).toHaveCount(0);
        // the page still has its name as a heading, for screen readers only
        const h1 = page.getByRole('heading', { level: 1, name, exact: true });
        await expect(h1).toHaveCount(1);
        expect((await h1.boundingBox())!.width).toBeLessThanOrEqual(1);
        const tabs = (await head.locator(skin === 'material3' ? 'md-tabs' : '.tabs').boundingBox())!;
        if (path === '/prs') {
          await expect(head.locator('.fbar')).toHaveCount(0);
          // the PRs page has no tag after the tabs: its counts are in the section titles (design T4)
          await expect(head.locator('.bhx .tag')).toHaveCount(0);
          await expect(page.locator('.td-sect').first()).toContainText(/· \d+/);
          continue;
        }
        if (path === '/timeline') {
          // the timeline's controls share the mode chips' row under the tabs (design U1)
          await expect(head.locator('.fbar')).toHaveCount(0);
          await expect(page.locator('.tmhead .pchip')).toHaveText(['Important', 'All', 'By task']);
          await expect(page.locator('.tmhead #filterbtn')).toHaveText('Filter');
          const chip = (await page.locator('.tmhead .pchip').first().boundingBox())!;
          const btn = (await page.locator('.tmhead #filterbtn').boundingBox())!;
          expect(Math.abs(chip.y + chip.height / 2 - (btn.y + btn.height / 2))).toBeLessThanOrEqual(1);
          continue;
        }
        const ctl = (await head.locator('.fctl').boundingBox())!;
        // same row: the controls start right of the tabs and overlap them vertically
        expect(ctl.x).toBeGreaterThan(tabs.x + tabs.width);
        expect(ctl.y).toBeLessThan(tabs.y + tabs.height);
        expect(ctl.y + ctl.height).toBeGreaterThan(tabs.y);
        // the row is the avatar stack, Filter, [Group on the board], View
        await expect(head.locator('.fctl .agents .agav').first()).toBeVisible();
        await expect(head.locator('#filterbtn')).toHaveText('Filter');
        await expect(head.locator('#viewbtn')).toHaveText('View');
        await expect(head.locator('#facet-group')).toHaveCount(path === '/' ? 1 : 0);
        await expect(head.locator('.fchips')).toHaveCount(0); // nothing set: no second row
      }
      expect(errors).toEqual([]);
    });

    test('agent logos side by side; a click filters, the ring marks it, the tooltip names it', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const errors = await open(page, skin);
      const avs = page.locator('.fctl .agents .agav');
      await expect(avs.first()).toBeVisible();
      const boxes = await avs.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.right, r.width, r.height]));
      expect(boxes.length).toBeGreaterThan(1);
      for (let n = 1; n < boxes.length; n++) expect(boxes[n]![0], 'no logo covers another').toBeGreaterThanOrEqual(boxes[n - 1]![1]!);
      for (const b of boxes) expect(Math.abs(b[2]! - b[3]!), 'round').toBeLessThanOrEqual(1);
      const gemini = page.locator('.fctl .agav[data-agent="gemini"]');
      await expect(gemini).toHaveAttribute('title', 'Gemini');
      await expect(gemini).toHaveAttribute('aria-pressed', 'false');
      await gemini.click();
      await expect(page).toHaveURL(/agent=gemini/);
      await expect(gemini).toHaveAttribute('aria-pressed', 'true');
      expect(await gemini.evaluate((e) => getComputedStyle(e).boxShadow)).not.toBe('none');
      await expect(page.locator('.fchips .fchip .fcl')).toHaveText(['Gemini']);
      await gemini.click();
      await expect(page).not.toHaveURL(/agent=/);
      expect(errors).toEqual([]);
    });

    test('Filter menu: text filter first ("/" opens and focuses it), then Repo / Priority / Tag with a count', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const errors = await open(page, skin);
      await expect(page.locator('.card').first()).toBeVisible();
      const btn = page.locator('#filterbtn');
      await btn.click();
      const pop = page.getByRole('dialog', { name: 'Filter', exact: true });
      await expect(pop).toBeVisible();
      await expect(pop.locator('.frow .fl')).toHaveText(['Repo', 'Priority', 'Tag']);
      // the popover sits under the button, inside the window
      const [bb, pb] = [(await btn.boundingBox())!, (await pop.boundingBox())!];
      expect(pb.y).toBeGreaterThanOrEqual(bb.y + bb.height);
      expect(pb.x + pb.width).toBeLessThanOrEqual(1440);
      // Repo is a picker next to its row; the choice shows in the row, in the count and as a chip
      await pop.locator('#facet-repo').click();
      await page.locator('.pal.pop .it', { hasText: /^h5/ }).click();
      await expect(page).toHaveURL(/repo=h5/);
      await expect(pop).toBeVisible();
      await expect(pop.locator('#facet-repo .fv')).toHaveText('h5');
      await expect(btn.locator('.fcount')).toHaveText('1');
      await expect(page.locator('.fchips .fchip .fcl')).toHaveText(['Repo: h5']);
      await pop.locator('#facet-prio').click();
      await page.locator('.pal.pop .it', { hasText: 'High' }).click();
      await expect(page).toHaveURL(/prio=high/);
      await expect(btn.locator('.fcount')).toHaveText('2');
      // a set row clears on the next click
      await pop.locator('#facet-repo').click();
      await expect(page).not.toHaveURL(/repo=/);
      await expect(btn.locator('.fcount')).toHaveText('1');
      // Esc closes the menu and nothing else
      await page.keyboard.press('Escape');
      await expect(pop).toHaveCount(0);
      await expect(page).toHaveURL(/prio=high/);
      await page.locator('.fchips .fclear').click();
      await expect(page).not.toHaveURL(/prio=/);
      // "/" opens the menu with the cursor in the text filter; typing filters the board
      await page.locator('.brand').focus();
      await page.keyboard.press('/');
      await expect(pop).toBeVisible();
      await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.keep ?? '')).toBe('filter');
      await page.keyboard.type('checkout');
      await expect(page).toHaveURL(/q=checkout/);
      await expect(page.locator('.fchips .fchip .fcl')).toHaveText(['Contains: checkout']);
      await expect(btn.locator('.fcount')).toHaveText('1');
      // a press outside closes it
      await page.locator('.lheads').click({ position: { x: 200, y: 4 } });
      await expect(pop).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test('active filters: one removable chip each, then Clear', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const errors = await open(page, skin, '/', '&agent=gemini&prio=high&active=1');
      const chips = page.locator('.fchips .fchip .fcl');
      await expect(chips).toHaveText(['Gemini', 'Priority: High', 'Only in progress']);
      await expect(page.locator('#filterbtn .fcount')).toHaveText('2'); // the two filters; Only in progress is a View choice
      // the chip row is its own row under the tabs
      const [row, tabs] = [(await page.locator('.fchips').boundingBox())!, (await page.locator('.bhrow').boundingBox())!];
      expect(row.y).toBeGreaterThanOrEqual(tabs.y + tabs.height);
      await page.getByRole('button', { name: 'Remove Priority: High' }).click();
      await expect(page).not.toHaveURL(/prio=/);
      await expect(page).toHaveURL(/agent=gemini/);
      await expect(chips).toHaveText(['Gemini', 'Only in progress']);
      await page.getByRole('button', { name: 'Clear', exact: true }).click();
      await expect(page).not.toHaveURL(/agent=|active=/);
      await expect(page.locator('.fchips')).toHaveCount(0);
      await expect(page.locator('#filterbtn .fcount')).toHaveCount(0);
      // cleared choices are not brought back by the saved ones
      await page.reload();
      await expect(page.locator('#filterbtn')).toBeVisible();
      await expect(page.locator('.fchips')).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test('View menu: Only in progress and Show archived', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const errors = await open(page, skin);
      await expect(page.locator('.card').first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Only in progress', exact: true })).toHaveCount(0);
      await page.locator('#viewbtn').click();
      const pop = page.getByRole('dialog', { name: 'View', exact: true });
      await expect(pop.locator('.frow .fl')).toHaveText(['Only in progress', 'Show archived']);
      const archived = page.getByRole('button', { name: 'Show archived', exact: true });
      await archived.click();
      await expect(page).toHaveURL(/archived=1/);
      await expect(archived).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.fchips .fchip .fcl')).toHaveText(['Show archived']);
      await expect(page.locator('#filterbtn .fcount')).toHaveCount(0);
      await archived.click();
      await expect(page).not.toHaveURL(/archived=/);
      await page.keyboard.press('Escape');
      await expect(pop).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test('five equal columns: one with no card keeps its place and takes a drop', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const title = `R1 columns ${skin} ${Date.now()}`;
      const id = await newIssue(page, title);
      const errors = await open(page, skin, '/', `&q=${encodeURIComponent(title)}`);
      const card = page.locator(`.card[data-issue="${id}"]`);
      await expect(card).toBeVisible();
      const heads = page.locator('.lheads .lh');
      await expect(heads).toHaveCount(5);
      await expect(page.locator('.lheads .lh.none')).toHaveCount(4);
      const boxes = await heads.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
      expect(Math.max(...boxes.map((b) => b[0]!)) - Math.min(...boxes.map((b) => b[0]!))).toBeLessThanOrEqual(1);
      expect(Math.max(...boxes.map((b) => b[1]!))).toBeLessThan(44); // one line of text
      const lane = page.locator('.lane', { has: card });
      const target = lane.locator('.cell[data-col="review"]');
      const t = (await target.boundingBox())!;
      const from = (await card.locator('.t').boundingBox())!;
      await page.mouse.move(from.x + 10, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(t.x + t.width / 2, t.y + Math.min(t.height, 24) / 2, { steps: 12 });
      await expect(page.locator('.drag-clone')).toHaveCount(1);
      await expect(target).toHaveClass(/drop/);
      await page.mouse.up();
      await expect(lane.locator(`.cell[data-col="review"] .card[data-issue="${id}"]`)).toBeVisible();
      await expect(page.locator('.lheads .lh[data-col="review"]')).not.toHaveClass(/none/);
      // No grouping: the same at a 1310 px window, with nothing to scroll sideways and the heads on one line
      await page.setViewportSize({ width: 1310, height: 760 });
      await page.goto(`/?skin=${skin}&lanes=none`);
      await expect(page.locator('.col .card').first()).toBeVisible();
      const flat = await page.evaluate(() => {
        const b = document.querySelector('.board')!;
        const top = (e: Element) => Math.round(e.querySelector('.colh b')!.getBoundingClientRect().top);
        return { over: b.scrollWidth - b.clientWidth, tops: new Set([...b.querySelectorAll('.col')].map(top)).size };
      });
      expect(flat).toEqual({ over: 0, tops: 1 });
      expect(errors).toEqual([]);
    });

    test('column heads stay on screen when the board scrolls', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 700 });
      const errors = await open(page, skin);
      await expect(page.locator('.card').first()).toBeVisible();
      const top = () =>
        page.evaluate(() => {
          const b = document.querySelector('[data-scroll="board"]')!;
          const h = document.querySelector('.lheads')!;
          return { board: b.getBoundingClientRect().top, heads: h.getBoundingClientRect().top, scroll: b.scrollTop };
        });
      await page.locator('[data-scroll="board"]').evaluate((b) => (b.scrollTop = 500));
      const at = await top();
      expect(at.scroll).toBeGreaterThan(100);
      expect(Math.abs(at.heads - at.board)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
    });

    test('lanes: one mark, title, theme chip, done/total and a 72 px bar; no grey cells; no requirement picker on the cards', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const errors = await open(page, skin);
      await expect(page.locator('.card').first()).toBeVisible();
      const lane = page.locator('.lane', { hasText: 'Jira-style board' }).first();
      const head = lane.locator('.lhd');
      // exactly one mark before the title (a logo or the colour square, not both), then the title and the theme chip
      const parts = await head.evaluate((h) => [...h.children].map((c) => (c.classList.contains('llogo') ? 'mark' : c.classList[0])));
      expect(parts).toEqual(['car', 'mark', 'ln', 'themelbl', 'n', 'lprog']);
      await expect(head.locator('.llogo')).toHaveCount(1);
      await expect(head.locator('.themelbl')).toHaveText('Frontend');
      expect(await head.locator('.themelbl').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgba(0, 0, 0, 0)'); // outlined
      const api = (await (await page.request.get('/api/v2/board')).json()) as { issues: { column: string; project_id: string | null; archived: boolean }[]; projects: { id: string; title: string }[] };
      const pid = api.projects.find((p) => p.title === 'Jira-style board')!.id;
      const mine = api.issues.filter((i) => i.project_id === pid && !i.archived);
      const done = mine.filter((i) => i.column === 'done').length;
      await expect(head.locator('.n')).toHaveText(`${done}/${mine.length}`);
      const bar = (await head.locator('.lprog').boundingBox())!;
      expect(Math.round(bar.width)).toBe(72);
      const fill = (await head.locator('.lprog i').boundingBox())!;
      expect(Math.abs(fill.width - (72 * done) / mine.length)).toBeLessThanOrEqual(1.5);
      // "N waiting for you" stays on the lanes that have some, after the bar; this lane has none
      await expect(head.locator('.w')).toHaveCount(0);
      const waiting = page.locator('.lane', { hasText: 'ACME-1949 V3 release' }).first().locator('.lhd');
      await expect(waiting.locator('.w')).toHaveText(/\d+ waiting for you/);
      expect(await waiting.evaluate((h) => h.lastElementChild?.className)).toBe('w');
      // cells draw nothing of their own: no grey placeholder where a lane has no card in a column
      const cells = await lane.locator('.lrow .cell').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
      expect(new Set(cells)).toEqual(new Set(['rgba(0, 0, 0, 0)']));
      // the lane names the requirement: its cards have no requirement picker; ungrouped they keep it, and so does the panel
      await expect(page.locator('.lane .card .proj, .lane .card md-assist-chip.reqchip')).toHaveCount(0);
      await lane.locator('.card').first().click();
      await expect(page.locator('.panel')).toContainText('Jira-style board');
      await page.keyboard.press('Escape');
      await page.locator('#facet-group').click();
      await page.locator('.pal.pop .it', { hasText: 'No grouping' }).click();
      await expect(page).toHaveURL(/lanes=none/);
      expect(await page.locator('.col .card .proj, .col .card md-assist-chip.reqchip').count()).toBeGreaterThan(0);
      await page.locator('#facet-group').click();
      await page.locator('.pal.pop .it', { hasText: 'Requirement' }).click();
      await expect(page).not.toHaveURL(/lanes=/);
      expect(errors).toEqual([]);
    });

    test('a card shows two tags, then "+N" with the rest in its tooltip', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const title = `R1 tags ${skin} ${Date.now()}`;
      const id = await newIssue(page, title);
      const board = (await (await page.request.get('/api/v2/tags')).json()) as { tags: { id: string; name: string }[] };
      const three = board.tags.slice(0, 3);
      expect(three).toHaveLength(3);
      const r = await page.request.patch(`/api/v2/issues/${id}/meta`, { headers: W, data: { tags: three.map((t) => t.id) } });
      expect(r.ok()).toBeTruthy();
      const errors = await open(page, skin, '/', `&q=${encodeURIComponent(title)}`);
      const tags = page.locator(`.card[data-issue="${id}"] .tags`);
      await expect(tags.locator('.lbl')).toHaveText(three.slice(0, 2).map((t) => t.name));
      await expect(tags.locator('.tag.more')).toHaveText('+1');
      await expect(tags.locator('.tag.more')).toHaveAttribute('title', three[2]!.name);
      expect(errors).toEqual([]);
    });

    test('top bar: the bell and a "⋯" menu with language, theme, skin and banners', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const errors = await open(page, skin);
      await expect(page.locator('.card').first()).toBeVisible();
      // right of the search: [board-v2's New task,] the bell and the menu button; the four option buttons are rows now
      await expect(page.locator('.top .opt-ic')).toHaveCount(0);
      const more = page.locator('#morebtn');
      await expect(more).toBeVisible();
      const [bell, mb] = [(await page.locator('#bellbtn').boundingBox())!, (await more.boundingBox())!];
      expect(mb.x).toBeGreaterThan(bell.x);
      expect(1440 - (mb.x + mb.width)).toBeLessThan(40);
      for (const id of ['langbtn', 'themebtn', 'skinbtn', 'dmbtn']) await expect(page.locator(`#${id}`)).toBeHidden();
      await more.click();
      await expect(page.locator('#langbtn')).toHaveText(/Language: English/);
      await expect(page.locator('#themebtn')).toHaveText(/Theme: Dark/);
      await expect(page.locator('#skinbtn')).toHaveText(new RegExp(`Skin: ${skin === 'material3' ? 'Material 3' : 'board-v2'}`));
      await expect(page.locator('#dmbtn')).toHaveText(/Banners on/);
      // theme and banners toggle in place (the menu stays open)
      await page.locator('#themebtn').click();
      await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'dark');
      await expect(page.locator('#themebtn')).toHaveText(/Theme: System/);
      await page.locator('#dmbtn').click();
      await expect(page.locator('#dmbtn')).toHaveText(/Banners off/);
      expect(await page.evaluate(() => localStorage.getItem('agent-hub.danmaku'))).toBe('false');
      await page.locator('#dmbtn').click();
      await expect(page.locator('#dmbtn')).toHaveText(/Banners on/);
      // the skin row previews the other skin
      const other = skin === 'material3' ? 'board-v2' : 'material3';
      await page.locator('#skinbtn').click();
      await expect(page.locator('html')).toHaveAttribute('data-skin', other);
      await expect(page).toHaveURL(new RegExp(`skin=${other}`));
      expect(errors).toEqual([]);
    });

    test('phone: the tabs and one Filter button; the controls open in a sheet', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const errors = await open(page, skin);
      await expect(page.locator('.board').first()).toBeVisible();
      await expect(page.locator('.fctl')).toHaveCount(0);
      await expect(page.locator(skin === 'material3' ? 'md-tabs' : '.tabs')).toBeVisible();
      const btn = page.locator('#filtersheet');
      await expect(btn).toBeVisible();
      await expect(btn).toHaveText('Filter');
      // the button sits on the tab row
      const [tb, bb] = [(await page.locator(skin === 'material3' ? 'md-tabs' : '.tabs').boundingBox())!, (await btn.boundingBox())!];
      expect(bb.y).toBeLessThan(tb.y + tb.height);
      expect(bb.y + bb.height).toBeGreaterThan(tb.y);
      expect(await overflow(page), 'no horizontal overflow at 390').toBeLessThanOrEqual(0);
      await btn.click();
      const sheet = page.getByRole('dialog', { name: 'Filter', exact: true });
      await expect(sheet).toBeVisible();
      await expect(sheet.locator('[data-keep="filter"]')).toBeVisible();
      await expect(sheet.locator('#facet-repo, #facet-prio, #facet-tag')).toHaveCount(3);
      await expect(sheet.locator('.agents .agav[data-agent="gemini"]')).toBeVisible();
      await expect(sheet.locator('#facet-group')).toHaveText('Group: Requirement');
      // the sheet is at the bottom, inside the window
      const sb = (await sheet.boundingBox())!;
      expect(Math.round(sb.y + sb.height)).toBe(844);
      expect(sb.width).toBeLessThanOrEqual(390);
      await sheet.getByRole('button', { name: 'Only in progress', exact: true }).click();
      await expect(page).toHaveURL(/active=1/);
      await sheet.locator('.agav[data-agent="gemini"]').click();
      await expect(page).toHaveURL(/agent=gemini/);
      await sheet.locator('#facet-prio').click();
      await page.locator('.pal.pop .it', { hasText: 'High' }).click();
      await expect(page).toHaveURL(/prio=high/);
      await expect(sheet.locator('#facet-prio .fv')).toHaveText('High');
      await sheet.getByRole('button', { name: 'Close' }).click();
      await expect(sheet).toHaveCount(0);
      await expect(btn.locator('.fcount')).toHaveText('3');
      await expect(page.locator('.fchips .fchip .fcl')).toHaveText(['Gemini', 'Priority: High', 'Only in progress']);
      expect(await overflow(page), 'no horizontal overflow with the chips').toBeLessThanOrEqual(0);
      // Esc closes the sheet too
      await btn.click();
      await expect(sheet).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      // the "⋯" menu is there at this width as well
      await page.locator('#morebtn').click();
      await expect(page.locator('#themebtn')).toBeVisible();
      await expect(page.locator('#skinbtn')).toBeVisible();
      expect(errors).toEqual([]);
    });
  });
}
