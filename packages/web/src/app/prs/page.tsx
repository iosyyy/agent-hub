import type { Metadata } from 'next';

import { PrsView } from '@/features/prs/PrsView';

export const metadata: Metadata = { title: 'PRs & CI · Agent Hub' };

export default function Page() {
  return <PrsView />;
}
