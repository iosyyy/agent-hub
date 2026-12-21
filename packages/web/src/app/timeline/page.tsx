import type { Metadata } from 'next';

import { TimelineView } from '@/views/PagesViews';

export const metadata: Metadata = { title: 'Timeline · Agent Hub' };

export default function Page() {
  return <TimelineView />;
}
