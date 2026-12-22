import type { TodayNeed } from '@shared/types';

import { doneStatus, hourBars, needLine, progressText, sinceText, usd, whenText } from './today';

const at = (y: number, m: number, d: number, hh: number, mm: number) =>
  new Date(y, m - 1, d, hh, mm).getTime() / 1000;
const need = (x: Partial<TodayNeed>): TodayNeed => ({
  kind: 'approval',
  issue_id: 'i_1',
  key: 'HUB-7',
  title: 'A task',
  ...x,
});

describe('Today · since you last looked', () => {
  const now = at(2026, 12, 22, 9, 30);
  it('names the day in words for today and yesterday, by date before that', () => {
    expect(whenText(at(2026, 12, 22, 8, 5), now)).toBe('today 08:05');
    expect(whenText(at(2026, 12, 21, 22, 40), now)).toBe('yesterday 22:40');
    expect(whenText(at(2026, 12, 19, 7, 0), now)).toBe('12-19 07:00');
    // just after midnight: 23:59 is yesterday although it is a minute ago
    expect(whenText(at(2026, 12, 21, 23, 59), at(2026, 12, 22, 0, 0))).toBe('yesterday 23:59');
  });
  it('says the last 24 hours until the user has marked once', () => {
    expect(sinceText(null, now)).toBe('Last 24 hours');
    expect(sinceText(at(2026, 12, 21, 22, 40), now)).toBe(
      'Since you last looked (yesterday 22:40)',
    );
  });
});

describe('Today · rows', () => {
  it('an approval names what the agent wants to run; other tools keep their name', () => {
    expect(needLine(need({ tool: 'Bash', summary: 'pnpm db:migrate' }))).toEqual({
      tone: 'warn',
      status: 'Approve',
      text: 'HUB-7 wants to run',
      code: 'pnpm db:migrate',
    });
    expect(needLine(need({ tool: 'Edit', summary: 'src/app.ts' })).code).toBe('Edit src/app.ts');
    expect(needLine(need({ tool: 'WebFetch', summary: '' })).code).toBe('WebFetch');
    expect(needLine(need({ kind: 'dispatch', profile: 'opus' })).text).toBe(
      'HUB-7 wants to start opus',
    );
  });
  it('a question carries the agent’s words, or says it waits', () => {
    expect(needLine(need({ kind: 'question', text: 'Pick design A or B' }))).toMatchObject({
      status: 'Answer',
      text: 'HUB-7 asks: Pick design A or B',
    });
    expect(needLine(need({ kind: 'question', text: '' })).text).toBe(
      'HUB-7 is waiting for your reply',
    );
  });
  it('failed CI names the PR and the failed checks, or counts them', () => {
    const pr = { url: 'https://github.com/acme/acme-h5/pull/12', repo: 'acme/acme-h5', number: 12 };
    expect(needLine(need({ kind: 'ci_failed', pr, fail: 1, failed: ['lint'] }))).toEqual({
      tone: 'bad',
      status: 'CI failed',
      text: "HUB-7's PR #12: lint failed",
    });
    expect(
      needLine(need({ kind: 'ci_failed', pr, fail: 3, failed: ['lint', 'unit', 'e2e'] })).text,
    ).toBe("HUB-7's PR #12: lint, unit failed");
    expect(needLine(need({ kind: 'ci_failed', pr, fail: 1, failed: [] })).text).toBe(
      "HUB-7's PR #12: 1 check failed",
    );
    expect(needLine(need({ kind: 'ci_failed', pr, fail: 2 })).text).toBe(
      "HUB-7's PR #12: 2 checks failed",
    );
  });
  it('maybe stuck says how long it has been quiet; a task without an ID goes by its title', () => {
    expect(needLine(need({ kind: 'stuck', minutes: 42 }))).toEqual({
      tone: 'bad',
      status: 'Maybe stuck',
      text: 'HUB-7 is In progress but quiet for 42 min',
    });
    expect(needLine(need({ kind: 'stuck', minutes: 31, key: '', title: 'Index commit' })).text).toBe(
      'Index commit is In progress but quiet for 31 min',
    );
    expect(needLine(need({ kind: 'stuck', minutes: 31, key: '', title: '' })).text).toMatch(
      /^Untitled is/,
    );
  });
  it('done rows: merged and done in green, entered review in blue', () => {
    expect(doneStatus({ kind: 'merged' })).toEqual({ tone: 'ok', status: 'Merged' });
    expect(doneStatus({ kind: 'done' })).toEqual({ tone: 'ok', status: 'Done' });
    expect(doneStatus({ kind: 'review' })).toEqual({ tone: 'blue', status: 'In review' });
  });
  it('progress as the cards write it', () => {
    expect(progressText('72')).toBe('72%');
    expect(progressText('3/5')).toBe('3/5');
    expect(progressText('140')).toBe('100%');
    expect(progressText(null)).toBe('');
    expect(progressText('soon')).toBe('');
  });
});

describe('Today · spend', () => {
  it('formats dollars', () => {
    expect(usd(6.4)).toBe('$6.40');
    expect(usd(0)).toBe('$0.00');
    expect(usd(undefined)).toBe('$0.00');
  });
  it('draws one bar per hour against the busiest hour; this hour and later are ahead', () => {
    const hours = Array.from({ length: 24 }, (_, h) => (h === 9 ? 2 : h === 10 ? 1 : 0));
    const bars = hourBars(hours, at(2026, 12, 22, 10, 30));
    expect(bars).toHaveLength(24);
    expect(bars[9]).toEqual({ hour: 9, pct: 100, ahead: false });
    expect(bars[10]).toEqual({ hour: 10, pct: 50, ahead: true });
    expect(bars[23]).toEqual({ hour: 23, pct: 0, ahead: true });
    expect(hourBars(Array(24).fill(0), at(2026, 12, 22, 10, 30)).every((b) => b.pct === 0)).toBe(
      true,
    );
  });
  it('draws nothing without hourly data', () => {
    expect(hourBars(undefined, 0)).toEqual([]);
    expect(hourBars([1, 2, 3], 0)).toEqual([]);
  });
});
