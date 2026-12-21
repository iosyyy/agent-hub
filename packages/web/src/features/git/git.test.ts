import type { GitStatus } from '../workspace-tabs/types';
import { ciText, disabledWhy, NEVER_MERGE, stateLines } from './git';

const base: GitStatus = {
  repo: 'agent-hub',
  dir: '/d',
  branch: 'hub/x',
  base: 'main',
  base_ref: 'origin/main',
  ahead: 3,
  behind: 1,
  dirty: [
    { path: 'a.css', status: 'M' },
    { path: 'new.py', status: '??' },
  ],
  rebase_in_progress: false,
  conflicts: [],
  remote: true,
  remote_branch: false,
  pr: null,
  can: { push: true, pr_create: true, pr_update: false, rebase: false, merge: false },
  merge_blocked: NEVER_MERGE(),
};

describe('git header rules', () => {
  it('state lines: not pushed, no PR; then a draft PR with pending CI', () => {
    expect(stateLines(base)).toEqual([
      { tone: 'yellow', text: 'The branch is not pushed yet' },
      { tone: 'grey', text: 'No PR yet' },
    ]);
    const pr = stateLines({
      ...base,
      remote_branch: true,
      pr: {
        url: 'https://x/pull/41',
        number: 41,
        state: 'OPEN',
        draft: true,
        title: 'T',
        ci: { pending: 3 },
        review: '',
      },
    });
    expect(pr[0]).toEqual({ tone: 'green', text: 'Pushed to origin/hub/x' });
    expect(pr[1]).toEqual({
      tone: 'yellow',
      text: '#41 T',
      href: 'https://x/pull/41',
      after: ' · Draft · CI: 3 running',
    });
  });

  it('says why each button is off; merge is always off with the rule', () => {
    const w = disabledWhy(base);
    expect(w.push).toBeUndefined();
    expect(w.prCreate).toBeUndefined();
    expect(w.rebase).toBe('There are uncommitted changes; commit before rebasing');
    expect(w.merge).toBe('By your rules, PRs are not merged');
    expect(
      disabledWhy({ ...base, ahead: 0, can: { ...base.can, pr_create: false } }).prCreate,
    ).toBe('No new commits compared with the target branch');
    expect(
      disabledWhy({ ...base, remote: false, can: { ...base.can, push: false, pr_create: false } })
        .push,
    ).toBe('No origin remote');
    expect(
      disabledWhy({ ...base, rebase_in_progress: true, can: { ...base.can, push: false } }).rebase,
    ).toBe('A rebase is already unfinished');
  });

  it('CI text', () => {
    expect(ciText({ fail: 2, pass: 5 })).toBe('CI: 2 failed');
    expect(ciText({ pass: 7 })).toBe('CI passed');
    expect(ciText({})).toBe('');
  });
});
