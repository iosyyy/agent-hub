import { expect, type Page, test } from './fixtures';

// Timeline: a conversation ending a turn reads "Turn finished", a task's back-to-back repeats are one row with × N at
// the latest one's time, and turn rows are quieter than the rows that change a task's state.
// Progress: 100% reported while the task is still In progress reads "Wrapping up" next to the bar (the card: at the
// start of its bottom bar; the task page: beside or under the bar).
const SKINS = ['material3', 'board-v2'] as const;

type Ev = { id: number; ts: number; kind: string; ref: string; text: string; major: boolean; seen: boolean };
type BoardJson = {
  now: number;
  events: Ev[];
  issues: { id: string; column: string; title: string; claims?: { progress?: string | null }[] }[];
};

/** Serves the mock's board with `change` applied (the mock itself stays as it is). */
async function patchBoard(page: Page, change: (b: BoardJson) => void) {
  await page.route('**/api/v2/board', async (route) => {
    const headers = { ...route.request().headers() };
    delete headers['if-none-match']; // always the full board, so there is something to change
    const res = await route.fetch({ headers });
    const board = (await res.json()) as BoardJson;
    change(board);
    await route.fulfill({ response: res, json: board });
  });
}

// The board is polled: a request can be in flight when a test ends. Routes are dropped first, so a handler that was
// still waiting for the mock does not fail the finished test ("Response has been disposed").
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

function watch(page: Page) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

for (const skin of SKINS) {
  for (const width of [1440, 390] as const) {
    test(`timeline folds a task's repeats and keeps state changes strong · ${skin} · ${width}`, async ({ page }) => {
      const errors = watch(page);
      await page.setViewportSize({ width, height: 900 });
      await patchBoard(page, (b) => {
        const [one, two] = [b.issues[0]!, b.issues[1]!];
        const e = (n: number, kind: string, text: string, iid = one.id): Ev => ({
          id: 9000 - n,
          ts: b.now - n * 120,
          kind,
          ref: `issue:${iid}`,
          text,
          major: false,
          seen: true,
        });
        b.events = [
          e(1, 'turn_done', 'Turn finished · Cart page'),
          e(2, 'turn_done', 'Turn finished · Search box', two.id),
          e(3, 'turn_done', 'Turn finished · Cart page'),
          e(4, 'turn_done', 'Turn finished · Cart page'),
          e(5, 'needs_attention', 'Needs you · Cart page'),
          e(6, 'turn_done', 'Turn finished · Cart page'),
          e(7, 'ci_red', 'CI failed · shop#12'),
          e(8, 'pr_ready', 'Ready to merge · shop#12'),
        ];
      });
      await page.goto(`/timeline?skin=${skin}`);
      await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
      const rows = page.locator('.tl > div');
      await expect(rows).toHaveCount(6);
      await expect(rows.nth(0)).toContainText('Turn finished · Cart page');
      await expect(rows.nth(0).locator('.tl-n')).toHaveText('× 3');
      await expect(rows.nth(0)).toContainText('2 min ago'); // the latest of the three
      await expect(rows.nth(1).locator('.tl-n')).toHaveCount(0);
      expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-kind')))).toEqual([
        'turn_done',
        'turn_done',
        'needs_attention',
        'turn_done',
        'ci_red',
        'pr_ready',
      ]);
      // turn rows are the quiet ones: smaller, muted text and a smaller dot than a state change
      const look = await rows.evaluateAll((els) =>
        els.map((el) => {
          const cs = getComputedStyle(el);
          const dot = getComputedStyle(el, '::before');
          return { size: parseFloat(cs.fontSize), color: cs.color, dot: parseFloat(dot.width) };
        }),
      );
      const [turn, needs] = [look[0]!, look[2]!];
      expect(turn.size).toBeLessThan(needs.size);
      expect(turn.dot).toBeLessThan(needs.dot);
      expect(turn.color).not.toBe(needs.color);
      expect(look[3]).toEqual(turn);
      expect(look[4]!.size).toBe(needs.size);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), { timeout: 3000 })
        .toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    });
  }

  test(`100% while still In progress reads "Wrapping up" · ${skin}`, async ({ page }) => {
    const errors = watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    let id = '';
    await patchBoard(page, (b) => {
      const i = b.issues.find((x) => (x.claims ?? []).some((c) => c.progress))!;
      id = i.id;
      i.column = 'running';
      for (const c of i.claims ?? []) if (c.progress) c.progress = '100';
    });
    await page.goto(`/?skin=${skin}&lanes=none`);
    await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
    await expect.poll(() => id).not.toBe('');
    const card = page.locator(`.card[data-issue="${id}"]`);
    await expect(card.locator('.meta .prog')).toHaveText('100%'); // the number stays where it was
    const words = card.locator('.cprog-l');
    await expect(words).toHaveText('Wrapping up');
    await expect(card.locator('.cprog')).toHaveAttribute('aria-label', 'Progress 100% · Wrapping up');
    await expect(card.locator('.cprog')).toHaveAttribute('aria-valuenow', '100');
    // the words are whole, on the bar's line at its left end, under the meta row and inside the card
    const box = await card.evaluate((c) => {
      const r = (sel: string) => c.querySelector(sel)!.getBoundingClientRect();
      const [me, w, bar, meta] = [c.getBoundingClientRect(), r('.cprog-l'), r('.cprog'), r('.meta')];
      const l = c.querySelector<HTMLElement>('.cprog-l')!;
      return {
        whole: l.scrollWidth <= l.clientWidth,
        inside: w.right <= me.right && w.bottom <= me.bottom + 0.5 && w.left > me.left,
        onTheBarLine: w.bottom >= bar.bottom - 0.5 && w.top < bar.top,
        underMeta: w.top >= meta.bottom - 0.5,
        atTheStart: Math.abs(w.left - bar.left) <= 1,
      };
    });
    expect(box).toEqual({ whole: true, inside: true, onTheBarLine: true, underMeta: true, atTheStart: true });
    await page.goto(`/issue?id=${encodeURIComponent(id)}&skin=${skin}`);
    const row = page.locator('.ipside .ipf', { hasText: 'Progress' });
    await expect(row).toContainText('100%');
    await expect(row.locator('.ipwrap')).toHaveText('Wrapping up');
    await expect(row.locator('.ipv')).toHaveAttribute('title', 'Progress 100% · Wrapping up');
    await expect(row.locator('[role="progressbar"]')).toHaveAttribute('aria-valuenow', '100');
    expect(errors).toEqual([]);
  });

  test(`progress below 100%, or 100% outside In progress, stays a number · ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let id = '';
    await patchBoard(page, (b) => {
      const i = b.issues.find((x) => (x.claims ?? []).some((c) => c.progress))!;
      id = i.id;
      i.column = 'review';
      for (const c of i.claims ?? []) if (c.progress) c.progress = '100';
    });
    await page.goto(`/?skin=${skin}&lanes=none`);
    await expect.poll(() => id).not.toBe('');
    await expect(page.locator(`.card[data-issue="${id}"] .meta .prog`)).toHaveText('100%');
    await expect(page.locator(`.card[data-issue="${id}"] .cprog-l`)).toHaveCount(0);
    await page.goto(`/issue?id=${encodeURIComponent(id)}&skin=${skin}`);
    const row = page.locator('.ipside .ipf', { hasText: 'Progress' });
    await expect(row).toContainText('100%');
    await expect(row).not.toContainText('Wrapping up');
  });
}
