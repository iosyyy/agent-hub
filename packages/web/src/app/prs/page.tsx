import type { Metadata } from 'next';

import { PrsView } from '@/views/PagesViews';

export const metadata: Metadata = { title: 'PR 与 CI · Agent Hub' };

export default function Page() {
  return <PrsView />;
}
