'use client';

import type { Pr } from '@shared/types';
import { useState } from 'react';

import { t } from '@/i18n';
import { prLabel, prStatusText } from '@/lib/board';
import { safeUrl } from '@/lib/urls';

/** Closed and merged PRs listed before "N more": a long-running task collects many. */
export const PAST_PRS = 2;

/** Open PRs first, then the past ones, newest first. */
export function orderPrs(prs: Pr[]): { open: Pr[]; past: Pr[] } {
  const by = [...prs].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const isPast = (p: Pr) => p.state === 'MERGED' || p.state === 'CLOSED';
  return { open: by.filter((p) => !isPast(p)), past: by.filter(isPast) };
}

/** A task's PRs with their state (the task panel and the task page): every open one, the latest past ones, "N more". */
export function PrList({ prs, linkClass }: { prs: Pr[]; linkClass: string }) {
  const [all, setAll] = useState(false);
  const { open, past } = orderPrs(prs);
  const shown = [...open, ...(all ? past : past.slice(0, PAST_PRS))];
  const rest = prs.length - shown.length;
  return (
    <>
      {shown.map((x) => (
        <span key={x.url} className="ppr">
          <a
            className={linkClass}
            href={safeUrl(x.url)}
            target="_blank"
            rel="noopener noreferrer"
            title={prLabel(x)}
          >
            #{x.number}
          </a>{' '}
          {x.state === 'MERGED' ? t('Merged') : x.state === 'CLOSED' ? t('Closed') : prStatusText(x)}
        </span>
      ))}
      {rest > 0 ? (
        <button type="button" className="linkbtn prmore" onClick={() => setAll(true)}>
          {t('{n} more', { n: rest })}
        </button>
      ) : null}
    </>
  );
}
