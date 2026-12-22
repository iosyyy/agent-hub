'use client';

import { Button, useSkin } from '@agent-hub/ui';

import { t, tn } from '@/i18n';

import { type Age, ageLabel, type AgeRow, totalSize } from './worktrees';

/** Disk use by how long nothing touched a worktree: what a clean-up can free, and what stays. A row filters the list;
 *  its button starts the dry run for everything in it that can go. */
export function IdleCard({
  rows,
  age,
  busy,
  partial,
  onAge,
  onClean,
}: {
  rows: AgeRow[];
  age: Age | null;
  busy: boolean;
  /** Some sizes are still being measured. */
  partial: boolean;
  onAge: (a: Age | null) => void;
  onClean: (paths: string[]) => void;
}) {
  const m3 = useSkin() === 'material3';
  const max = Math.max(1, ...rows.map((r) => r.kb));
  return (
    <section className="wt-idle" aria-label={t('Disk use by last use')}>
      <div className="wt-idleh">
        <h2>{t('Disk use by last use')}</h2>
        <span className="wt-key">
          <i className="can" />
          {t('Can clean up')}
        </span>
        <span className="wt-key">
          <i />
          {t('Stays')}
        </span>
      </div>
      {rows.map((r) => (
        <div className={age === r.age ? 'wt-age on' : 'wt-age'} key={r.age}>
          <button
            type="button"
            className="wt-agel"
            aria-pressed={age === r.age}
            onClick={() => onAge(age === r.age ? null : r.age)}
          >
            {ageLabel(r.age)}
          </button>
          <span
            className="wt-ageb"
            role="img"
            aria-label={t('{can} of {all} can be cleaned up', {
              can: totalSize(r.canKb, false),
              all: totalSize(r.kb, false),
            })}
          >
            {r.canKb > 0 ? <i className="can" style={{ width: `${(r.canKb / max) * 100}%` }} /> : null}
            {r.kb > r.canKb ? <i style={{ width: `${((r.kb - r.canKb) / max) * 100}%` }} /> : null}
          </span>
          <span className="wt-agen">
            {totalSize(r.kb, partial)} · {tn(r.count, '{n} worktree', '{n} worktrees')}
          </span>
          <span className="wt-agec">
            {r.can.length ? (
              <Button
                variant={m3 ? 'text' : 'secondary'}
                onClick={() => onClean(r.can)}
                disabled={busy}
              >
                {t('Clean up {n}…', { n: r.can.length })}
              </Button>
            ) : null}
          </span>
        </div>
      ))}
    </section>
  );
}
