import { expect, type Page, test } from './fixtures';

// Timeline (design U1): the important events by default, All and By task; a task's back-to-back repeats are one row with
// × N; the rows that change a task's state are strong, the others quiet.
// Progress: 100% reported while the task is still In progress reads "Wrapping up" next to the bar (the card: at the
// start of its bottom bar; the task page: beside or under the bar).
const SKINS = ['material3', 'board-v2'] as const;

type TlEvent = {
  id: number;
  ts: number;
  kind: string;
  issue_id: string;
  text: string;
  pr?: { url: string; repo: string; number: number; title: string };
  ci?: { fail: number; pass: number; failed: string[] };
  progress?: string;
  detail?: string;
};
type BoardJson = {
  now: number;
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

/** GET /api/v2/events answered with `make`'s events, filtered by `kinds` as the server does. */
async function serveEvents(page: Page, make: (b: BoardJson) => TlEvent[]) {
  await page.route('**/api/v2/events?*', async (route) => {
    const board = (await (await page.request.get('/api/v2/board')).json()) as BoardJson;
    const kinds = (new URL(route.request().url()).searchParams.get('kinds') ?? '').split(',').filter(Boolean);
    const events = make(board).filter((e) => !kinds.length || kinds.includes(e.kind));
    await route.fulfill({ json: { events, next: null } });
  });
}

for (const skin of SKINS) {
  for (const width of [1440, 390] as const) {
    test(`timeline: Important by default, All folds a task's turns, By task groups · ${skin} · ${width}`, async ({ page }) => {
      const errors = watch(page);
      await page.setViewportSize({ width, height: 900 });
      await serveEvents(page, (b) => {
        const [one, two] = [b.issues[0]!, b.issues[1]!];
        const e = (n: number, kind: string, issue_id = one.id, extra: Partial<TlEvent> = {}): TlEvent => ({
          id: 9000 - n,
          ts: b.now - n * 2,
          kind,
          issue_id,
          text: kind,
          ...extra,
        });
        return [
          e(1, 'turn_done'),
          e(2, 'turn_done', two.id),
          e(3, 'progress', one.id, { progress: '72', detail: 'running the tests' }),
          e(4, 'turn_done'),
          e(5, 'needs_attention'),
          e(6, 'turn_done'),
          e(7, 'ci_red', one.id, {
            pr: { url: 'https://github.com/acme/shop/pull/12', repo: 'acme/shop', number: 12, title: 'x' },
            ci: { fail: 1, pass: 8, failed: ['lint'] },
          }),
        ];
      });
      await page.goto(`/timeline?skin=${skin}`);
      await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
      const rows = page.locator('.tmrow');
      const kinds = () => rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-kind')));
      await expect(rows).toHaveCount(2);
      expect(await kinds()).toEqual(['needs_attention', 'ci_red']);
      await expect(rows.nth(1)).toContainText('shop #12');
      await expect(rows.nth(1).locator('.tmd')).toHaveText('lint 1 failed · 8 passed');
      await expect(rows.nth(0).locator('.tmt')).toHaveText(/^\d\d:\d\d$/);

      await page.getByRole('button', { name: 'All', exact: true }).click();
      await expect(page).toHaveURL(/events=all/);
      await expect(rows).toHaveCount(6);
      expect(await kinds()).toEqual(['turn_done', 'turn_done', 'progress', 'needs_attention', 'turn_done', 'ci_red']);
      await expect(rows.nth(0).locator('.tmn')).toHaveText('× 2'); // across another task's row and a progress note
      // a change of state is strong, the rest is quiet: dot size, weight and colour
      const look = await rows.evaluateAll((els) =>
        els.map((el) => {
          const cs = getComputedStyle(el.querySelector('.tms')!);
          return { weight: Number(cs.fontWeight), color: cs.color, dot: el.querySelector<HTMLElement>('.tmdot')!.offsetWidth };
        }),
      );
      expect(look[0]!.weight).toBeLessThan(look[3]!.weight);
      expect(look[0]!.dot).toBeLessThan(look[3]!.dot);
      expect(look[0]!.color).not.toBe(look[3]!.color);

      // the choice survives a visit to another page
      await page.goto(`/settings?skin=${skin}`);
      await page.goto(`/timeline?skin=${skin}`);
      await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');

      await page.getByRole('button', { name: 'By task' }).click();
      await expect(page.locator('.tmbox [data-task]')).toHaveCount(2);
      await expect(page.locator('.tmbox [data-task]').first().locator('.tmrow')).toHaveCount(5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    });
  }

  test(`timeline: Show earlier pages back to the end; a row opens its task · ${skin}`, async ({ page }) => {
    const errors = watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/timeline?events=all&skin=${skin}`); // the mock's own history: more than two pages
    const older = page.getByRole('button', { name: 'Show earlier' });
    const days = page.locator('.tmbox [data-day]');
    await expect(older).toBeEnabled();
    const before = await days.count();
    await older.click();
    await expect.poll(() => days.count()).toBeGreaterThan(before);
    await expect
      .poll(async () => {
        if (await older.count()) await older.click({ timeout: 500 }).catch(() => {}); // it leaves with the last page
        return older.count();
      })
      .toBe(0);
    await page.locator('.tmrow a').first().click();
    await expect(page).toHaveURL(/issue=/);
    await expect(page.locator('.panel')).toBeVisible();
    expect(errors).toEqual([]);
  });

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
    await expect(card.locator('.meta .prog')).toHaveText('Wrapping up'); // instead of the number
    await expect(card.locator('.cprog')).toHaveAttribute('aria-label', 'Progress 100% · Wrapping up');
    await expect(card.locator('.cprog')).toHaveAttribute('aria-valuenow', '100');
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
    // (the number itself gives way to this card's sub-task count; the bar says it)
    await expect(page.locator(`.card[data-issue="${id}"] .cprog`)).toHaveAttribute('aria-label', 'Progress 100%');
    await expect(page.locator(`.card[data-issue="${id}"]`)).not.toContainText('Wrapping up');
    await page.goto(`/issue?id=${encodeURIComponent(id)}&skin=${skin}`);
    const row = page.locator('.ipside .ipf', { hasText: 'Progress' });
    await expect(row).toContainText('100%');
    await expect(row).not.toContainText('Wrapping up');
  });
}
