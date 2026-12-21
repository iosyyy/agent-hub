import type { Metadata } from 'next';

import { DocView } from '@/views/PagesViews';

export const metadata: Metadata = { title: 'Docs · Agent Hub' };

export default function Page() {
  return <DocView />;
}
