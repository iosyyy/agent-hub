import type { Metadata } from 'next';

import { WorktreesView } from '@/features/worktrees/WorktreesView';

export const metadata: Metadata = { title: 'Worktree · Agent Hub' };

export default function Page() {
  return <WorktreesView />;
}
