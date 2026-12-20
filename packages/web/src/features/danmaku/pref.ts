'use client';

import { useSyncExternalStore } from 'react';

// The danmaku toggle, kept in this browser (default on, like phase 1). Shared by the top-bar button and the band.
export const DANMAKU_KEY = 'agent-hub.danmaku';
const listeners = new Set<() => void>();

export function readDanmaku(): boolean {
  try {
    return localStorage.getItem(DANMAKU_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function writeDanmaku(on: boolean) {
  try {
    localStorage.setItem(DANMAKU_KEY, on ? 'true' : 'false');
  } catch {
    /* private mode: only this tab */
  }
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => e.key === DANMAKU_KEY && fn();
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
};

export function useDanmakuOn(): boolean {
  return useSyncExternalStore(subscribe, readDanmaku, () => true);
}
