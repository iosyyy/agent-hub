'use client';

import { type TabItem, Tabs } from '@agent-hub/ui';
import { useState } from 'react';

import { t } from '@/i18n';

import { useDiffFiles } from '../changes/queries';
import { type WorkspaceTab, workspaceTabs } from './registry';
import { useWorkspace } from './workspace';

/** The tabs that apply to this workspace, with the changes count on Changes once it is known. */
export function useWorkspaceTabs(wid: string): { tabs: WorkspaceTab[]; items: TabItem[] } {
  const { workspace } = useWorkspace(wid);
  const tabs = workspace
    ? workspaceTabs.filter((tv) => tv.when(workspace as unknown as Record<string, unknown>))
    : [];
  const diff = useDiffFiles(
    wid,
    tabs.some((tv) => tv.id === 'changes'),
  );
  const n = diff.data?.files.length;
  const items = tabs.map((tv) => ({
    id: tv.id,
    label: tv.id === 'changes' && n !== undefined ? `${tv.label} ${n}` : tv.label,
  }));
  return { tabs, items };
}

/** One tab's body. */
export function WorkspaceTabBody({
  tab,
  issueId,
  workspaceId,
}: {
  tab: WorkspaceTab | undefined;
  issueId: string;
  workspaceId: string;
}) {
  if (!tab) return null;
  const C = tab.Component;
  return <C issueId={issueId} workspaceId={workspaceId} />;
}

/**
 * Tab strip + body for one workspace, for the issue panel (`.ws .wtabs`). The panel track drops this under each
 * workspace block (or renders `workspaceTabs` itself); the full-page view (/worktrees/view) uses the parts above.
 */
export function WorkspaceTabsHost({
  issueId,
  workspaceId,
  initial,
}: {
  issueId: string;
  workspaceId: string;
  initial?: string;
}) {
  const { tabs, items } = useWorkspaceTabs(workspaceId);
  const [picked, setPicked] = useState(initial ?? '');
  const tab = tabs.find((tv) => tv.id === picked) ?? tabs[0];
  if (!tabs.length) return null;
  return (
    <div className="wtabs">
      <Tabs items={items} active={tab?.id ?? ''} onChange={setPicked} label={t('Workspace')} />
      <WorkspaceTabBody tab={tab} issueId={issueId} workspaceId={workspaceId} />
    </div>
  );
}
