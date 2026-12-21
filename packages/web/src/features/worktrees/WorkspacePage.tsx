'use client';

import '../workspace-tabs/styles';

import { Tabs } from '@agent-hub/ui';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';

import { t } from '@/i18n';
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
  const tab = tabs.find((tv) => tv.id === sp.get('tab')) ?? tabs[0];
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
            {t('/ Workspace')}
          </div>
          <div className="title">
            <h1>{t('Workspace')}</h1>
          </div>
        </div>
        <div className="page">
          <div className="empty">
            <h3>
              {loading
                ? t('Reading the board…')
                : wid
                  ? t('Workspace not found')
                  : t('No workspace given')}
            </h3>
            {loading ? null : (
              <div>
                {t(
                  'It may have been deleted, or the board has not found it yet. Go back to the worktree list and pick one.',
                )}
              </div>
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
            : t('Workspace')}
        </div>
        <div className="title wsh">
          <h1>{wsName(workspace)}</h1>
          <span className="tag">
            {workspace.model || t('Unknown model')} · {wsKind(workspace)}
          </span>
          {workspace.live ? (
            <span className="live">
              <i />
              {t('Active')}
            </span>
          ) : null}
          {run ? <span className="tag">{costLine(run.cost_usd, run.budget_usd)}</span> : null}
        </div>
        {items.length ? (
          <Tabs items={items} active={tab?.id ?? ''} onChange={setTab} label={t('Workspace')} />
        ) : null}
      </div>
      <div className="page">
        <WorkspaceTabBody tab={tab} issueId={issue?.id ?? ''} workspaceId={wid} />
      </div>
    </>
  );
}
