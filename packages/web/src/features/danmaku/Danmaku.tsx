'use client';

import { useSkin } from '@agent-hub/ui';
import type { Board, BoardEvent } from '@shared/types';
import { useEffect, useRef } from 'react';

import { t } from '@/i18n';
import { keyOfRef } from '@/lib/board';

import { useDanmakuOn } from './pref';

export const MIN_GAP_MS = 3000;
export const FIRST_LOAD_WINDOW_S = 30 * 60;

type Engine = {
  emit: (c: { text?: string; render?: () => HTMLElement }) => unknown;
  resize: () => unknown;
  destroy: () => unknown;
};

/** Which events fly: only `major` ones; on the first board, those of the last 30 minutes; later, every new one. */
export function nextQueue(
  evs: BoardEvent[],
  seen: Set<number> | null,
  now: number,
): { queue: BoardEvent[]; seen: Set<number> } {
  const major = evs.filter((e) => e.major).sort((a, b) => a.ts - b.ts);
  if (!seen)
    return {
      queue: major.filter((e) => now - e.ts <= FIRST_LOAD_WINDOW_S),
      seen: new Set(major.map((e) => e.id)),
    };
  const fresh = major.filter((e) => !seen.has(e.id));
  return { queue: fresh, seen: new Set([...seen, ...fresh.map((e) => e.id)]) };
}

/**
 * The `.dm` band under the filters: major events fly across it (the `danmaku` package, DOM engine), one capsule at a
 * time, at least 3 s apart. Built with textContent only, so event text never becomes markup. Hidden when toggled off.
 */
export function Danmaku({ board }: { board: Board | undefined }) {
  const m3 = useSkin() === 'material3';
  const on = useDanmakuOn();
  const stage = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const queue = useRef<BoardEvent[]>([]);
  const seen = useRef<Set<number> | null>(null);
  const last = useRef<{ at: number; el: HTMLElement | null }>({ at: 0, el: null });
  const boardRef = useRef(board);
  useEffect(() => {
    boardRef.current = board;
    if (!board) return;
    const r = nextQueue(board.events, seen.current, board.now);
    seen.current = r.seen;
    queue.current = [...queue.current, ...r.queue].slice(-20);
  }, [board]);

  useEffect(() => {
    if (!on || !stage.current) return;
    let alive = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    const el = stage.current;
    import('danmaku/dist/esm/danmaku.dom.js')
      .then(({ default: D }) => {
        if (!alive) return;
        try {
          engine.current = new D({ container: el, engine: 'dom', speed: 70 }) as unknown as Engine;
        } catch {
          return;
        }
        const capsule = (e: BoardEvent) => {
          const c = document.createElement('span');
          const bad = e.kind === 'ci_red' || e.kind === 'run_failed';
          c.className = m3 && bad ? 'cap bad' : 'cap';
          if (!m3 && bad) c.style.borderLeftColor = 'var(--red)';
          if (m3) {
            const s = document.createElement('span');
            s.className = 'sym';
            s.setAttribute('aria-hidden', 'true');
            s.textContent = bad ? 'error' : 'rocket_launch';
            c.append(s);
          }
          const key = keyOfRef(boardRef.current, e.ref);
          if (key) {
            const b = document.createElement('b');
            b.textContent = key;
            c.append(b, ' ');
          }
          c.append(String(e.text || '').slice(0, 80));
          return c;
        };
        timer = setInterval(() => {
          const d = engine.current;
          if (!d || document.hidden || !queue.current.length) return;
          if (Date.now() - last.current.at < MIN_GAP_MS) return;
          // One lane: wait until the previous capsule has fully entered, so two never overlap.
          const prev = last.current.el;
          if (
            prev?.isConnected &&
            prev.getBoundingClientRect().right > el.getBoundingClientRect().right - 40
          )
            return;
          const e = queue.current.shift()!;
          last.current.at = Date.now();
          d.emit({
            text: e.text,
            render: () => {
              const c = capsule(e);
              last.current.el = c;
              return c;
            },
          });
        }, 500);
      })
      .catch(() => undefined);
    const onResize = () => engine.current?.resize();
    window.addEventListener('resize', onResize);
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
      window.removeEventListener('resize', onResize);
      engine.current?.destroy();
      engine.current = null;
    };
  }, [on, m3]);

  if (!on) return null;
  return (
    <div className="dm" role="marquee" aria-label={t('Milestone banners')}>
      <div ref={stage} />
    </div>
  );
}
