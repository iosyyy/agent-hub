'use client';

import '../workspace-tabs/styles';

import { Tabs } from '@agent-hub/ui';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';

import { titleText } from '@/views/bits';

import { costLine, useWorkspace, wsKind, wsName } from '../workspace-tabs/workspace';
import { useWorkspaceTabs, WorkspaceTabBody } from '../workspace-tabs/WorkspaceTabsHost';

/**
 * A workspace on its own page: the same tabs as in the issue panel, with room for the diff (docs/api-v3.md § J's
 * changes view). /worktrees/view?wid=<workspace id>&tab=<changes|git|processes|preview|chat>.
 */
export function WorkspacePage() {
  const sp = useSearchParams();
  const router = useRouter();
  const wid = sp.get('wid') ?? '';
  const { workspace, issue, loading } = useWorkspace(wid);
  const { tabs, items } = useWorkspaceTabs(wid);
  const tab = tabs.find((t) => t.id === sp.get('tab')) ?? tabs[0];
  const setTab = (id: string) => {
    const q = new URLSearchParams(sp.toString());
    q.set('tab', id);
    router.replace(`/worktrees/view?${q.toString()}`, { scroll: false });
  };
  if (!workspace) {
    return (
      <>
        <div className="head">
          <div className="crumb">
            <Link className="plain" href="/worktrees">
              Worktree
            </Link>{' '}
            / 工作区
          </div>
          <div className="title">
            <h1>工作区</h1>
          </div>
        </div>
        <div className="page">
          <div className="empty">
            <h3>{loading ? '正在读看板…' : wid ? '找不到这个工作区' : '没有指定工作区'}</h3>
            {loading ? null : (
              <div>它可能已经被删掉，或者看板还没发现它。回到 Worktree 列表重新选一个。</div>
            )}
          </div>
        </div>
      </>
    );
  }
  const run = workspace.run;
  return (
    <>
      <div className="head">
        <div className="crumb">
          <Link className="plain" href="/worktrees">
            Worktree
          </Link>
          {' / '}
          {issue
            ? `${issue.key && issue.key !== '—' ? `${issue.key} ` : ''}${titleText(issue.title)}`
            : '工作区'}
        </div>
        <div className="title wsh">
          <h1>{wsName(workspace)}</h1>
          <span className="tag">
            {workspace.model || '未知模型'} · {wsKind(workspace)}
          </span>
          {workspace.live ? (
            <span className="live">
              <i />
              在跑
            </span>
          ) : null}
          {run ? <span className="tag">{costLine(run.cost_usd, run.budget_usd)}</span> : null}
        </div>
        {items.length ? (
          <Tabs items={items} active={tab?.id ?? ''} onChange={setTab} label="工作区" />
        ) : null}
      </div>
      <div className="page">
        <WorkspaceTabBody tab={tab} issueId={issue?.id ?? ''} workspaceId={wid} />
      </div>
    </>
  );
}
