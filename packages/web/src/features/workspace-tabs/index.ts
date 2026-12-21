// Workspace tabs shown inside the issue panel for one workspace (Changes / Processes / Preview / Chat …).
// Owned by the workspace UI track; the panel (IssuePanel) only renders whatever is registered here.
import './styles';

export { type WorkspaceTab, type WorkspaceTabProps, workspaceTabs } from './registry';
export { WorkspaceTabBody, WorkspaceTabsHost } from './WorkspaceTabsHost';
