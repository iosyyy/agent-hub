import type { Metadata } from 'next';

import { InboxView } from '@/views/PagesViews';

export const metadata: Metadata = { title: 'Unsorted · Agent Hub' };

export default function Page() {
  return <InboxView />;
}
