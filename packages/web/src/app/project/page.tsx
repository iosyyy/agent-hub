import type { Metadata } from 'next';

import { ProjectView } from '@/views/ProjectView';

export const metadata: Metadata = { title: '需求 · Agent Hub' };

export default function Page() {
  return <ProjectView />;
}
