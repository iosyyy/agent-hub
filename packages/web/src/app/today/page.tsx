import type { Metadata } from 'next';

import { TodayView } from '@/features/today/TodayView';

export const metadata: Metadata = { title: 'Today · Agent Hub' };

export default function Page() {
  return <TodayView />;
}
