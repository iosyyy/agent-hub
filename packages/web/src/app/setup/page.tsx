import type { Metadata } from 'next';

import { SetupView } from '@/features/setup/SetupView';

export const metadata: Metadata = { title: 'Setup check · Agent Hub' };

export default function Page() {
  return <SetupView />;
}
