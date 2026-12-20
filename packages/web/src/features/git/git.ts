// Pure helpers for the git header: state lines and why a button is disabled (docs/api-v3.md § G).
import type { CiCounts } from '@shared/types';

import type { GitStatus } from '../workspace-tabs/types';

export const NEVER_MERGE = '按你的规矩不合并 PR';

export const trackedDirty = (s: GitStatus) => s.dirty.filter((d) => d.status !== '??');

export function ciText(ci: CiCounts | undefined): string {
  if (!ci) return '';
  if (ci.fail) return `CI 失败 ${ci.fail} 项`;
  if (ci.pending) return `CI ${ci.pending} 项进行中`;
  if (ci.pass) return 'CI 通过';
  return '';
}

export const PR_STATE: Record<string, string> = {
  OPEN: '打开',
  MERGED: '已合并',
  CLOSED: '已关闭',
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
  if (!s.remote) out.push({ tone: 'grey', text: '这个仓库没有 origin 远端，不能推送和建 PR' });
  else if (!s.branch) out.push({ tone: 'red', text: '当前不在任何分支上（detached HEAD）' });
  else if (s.remote_branch) out.push({ tone: 'green', text: `已推到 origin/${s.branch}` });
  else out.push({ tone: 'yellow', text: '分支还没推到远端' });
  if (s.pr) {
    const bits = [
      s.pr.draft && s.pr.state === 'OPEN' ? '草稿' : (PR_STATE[s.pr.state] ?? s.pr.state),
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
    out.push({ tone: 'grey', text: '还没有 PR' });
  }
  return out;
}

/** Why each git button is off (undefined = on). */
export function disabledWhy(s: GitStatus) {
  const pushWhy = !s.remote
    ? '没有 origin 远端'
    : s.rebase_in_progress
      ? 'rebase 还没结束'
      : !s.branch
        ? '当前不在任何分支上'
        : s.branch === s.base
          ? '不在目标分支上直接推送'
          : undefined;
  const rebaseWhy = s.rebase_in_progress
    ? '已经有一个 rebase 没结束'
    : trackedDirty(s).length
      ? '有没提交的改动，先提交再 rebase'
      : !s.base_ref
        ? '找不到目标分支'
        : undefined;
  const prOpen = s.pr?.state === 'OPEN';
  const prWhy = !s.can.push
    ? (pushWhy ?? '现在不能推送')
    : prOpen
      ? '这个分支已经有打开的 PR'
      : s.ahead <= 0
        ? '比目标分支没有新提交'
        : !s.can.pr_create
          ? '这台电脑没装 gh（GitHub CLI）'
          : undefined;
  return {
    push: s.can.push ? undefined : (pushWhy ?? '现在不能推送'),
    rebase: s.can.rebase ? undefined : (rebaseWhy ?? '现在不能 rebase'),
    prCreate: prWhy,
    prUpdate: s.can.pr_update ? undefined : '这个分支没有打开的 PR',
    merge: s.merge_blocked || NEVER_MERGE,
  };
}
