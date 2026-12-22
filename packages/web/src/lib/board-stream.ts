'use client';

// The hub tells the page when the board changed (GET /api/v2/board/stream), so the page does not have to ask every few
// seconds. While the stream is down the board is polled as before.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

let open = false;
/** True while the hub pushes changes: useBoard then only checks now and then. */
export const boardPushed = (): boolean => open;

/** Keeps one stream open while the tab is visible (a hidden tab must neither hold a connection nor keep the hub up). */
export function useBoardStream(on: boolean): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!on || typeof EventSource !== 'function') return;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => void qc.invalidateQueries({ queryKey: ['board'] });
    const stop = () => {
      clearTimeout(timer);
      es?.close();
      es = null;
      open = false;
    };
    const start = () => {
      if (es || document.hidden) return;
      const it = new EventSource('/api/v2/board/stream');
      es = it;
      it.addEventListener('board', () => {
        open = true;
        refresh();
      });
      it.onerror = () => {
        const was = open;
        open = false;
        if (was) refresh(); // its next check is then due after the short time again
        if (it.readyState !== 2) return; // the browser reconnects by itself
        stop();
        timer = setTimeout(start, 15_000);
      };
    };
    const turn = () => (document.hidden ? stop() : start());
    start();
    document.addEventListener('visibilitychange', turn);
    return () => {
      document.removeEventListener('visibilitychange', turn);
      stop();
    };
  }, [on, qc]);
}
