'use client';

import './spend.css';

import { t } from '@/i18n';

/** The small "est." beside a figure the tool did not report itself. */
export function Est({ on }: { on: boolean }) {
  return on ? (
    <span
      className="spd-est"
      title={t('Estimated from list prices; a subscription isn\'t billed per token')}
    >
      {t('est.')}
    </span>
  ) : null;
}
