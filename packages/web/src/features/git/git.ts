// Pure helpers for the git header: state lines and why a button is disabled (docs/api-v3.md § G).
import type { CiCounts } from '@shared/types';

import { t } from '@/i18n';

import type { GitStatus } from '../workspace-tabs/types';

export const NEVER_MERGE = (): string => t('By your rules, PRs are not merged');

export const trackedDirty = (s: GitStatus) => s.dirty.filter((d) => d.status !== '??');

export function ciText(ci: CiCounts | undefined): string {
  if (!ci) return '';
  if (ci.fail) return t('CI: {fail} failed', { fail: ci.fail });
  if (ci.pending) return t('CI: {pending} running', { pending: ci.pending });
  if (ci.pass) return t('CI passed');
  return '';
}

export const PR_STATE: Record<string, string> = {
  get OPEN() {
    return t('Open');
  },
  get MERGED() {
    return t('Merged');
  },
  get CLOSED() {
    return t('Closed');
  },
};

export type StateLine = {
  tone: 'green' | 'yellow' | 'grey' | 'red';
  text: string;
  href?: string;
  after?: string;
};

/** The two state lines under the branch: remote, then PR. */
export function stateLines(s: GitStatus): StateLine[] {
  const out: StateLine[] = [];
  if (!s.remote)
    out.push({
      tone: 'grey',
      text: t('This repo has no origin remote, so it cannot push or create PRs'),
    });
  else if (!s.branch) out.push({ tone: 'red', text: t('Not on any branch (detached HEAD)') });
  else if (s.remote_branch)
    out.push({ tone: 'green', text: t('Pushed to origin/{branch}', { branch: s.branch }) });
  else out.push({ tone: 'yellow', text: t('The branch is not pushed yet') });
  if (s.pr) {
    const bits = [
      s.pr.draft && s.pr.state === 'OPEN' ? t('Draft') : (PR_STATE[s.pr.state] ?? s.pr.state),
      ciText(s.pr.ci),
    ].filter(Boolean);
    const tone = s.pr.ci?.fail
      ? 'red'
      : s.pr.state === 'OPEN' && !s.pr.ci?.pending
        ? 'green'
        : 'yellow';
    out.push({
      tone: s.pr.state === 'OPEN' ? tone : 'grey',
      text: `#${s.pr.number} ${s.pr.title || ''}`.trim(),
      href: s.pr.url,
      after: ` · ${bits.join(' · ')}`,
    });
  } else {
    out.push({ tone: 'grey', text: t('No PR yet') });
  }
  return out;
}

/** Why each git button is off (undefined = on). */
export function disabledWhy(s: GitStatus) {
  const pushWhy = !s.remote
    ? t('No origin remote')
    : s.rebase_in_progress
      ? t('A rebase is not finished')
      : !s.branch
        ? t('Not on any branch')
        : s.branch === s.base
          ? t('Not pushing directly on the target branch')
          : undefined;
  const rebaseWhy = s.rebase_in_progress
    ? t('A rebase is already unfinished')
    : trackedDirty(s).length
      ? t('There are uncommitted changes; commit before rebasing')
      : !s.base_ref
        ? t('Target branch not found')
        : undefined;
  const prOpen = s.pr?.state === 'OPEN';
  const prWhy = !s.can.push
    ? (pushWhy ?? t('Cannot push now'))
    : prOpen
      ? t('This branch already has an open PR')
      : s.ahead <= 0
        ? t('No new commits compared with the target branch')
        : !s.can.pr_create
          ? t('gh (GitHub CLI) is not installed on this computer')
          : undefined;
  return {
    push: s.can.push ? undefined : (pushWhy ?? t('Cannot push now')),
    rebase: s.can.rebase ? undefined : (rebaseWhy ?? t('Cannot rebase now')),
    prCreate: prWhy,
    prUpdate: s.can.pr_update ? undefined : t('This branch has no open PR'),
    merge: s.merge_blocked || NEVER_MERGE(),
  };
}
