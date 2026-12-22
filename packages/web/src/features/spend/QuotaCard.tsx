'use client';

import type { SpendQuotaVendor } from '@shared/types';

import { AgentLogo } from '@/components/AgentLogo';
import { t } from '@/i18n';

import { quotaTone, vendorLabel, whenText } from './spend';

/** How full each plan's weekly limit is, as the tools themselves reported it. */
export function QuotaCard({ vendors }: { vendors: SpendQuotaVendor[] }) {
  if (!vendors.length) return null;
  return (
    <section className="spd-card spd-q" aria-label={t('Plan quota this week')}>
      {vendors.map((v) => (
        <div className="spd-qv" key={v.vendor}>
          <AgentLogo vendor={v.vendor} size={22} />
          <span className="spd-qt">
            <b>{vendorLabel(v.vendor)}</b>
            <span title={v.tier}>
              {t('${usd} plan', { usd: v.month_usd })}
            </span>
          </span>
          <span
            className={`spd-meter ${quotaTone(v.used)}`}
            role="meter"
            aria-label={t('{name}: weekly limit used', { name: vendorLabel(v.vendor) })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={v.used ?? 0}
          >
            <i style={{ width: `${Math.min(100, v.used ?? 0)}%` }} />
          </span>
          <span className="spd-qn">
            <b>{v.used === null ? '—' : `${Math.round(v.used)}%`}</b>
            <span>
              {v.used === null
                ? t('New week, no reading yet')
                : v.resets_at
                  ? t('Resets {at}', { at: whenText(v.resets_at) })
                  : t('As of {at}', { at: whenText(v.at) })}
            </span>
          </span>
        </div>
      ))}
    </section>
  );
}
