'use client';

import { useMemo, useSyncExternalStore } from 'react';

import { parseFolded, toggleFolded } from '@/lib/lanes';

// Folded sets remembered in this browser: board lanes (design B: "Lanes fold; folded state remembered in this
// browser") and the docs tree's requirement groups (design D1, "fold remembered like lanes").
export const LANES_KEY = 'agent-hub.lanes.folded';
export const DOC_GROUPS_KEY = 'agent-hub.docs.folded';

function foldStore(storageKey: string) {
  const listeners = new Set<() => void>();
  const read = (): string => {
    try {
      return localStorage.getItem(storageKey) ?? '[]';
    } catch {
      return '[]';
    }
  };
  const toggle = (key: string) => {
    const next = toggleFolded(read(), key);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      /* private mode: nothing to remember */
    }
    listeners.forEach((fn) => fn());
  };
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    const onStorage = (e: StorageEvent) => e.key === storageKey && fn();
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(fn);
      window.removeEventListener('storage', onStorage);
    };
  };
  /** The set of folded keys (empty on the server and before hydration). */
  const useFolded = (): Set<string> => {
    const raw = useSyncExternalStore(subscribe, read, () => '[]');
    return useMemo(() => parseFolded(raw), [raw]);
  };
  return { toggle, useFolded };
}

const lanes = foldStore(LANES_KEY);
export const toggleLane = lanes.toggle;
export const useFoldedLanes = lanes.useFolded;

const docGroups = foldStore(DOC_GROUPS_KEY);
export const toggleDocGroup = docGroups.toggle;
export const useFoldedDocGroups = docGroups.useFolded;

// Lane order dragged by hand: a JSON list of lane keys in this browser.
// Lanes in the list come first in that order; any other lane follows in the fixed ID order (laneOrder).
export const LANE_ORDER_KEY = 'agent-hub.lanes.order';
const orderListeners = new Set<() => void>();
const readOrder = (): string => {
  try {
    return localStorage.getItem(LANE_ORDER_KEY) ?? '[]';
  } catch {
    return '[]';
  }
};
export function saveLaneOrder(keys: string[]) {
  try {
    localStorage.setItem(LANE_ORDER_KEY, JSON.stringify(keys));
  } catch {
    /* private mode: nothing to remember */
  }
  orderListeners.forEach((fn) => fn());
}
const subscribeOrder = (fn: () => void) => {
  orderListeners.add(fn);
  const onStorage = (e: StorageEvent) => e.key === LANE_ORDER_KEY && fn();
  window.addEventListener('storage', onStorage);
  return () => {
    orderListeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
};
/** The saved lane order (empty on the server and before hydration). */
export function useLaneOrder(): string[] {
  const raw = useSyncExternalStore(subscribeOrder, readOrder, () => '[]');
  return useMemo(() => {
    try {
      const v: unknown = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }, [raw]);
}
