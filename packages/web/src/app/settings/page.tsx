import type { Metadata } from 'next';

import { SettingsView } from '@/features/settings/SettingsView';

export const metadata: Metadata = { title: '设置 · Agent Hub' };

export default function Page() {
  return <SettingsView />;
}
