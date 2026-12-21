// Interface language (English by default, Chinese available). Messages are written in English in the code —
// t('Saved {name}', { name }) — and ./zh.ts maps every English message to its Chinese text. The keys are checked by
// TypeScript: t() only accepts a message that has a Chinese entry. The config value ui.lang (GET /api/v2/settings,
// stamped on <html data-lang> by the server and carried in the board payload) is the source of truth; localStorage
// keeps the last value for pages the hub did not serve (the dev server). Agent-written data is shown as it is.
import { useSyncExternalStore } from 'react';

import { zh } from './zh';
import { ZH_NATIVE_NAME } from './zh-data';

export type Lang = 'en' | 'zh';
export type MsgKey = keyof typeof zh;
export const LANGS: readonly Lang[] = ['en', 'zh'];
export const LANG_NAMES: Record<Lang, string> = { en: 'English', zh: ZH_NATIVE_NAME };
const STORAGE_KEY = 'agent-hub:lang';

let current: Lang = 'en';
const listeners = new Set<() => void>();

export function normLang(v: unknown): Lang {
  const s = String(v ?? '').toLowerCase();
  return s === 'zh' || s.startsWith('zh-') ? 'zh' : 'en';
}

export const getLang = (): Lang => current;

/** Switches the language for the whole app at once (the app remounts its content under the new language). */
export function setLang(lang: Lang, persist = true): void {
  if (persist) {
    try {
      window.localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      /* private mode: the config value still decides */
    }
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    document.documentElement.dataset.lang = lang;
  }
  if (lang === current) return;
  current = lang;
  listeners.forEach((f) => f());
}

export function subscribeLang(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** The language the page was served with: <html data-lang> (from config), else the last choice in this browser. */
export function bootLang(): Lang {
  if (typeof document === 'undefined') return 'en';
  const stamped = document.documentElement.dataset.lang;
  if (stamped) return normLang(stamped);
  try {
    return normLang(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return 'en';
  }
}

/** `key` in the current language, with {placeholders} filled from vars. */
export function t(key: MsgKey, vars?: Record<string, string | number | null | undefined>): string {
  const text: string = current === 'zh' ? zh[key] : key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k] ?? '') : m));
}

/** Plural-aware pick for English ("1 task" / "3 tasks"); Chinese has one form, the `many` key's text. */
export function tn(
  n: number,
  one: MsgKey,
  many: MsgKey,
  vars?: Record<string, string | number>,
): string {
  return t(n === 1 && current === 'en' ? one : many, { n, ...vars });
}

/** The current language; renders 'en' while hydrating (the static export is English) and the real one after. */
export function useLang(): Lang {
  return useSyncExternalStore(subscribeLang, getLang, () => 'en');
}

/**
 * A module-level table whose text follows the language: a function in a row (`['todo', () => t('To do')]`) becomes
 * a getter, so every read — destructuring, find(), map() — gets the text in the current language.
 */
export function lazyRows<T extends readonly unknown[]>(
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
): ReadonlyArray<T> {
  return rows.map((r) => {
    const a: unknown[] = [];
    r.forEach((v, i) => {
      if (typeof v === 'function')
        Object.defineProperty(a, i, { get: v as () => unknown, enumerable: true });
      else a[i] = v;
    });
    return a as unknown as T;
  });
}
