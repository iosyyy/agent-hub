import type { Metadata } from 'next';

import { InboxView } from '@/views/PagesViews';

export const metadata: Metadata = { title: '未归类 · Agent Hub' };

export default function Page() {
  return <InboxView />;
}
