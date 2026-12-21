'use client';

import type { Issue } from '@shared/types';
import { useState } from 'react';

import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
import { patchIssueMeta } from '@/lib/api';
import { withIssue } from '@/lib/board';
import { fmtNum } from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';

/** Estimate (Jira story points) in the panel: the number as a button, a small number field while editing (Enter saves,
 *  empty clears, Esc cancels). */
export function EstimateEdit({ issue: i }: { issue: Issue }) {
  const { fixture } = useShell();
  const act = useAction(fixture);
  const [edit, setEdit] = useState<string | null>(null);
  const cur = typeof i.estimate === 'number' ? i.estimate : null;
  if (edit === null)
    return (
      <button
        type="button"
        className="linkbtn est-btn"
        onClick={() => setEdit(cur === null ? '' : fmtNum(cur))}
        title={t('Change estimate')}
      >
        {cur === null ? t('+ Estimate') : t('{v0} pts', { v0: fmtNum(cur) })}
      </button>
    );
  const save = () => {
    const tv = edit.trim();
    setEdit(null);
    const n = tv === '' ? null : Number(tv);
    if (n !== null && (!Number.isFinite(n) || n < 0 || n > 1000)) return;
    if (n === cur) return;
    void act(() => patchIssueMeta(i.id, { estimate: n }), {
      ok: n === null ? t('Estimate cleared') : t('Estimate changed'),
      optimistic: (b) => withIssue(b, i.id, { estimate: n }),
    });
  };
  return (
    <input
      className="est-in"
      type="number"
      min={0}
      max={1000}
      step={0.5}
      value={edit}
      aria-label={t('Estimate (points)')}
      autoFocus
      onChange={(e) => setEdit(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') save();
        if (e.key === 'Escape') setEdit(null);
      }}
    />
  );
}
