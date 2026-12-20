'use client';

import { useSkin } from '../lib/skin';

export type ProgressTone = 'ok' | 'warn' | 'bad';
export const TONE_VAR: Record<ProgressTone, string> = { ok: 'var(--green)', warn: 'var(--yellow)', bad: 'var(--red)' };

/** `value` is 0..1. board-v2: the draft's `.b > i` bar; material3: md-linear-progress. */
export function LinearProgress({ value, tone = 'ok', label }: { value: number; tone?: ProgressTone; label?: string }) {
  const skin = useSkin();
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  if (skin === 'material3') return <md-linear-progress value={v} aria-label={label} />;
  return (
    <span className="b" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} aria-label={label}>
      <i style={{ width: `${Math.round(v * 100)}%`, background: TONE_VAR[tone] }} />
    </span>
  );
}
