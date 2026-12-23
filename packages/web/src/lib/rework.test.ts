import type { Issue, Pr, Rework, ReworkRound, Workspace } from '@shared/types';

import { prMark, prRows, reworkBadge, troubled } from './rework';

const NOW = new Date(2026, 0, 5, 14, 0).getTime() / 1000;
const round = (n: number, state: ReworkRound['state'], x: Partial<ReworkRound> = {}): ReworkRound => ({
  n, state, at: NOW, since: NOW, ended_at: null, kind: 'ci', text: '', checks: [], comments: 0, conflict: false, ...x,
});
const pr = (x: Partial<Pr> = {}): Pr => ({
  url: 'https://github.com/example/shop/pull/43', repo: 'example/shop', number: 43, title: 'Coupons', state: 'OPEN', draft: false,
  ci: { pass: 3, fail: 0, pending: 0 }, review: '', merge_state: 'CLEAN', branch: 'hub/coupon', updated_at: '', ...x,
});
const red = { pass: 1, fail: 2, pending: 0, failed: ['e2e', 'lint'] };
const ws = (p: Pr, rework: Partial<Rework> | null, state = 'done') =>
  ({ id: 'w', source: rework ? 'hub-run' : 'desktop', prs: [p],
    run: rework ? { state, rework: { on: true, max: 3, stopped: false, why: '', rounds: [], ...rework } } : null }) as unknown as Workspace;
const texts = (w: Workspace) => prRows(w, 'Claude').map((r) => `${r.tone} ${r.text}${r.quote ? ` "${r.quote}"` : ''}`);
const badge = (w: Workspace, ci_red = false) => reworkBadge({ workspaces: [w], ci_red } as unknown as Issue);

describe('the PR card', () => {
  it('a failed check, nothing sent yet', () => {
    const w = ws(pr({ ci: red }), { on: false });
    expect(texts(w)).toEqual(['bad CI failed: e2e, lint']);
    expect(prMark(w.prs[0]!)).toEqual({ text: '2 checks failed', tone: 'bad' });
    expect(badge(w, true)).toMatchObject({ text: 'CI failed', tone: 'bad', title: 'e2e, lint' });
  });

  it('a round at work: the check\'s message goes with what was sent, the reviewer\'s words with the review', () => {
    const ci = round(1, 'fixing', { checks: ['e2e'], text: 'e2e: no message' });
    expect(texts(ws(pr({ ci: red }), { rounds: [ci] }, 'running'))).toEqual([
      'bad CI failed: e2e', 'blue Round 1: sent to Claude, being fixed "e2e: no message"',
    ]);
    const review = round(2, 'fixing', { kind: 'review', comments: 2, text: 'Round it' });
    const w = ws(pr({ review: 'CHANGES_REQUESTED' }), { rounds: [round(1, 'fixed', { checks: ['e2e'] }), review] });
    expect(texts(w)).toEqual([
      'ok Round 1: CI failed, fixed', 'bad The review left 2 comments "Round it"', 'blue Round 2: Claude is done, waiting for the checks',
    ]);
    expect(badge(w)).toEqual({ text: 'Rework 2/3', tone: 'blue' });
  });

  it('all fixed: merge, or wait for the reviewer', () => {
    const rounds = [round(1, 'fixed', { checks: ['e2e'] }), round(2, 'fixed', { kind: 'review', comments: 2 })];
    const w = ws(pr(), { rounds });
    expect(texts(w)).toEqual([
      'ok Round 1: CI failed, fixed', 'ok Round 2: 2 review comments, addressed', 'ok All checks passed, waiting for you to merge',
    ]);
    expect(badge(w)).toEqual({ text: 'Can be merged', tone: 'ok' });
    // GitHub keeps "changes requested" until the reviewer looks again: that is not a new problem
    const again = ws(pr({ review: 'CHANGES_REQUESTED', merge_state: 'BLOCKED' }), { rounds });
    expect(texts(again).at(-1)).toBe('ok All checks passed, waiting for review');
    expect(badge(again)).toBeNull();
  });

  it('stopped: after the last round, or before it could send anything', () => {
    const bad = (n: number) => round(n, 'failed', { checks: ['e2e'] });
    const w = ws(pr({ ci: { ...red, fail: 1, failed: ['e2e'] } }), { stopped: true, why: 'Same check', rounds: [round(1, 'fixed', { checks: ['lint'] }), bad(2), bad(3)] });
    expect(texts(w)).toEqual([
      'ok Round 1: lint, fixed', 'bad Round 2: e2e still failing', 'bad Round 3: e2e still failing, waiting for you "Same check"',
    ]);
    expect(badge(w, true)).toEqual({ text: 'Not fixed in 3 rounds', tone: 'bad', title: 'Same check' });
    const early = ws(pr({ ci: red }), { stopped: true, why: 'The budget is used up' });
    expect(texts(early)).toEqual(['bad CI failed: e2e, lint', 'bad Stopped, waiting for you "The budget is used up"']);
    expect(badge(early, true)?.text).toBe('Rework stopped');
  });

  it('a conversation of another app has the card only when something is wrong', () => {
    expect(troubled(ws(pr(), null))).toBeUndefined();
    expect(troubled(ws(pr({ state: 'MERGED', ci: red }), null))).toBeUndefined();
    expect(troubled(ws(pr({ merge_state: 'DIRTY' }), null))?.number).toBe(43);
  });

  it('a board from an older hub has no rework field', () => {
    const w = { ...ws(pr(), {}), run: { state: 'done' } } as unknown as Workspace;
    expect(texts(w)).toEqual(['ok All checks passed, waiting for you to merge']);
    expect(badge(w)).toBeNull();
  });
});
