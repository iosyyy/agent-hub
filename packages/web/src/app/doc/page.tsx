import type { Metadata } from 'next';

import { DocView } from '@/views/PagesViews';

export const metadata: Metadata = { title: '文档 · Agent Hub' };

export default function Page() {
  return <DocView />;
}
