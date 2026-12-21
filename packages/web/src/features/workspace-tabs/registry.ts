// The workspace tab registry (re-exported by ./index.ts, which the issue panel imports).
import type { ComponentType } from 'react';

import { t } from '@/i18n';

import { ChangesTab } from '../changes/ChangesTab';
import { ChatTab } from '../chat/ChatTab';
import { GitTab } from '../git/GitTab';
import { PreviewTab } from '../preview/PreviewTab';
import { ProcessesTab } from '../processes/ProcessesTab';
import { hasDir, isHubRun } from './workspace';

export interface WorkspaceTabProps {
  issueId: string;
  workspaceId: string;
}

export interface WorkspaceTab {
  id: string;
  /** Chinese label shown on the tab */
  label: string;
  /** Show the tab for this workspace? (e.g. only git checkouts, only hub runs) */
  when: (workspace: Record<string, unknown>) => boolean;
  Component: ComponentType<WorkspaceTabProps>;
}

export const workspaceTabs: WorkspaceTab[] = [
  // git routes resolve the workspace to a checkout: its worktree, its cwd, or its run's worktree (docs/api-v3.md § G)
  {
    id: 'changes',
    get label() {
      return t('Changes');
    },
    when: hasDir,
    Component: ChangesTab,
  },
  { id: 'git', label: 'Git', when: hasDir, Component: GitTab },
  // processes belong to Agent Hub runs (setup / agent / cleanup / dev, § I)
  {
    id: 'processes',
    get label() {
      return t('Processes');
    },
    when: isHubRun,
    Component: ProcessesTab,
  },
  // the dev server runs the repo's dev script in the workspace directory (§ I)
  {
    id: 'preview',
    get label() {
      return t('Preview');
    },
    when: hasDir,
    Component: PreviewTab,
  },
  // any workspace: continue its conversation as a copy, or start a new chat in its directory (§ K)
  {
    id: 'chat',
    get label() {
      return t('Chat');
    },
    when: (w) => hasDir(w) || !!w.native_id || !!w.chat,
    Component: ChatTab,
  },
];
