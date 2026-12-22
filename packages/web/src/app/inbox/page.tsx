import type { Metadata } from 'next';

import { InboxView } from '@/views/InboxView';

export const metadata: Metadata = { title: 'Unsorted · Agent Hub' };

export default function Page() {
  return <InboxView />;
}
