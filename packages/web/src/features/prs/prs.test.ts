import type { BoardPr } from '@shared/types';

import {
  agentShort,
  checksText,
  prAction,
  prKind,
  prMeta,
  prStatus,
  prTime,
  splitPrs,
} from './prs';

const pr = (x: Partial<BoardPr> = {}): BoardPr => ({
  url: 'https://github.com/acme/acme-h5/pull/12',
  repo: 'acme/acme-h5',
  number: 12,
  title: 'Narrow test selection',
  state: 'OPEN',
  draft: false,
  ci: { pass: 9 },
  review: '',
  merge_state: 'CLEAN',
  branch: 'fix/tests',
  updated_at: '2026-12-22T08:00:00Z',
  issue_id: 'i_1',
  owner: { title: 'one', model: 'Opus 5.5', native_id: 'n' },
  ...x,
});

describe('PRs page · state', () => {
  it('names the first thing that holds a PR up', () => {
    expect(prKind(pr({ ci: { pass: 8, fail: 1 }, draft: true }))).toBe('ci_failed');
    expect(prKind(pr({ draft: true, ci: { pending: 2 } }))).toBe('draft');
    expect(prKind(pr({ ci: { pass: 7, pending: 2 }, review: 'APPROVED' }))).toBe('ci_running');
    expect(prKind(pr({ review: 'APPROVED' }))).toBe('mergeable');
    expect(prKind(pr({ review: 'APPROVED', merge_state: 'DIRTY' }))).toBe('review');
    expect(prKind(pr({ review: 'REVIEW_REQUIRED' }))).toBe('review');
    expect(prKind(pr({ review: 'CHANGES_REQUESTED' }))).toBe('review');
    expect(prKind(pr({ ci: {} }))).toBe('review');
    expect(prKind(pr({ state: 'MERGED', ci: { fail: 1 } }))).toBe('merged');
  });
  it('one word and a colour per state', () => {
    expect(
      (['ci_failed', 'review', 'ci_running', 'draft', 'mergeable', 'merged'] as const).map((k) => [
        prStatus(k).label,
        prStatus(k).tone,
      ]),
    ).toEqual([
      ['CI failed', 'bad'],
      ['Needs review', 'warn'],
      ['CI running', 'blue'],
      ['Draft', 'none'],
      ['Mergeable', 'ok'],
      ['Merged', 'ok'],
    ]);
  });
});

describe('PRs page · the second line', () => {
  it('writes the checks in words', () => {
    expect(checksText(pr({ ci: { pass: 8, fail: 1, failed: ['lint'] } }))).toBe(
      'lint 1 failed · 8 passed',
    );
    expect(checksText(pr({ ci: { pass: 0, fail: 3, failed: ['lint', 'unit', 'e2e'] } }))).toBe(
      'lint, unit… 3 failed',
    );
    expect(checksText(pr({ ci: { pass: 5, fail: 2 } }))).toBe('2 failed · 5 passed');
    expect(checksText(pr({ ci: { pass: 7, pending: 2 } }))).toBe('7/9 passed, 2 running');
    expect(checksText(pr({ ci: { pass: 9 } }))).toBe('CI passed');
    expect(checksText(pr({ ci: {} }))).toBe('');
  });
  it('lists checks, review state, diff size and the agent; a draft says only that; a merged one nothing', () => {
    expect(prMeta(pr({ ci: { pass: 8, fail: 1, failed: ['lint'] } }))).toEqual([
      'lint 1 failed · 8 passed',
      'Opus',
    ]);
    expect(
      prMeta(
        pr({ additions: 412, deletions: 88, owner: { title: '', model: 'gpt-6.3-astra', native_id: 'n' } }),
      ),
    ).toEqual(['CI passed', '+412 −88', 'Codex']);
    expect(prMeta(pr({ review: 'CHANGES_REQUESTED', merge_state: 'DIRTY' }))).toEqual([
      'CI passed',
      'Changes requested',
      'Conflicts',
      'Opus',
    ]);
    expect(prMeta(pr({ draft: true, ci: { pass: 3 } }))).toEqual(['Draft', 'Opus']);
    expect(
      prMeta(pr({ review: 'APPROVED', owner: { title: '', model: '', native_id: 'n' } })),
    ).toEqual(['CI passed', 'Approved']);
    expect(prMeta(pr({ state: 'MERGED' }))).toEqual([]);
  });
  it('the agent in one word', () => {
    expect(agentShort('Opus 5.5')).toBe('Opus');
    expect(agentShort('claude-sonnet-5-5')).toBe('Sonnet');
    expect(agentShort('Fable 5.2')).toBe('Fable');
    expect(agentShort('Codex gpt-6.3')).toBe('Codex');
    expect(agentShort('gemini-test-pro')).toBe('Gemini');
    expect(agentShort('', 'gemini')).toBe('Gemini');
    expect(agentShort('', 'claude')).toBe('Claude');
    expect(agentShort('', '')).toBe('');
  });
});

describe('PRs page · the one action', () => {
  it('opens GitHub: the failed check, the changes, or the PR to merge there', () => {
    const base = 'https://github.com/acme/acme-h5/pull/12';
    expect(
      prAction(pr({ ci: { fail: 1, log_url: 'https://github.com/acme/acme-h5/runs/1' } })),
    ).toMatchObject({ label: 'View log', href: 'https://github.com/acme/acme-h5/runs/1' });
    expect(prAction(pr({ ci: { fail: 1 } }))?.href).toBe(`${base}/checks`);
    // a check page that is not a web address is never linked
    expect(prAction(pr({ ci: { fail: 1, log_url: 'javascript:alert(1)' } }))?.href).toBe(
      `${base}/checks`,
    );
    expect(prAction(pr())).toMatchObject({ label: 'Review', href: `${base}/files` });
    expect(prAction(pr({ review: 'APPROVED' }))).toMatchObject({ label: 'Merge…', href: base });
    expect(prAction(pr({ draft: true }))).toBeNull();
    expect(prAction(pr({ ci: { pending: 1 } }))).toBeNull();
    expect(prAction(pr({ state: 'MERGED' }))).toBeNull();
    expect(prAction(pr({ url: 'javascript:alert(1)' }))).toBeNull();
  });
});

describe('PRs page · sections', () => {
  it('needs you first (failed CI, then waiting for review), open, merged; newest first', () => {
    const a = pr({ url: 'a', updated_at: '2026-12-22T01:00:00Z' });
    const b = pr({ url: 'b', ci: { fail: 1 }, updated_at: '2026-12-21T01:00:00Z' });
    const c = pr({ url: 'c', updated_at: '2026-12-22T05:00:00Z' });
    const d = pr({ url: 'd', draft: true, updated_at: '2026-12-22T02:00:00Z' });
    const e = pr({ url: 'e', ci: { pending: 1 }, updated_at: '2026-12-22T06:00:00Z' });
    const m1 = pr({ url: 'm1', state: 'MERGED', merged_at: '2026-12-20T00:00:00Z' });
    const m2 = pr({ url: 'm2', state: 'MERGED', merged_at: '2026-12-21T00:00:00Z' });
    const s = splitPrs([a, b, c, d, e], [m1, m2]);
    expect(s.needs.map((p) => p.url)).toEqual(['b', 'c', 'a']);
    expect(s.open.map((p) => p.url)).toEqual(['e', 'd']);
    expect(s.merged.map((p) => p.url)).toEqual(['m2', 'm1']);
  });
  it('reads the time a PR last changed, the merge time for a merged one', () => {
    expect(prTime(pr({ updated_at: '2026-12-22T08:00:00Z' }))).toBe(
      Date.parse('2026-12-22T08:00:00Z') / 1000,
    );
    expect(
      prTime(pr({ state: 'MERGED', merged_at: '2026-12-21T00:00:00Z', updated_at: '2026-12-22T08:00:00Z' })),
    ).toBe(Date.parse('2026-12-21T00:00:00Z') / 1000);
    expect(prTime(pr({ updated_at: '' }))).toBe(0);
  });
});
