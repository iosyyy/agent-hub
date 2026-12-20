import type { Metadata } from 'next';

import { ListView } from '@/views/ListView';

export const metadata: Metadata = { title: '列表 · Agent Hub' };

export default function Page() {
  return <ListView />;
}
