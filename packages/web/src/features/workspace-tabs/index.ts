// Workspace tabs shown inside the issue panel for one workspace (改动 / 进程 / 预览 / 聊天 …).
// Owned by the workspace UI track; the panel (IssuePanel) only renders whatever is registered here.
import './styles';

export { type WorkspaceTab, type WorkspaceTabProps, workspaceTabs } from './registry';
export { WorkspaceTabBody, WorkspaceTabsHost } from './WorkspaceTabsHost';
