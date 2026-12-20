'use client';

import type { Issue } from '@shared/types';
import { useState } from 'react';

import { useShell } from '@/components/shell-context';
import { patchIssueMeta } from '@/lib/api';
import { withIssue } from '@/lib/board';
import { fmtNum } from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';

/** 估算 (Jira story points) in the panel: the number as a button, a small number field while editing (Enter saves,
 *  empty clears, Esc cancels). */
export function EstimateEdit({ issue: i }: { issue: Issue }) {
  const { fixture } = useShell();
  const act = useAction(fixture);
  const [edit, setEdit] = useState<string | null>(null);
  const cur = typeof i.estimate === 'number' ? i.estimate : null;
  if (edit === null)
    return (
      <button type="button" className="linkbtn est-btn" onClick={() => setEdit(cur === null ? '' : fmtNum(cur))} title="改估算">
        {cur === null ? '＋ 估算' : `${fmtNum(cur)} 点`}
      </button>
    );
  const save = () => {
    const t = edit.trim();
    setEdit(null);
    const n = t === '' ? null : Number(t);
    if (n !== null && (!Number.isFinite(n) || n < 0 || n > 1000)) return;
    if (n === cur) return;
    void act(() => patchIssueMeta(i.id, { estimate: n }), { ok: n === null ? '已清空估算' : '已改估算', optimistic: (b) => withIssue(b, i.id, { estimate: n }) });
  };
  return (
    <input
      className="est-in"
      type="number"
      min={0}
      max={1000}
      step={0.5}
      value={edit}
      aria-label="估算（点数）"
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
