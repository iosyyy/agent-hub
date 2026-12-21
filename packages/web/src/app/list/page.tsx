import type { Metadata } from 'next';

import { ListView } from '@/views/ListView';

export const metadata: Metadata = { title: 'List · Agent Hub' };

export default function Page() {
  return <ListView />;
}
