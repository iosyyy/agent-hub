import type { Metadata } from 'next';

import { SpendView } from '@/features/spend/SpendView';

export const metadata: Metadata = { title: 'Usage · Agent Hub' };

/** The page's old address: links and bookmarks to it still work. */
export default function Page() {
  return <SpendView />;
}
