'use client';

import { createContext, type ReactNode,useCallback, useContext, useMemo, useRef, useState } from 'react';

import { cx } from '../lib/events';

export type ToastKind = 'info' | 'ok' | 'error';
type ToastItem = { id: number; text: string; kind: ToastKind };
type ToastApi = { show: (text: string, kind?: ToastKind) => void };

const ToastContext = createContext<ToastApi>({ show: () => {} });

/**
 * Short messages at the bottom of the screen. Same markup in both skins: board-v2 styles `.toast` like the draft's
 * overlays; material3 styles it as an M3 snackbar (inverse surface).
 */
export function ToastProvider({ children, timeoutMs = 4000 }: { children: ReactNode; timeoutMs?: number }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const show = useCallback(
    (text: string, kind: ToastKind = 'info') => {
      const id = ++seq.current;
      setItems((xs) => [...xs.slice(-2), { id, text, kind }]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), timeoutMs);
    },
    [timeoutMs],
  );
  const api = useMemo(() => ({ show }), [show]);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={cx('toast', t.kind)}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
