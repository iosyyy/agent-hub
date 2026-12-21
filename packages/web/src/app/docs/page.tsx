import type { Metadata } from 'next';

import { DocsView } from '@/features/docs/DocsView';

export const metadata: Metadata = { title: 'Docs · Agent Hub' };

export default function Page() {
  return <DocsView />;
}
