import type { Theme } from '@agent-hub/ui';

import { t } from './index';

/** A theme's name in the current language. */
export const themeLabel = (th: Theme): string =>
  ({ system: t('System'), light: t('Light'), dark: t('Dark') })[th];
