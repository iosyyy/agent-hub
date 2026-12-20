import type { Metadata } from 'next';
import { Suspense } from 'react';

import { WorkspacePage } from '@/features/worktrees/WorkspacePage';

export const metadata: Metadata = { title: '工作区 · Agent Hub' };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <WorkspacePage />
    </Suspense>
  );
}
