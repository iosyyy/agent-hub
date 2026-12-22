import type { Metadata } from 'next';

import { SpendView } from '@/features/spend/SpendView';

export const metadata: Metadata = { title: 'Spend · Agent Hub' };

export default function Page() {
  return <SpendView />;
}
