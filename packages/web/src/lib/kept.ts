'use client';

import { useSyncExternalStore } from 'react';

// A page control's last choice, kept in this browser. Falls back to memory where storage is not allowed.
const memory = new Map<string, string>();
const listeners = new Set<() => void>();

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** [value, set]: the kept choice when it is still one of `all`, else `first`. The static page renders `first`. */
export function useKept<T extends string>(
  key: string,
  all: readonly T[],
  first: T,
): [T, (v: T) => void] {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  const set = (v: T) => {
    try {
      localStorage.setItem(key, v);
    } catch {
      memory.set(key, v); // private mode: kept until the page closes
    }
    for (const fn of listeners) fn();
  };
  return [all.includes(raw as T) ? (raw as T) : first, set];
}
