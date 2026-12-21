import type { Metadata } from 'next';
import { Suspense } from 'react';

import { WorkspacePage } from '@/features/worktrees/WorkspacePage';

export const metadata: Metadata = { title: 'Workspace · Agent Hub' };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <WorkspacePage />
    </Suspense>
  );
}
