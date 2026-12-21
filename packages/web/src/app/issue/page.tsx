import type { Metadata } from 'next';

import { IssuePageView } from '@/views/IssuePage';

export const metadata: Metadata = { title: '任务 · Agent Hub' };

export default function Page() {
  return <IssuePageView />;
}
