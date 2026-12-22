'use client';

import { useSkin } from '@agent-hub/ui';
import type { Board, BoardEvent, Issue } from '@shared/types';
import Link from 'next/link';
import { useState } from 'react';

import { t } from '@/i18n';
import { ago, hhmm, keyOfRef } from '@/lib/board';

/** Event kind -> the `.tl` dot class used by both skins (the requirement page's timeline, draft screen 2). */
export function eventTone(kind: string): '' | 'ok' | 'warn' {
  if (
    kind === 'ci_red' ||
    kind === 'attention' ||
    kind === 'needs_attention' ||
    kind === 'run_failed'
  )
    return 'warn';
  if (kind === 'merged' || kind === 'major' || kind === 'run_done' || kind === 'turn_done') return 'ok';
  return '';
}

/** Local calendar day label: Today / Yesterday / M/D (with the year when it is not this year's). */
export function dayLabel(ts: number, now: number): string {
  const d = new Date(ts * 1000);
  const n = new Date(now * 1000);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(n) - start(d)) / 86400000);
  if (diff === 0) return t('Today');
  if (diff === 1) return t('Yesterday');
  const md = t('{v0}/{v1}', { v0: d.getMonth() + 1, v1: d.getDate() });
  return d.getFullYear() === n.getFullYear() ? md : t('{md}, {v0}', { v0: d.getFullYear(), md });
}

/** Events newest first, cut into days. */
export function groupByDay(evs: BoardEvent[], now: number): { day: string; items: BoardEvent[] }[] {
  const out: { day: string; items: BoardEvent[] }[] = [];
  for (const e of evs.slice().sort((a, b) => b.ts - a.ts || b.id - a.id)) {
    const day = dayLabel(e.ts, now);
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(e);
    else out.push({ day, items: [e] });
  }
  return out;
}

const when = (ts: number, now: number) => (now - ts < 3600 ? ago(ts, now) : hhmm(ts));
const clock = (ts: number, now: number) => {
  if (now - ts < 3600) return ago(ts, now);
  const d = new Date(ts * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** Turn-by-turn churn: a session going Needs you -> Finished -> Needs you … (a turn ending reads `turn_done`;
 *  `run_done` is a hub run that finished, and older payloads used it for both). */
const CHURN = new Set(['needs_attention', 'run_done', 'turn_done']);

/** Fold runs of one task's events (newest first) into one row that keeps them: three or more back-to-back turn
 *  events (Needs you / Finished), or two or more identical ones (the same text again, e.g. a repeated Waiting for your approval). */
export function foldChurn(items: BoardEvent[]): { e: BoardEvent; folded: BoardEvent[] }[] {
  const out: { e: BoardEvent; folded: BoardEvent[] }[] = [];
  let i = 0;
  while (i < items.length) {
    const head = items[i]!;
    let j = i + 1;
    // a turn run first, so Needs you / Finished of one task fold as one block even where two of them read the same
    if (CHURN.has(head.kind))
      while (j < items.length && items[j]!.ref === head.ref && CHURN.has(items[j]!.kind)) j++;
    if (j - i < 3) {
      j = i + 1;
      while (j < items.length && items[j]!.ref === head.ref && items[j]!.text === head.text) j++;
    }
    out.push({ e: head, folded: items.slice(i + 1, j) });
    i = j;
  }
  return out;
}

/** The requirement page's timeline: events of the given issues, oldest first. */
export function Timeline({ board, list }: { board: Board; list: Issue[] }) {
  const m3 = useSkin() === 'material3';
  const ids = new Set(list.map((i) => `issue:${i.id}`));
  const evs = board.events.filter((e) => ids.has(e.ref)).sort((a, b) => a.ts - b.ts);
  if (!evs.length)
    return (
      <div
        className="step"
        style={{ color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' }}
      >
        {t('No events yet')}
      </div>
    );
  return (
    <div className="tl">
      {evs.map((e) => (
        <div className={eventTone(e.kind)} key={e.id}>
          {e.text} · {when(e.ts, board.now)}
        </div>
      ))}
    </div>
  );
}

function Row({ board, e, muted }: { board: Board; e: BoardEvent; muted: React.CSSProperties }) {
  const iid = e.ref.slice('issue:'.length);
  const key = keyOfRef(board, e.ref);
  return (
    <div className={eventTone(e.kind)}>
      <Link className="plain" href={`/timeline?issue=${encodeURIComponent(iid)}`}>
        {e.text}
      </Link>
      <span style={muted}>
        {' · '}
        {key && !e.text.includes(key) ? `${key} · ` : ''}
        {clock(e.ts, board.now)}
      </span>
    </div>
  );
}

/** The board's Timeline tab: every event of the shown issues, newest first, one block per day; a row opens its task. */
export function BoardTimeline({ board, list }: { board: Board; list: Issue[] }) {
  const m3 = useSkin() === 'material3';
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  const ids = new Set(list.map((i) => `issue:${i.id}`));
  const days = groupByDay(
    board.events.filter((e) => ids.has(e.ref)),
    board.now,
  );
  if (!days.length)
    return (
      <div className="step" style={muted}>
        {t('No events yet')}
      </div>
    );
  return (
    <>
      {days.map((g) => (
        <div key={g.day} data-day={g.day}>
          <div className="step" style={{ ...muted, fontWeight: 600 }}>
            {g.day}
          </div>
          <div className="tl">
            {foldChurn(g.items).flatMap(({ e, folded }) => {
              const rows = [<Row key={e.id} board={board} e={e} muted={muted} />];
              if (!folded.length) return rows;
              if (folded.length === 1)
                return [
                  ...rows,
                  <Row key={folded[0]!.id} board={board} e={folded[0]!} muted={muted} />,
                ];
              if (open.has(e.id))
                return [
                  ...rows,
                  ...folded.map((x) => <Row key={x.id} board={board} e={x} muted={muted} />),
                ];
              return [
                ...rows,
                <div key={`f${e.id}`} data-folded={folded.length}>
                  <button
                    className="link linkbtn"
                    type="button"
                    onClick={() => setOpen((o) => new Set(o).add(e.id))}
                  >
                    {t('{n} more from this task', { n: folded.length })}
                  </button>
                </div>,
              ];
            })}
          </div>
        </div>
      ))}
    </>
  );
}
