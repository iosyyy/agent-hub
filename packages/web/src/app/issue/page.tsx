import type { Metadata } from 'next';

import { IssuePageView } from '@/views/IssuePage';

export const metadata: Metadata = { title: 'Task · Agent Hub' };

export default function Page() {
  return <IssuePageView />;
}
