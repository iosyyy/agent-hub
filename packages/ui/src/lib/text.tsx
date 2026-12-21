'use client';

import { createContext, type ReactNode, useContext } from 'react';

import type { Theme } from './theme';

/**
 * The few words the components show by themselves (a picker's filter box, an empty list, the theme names). English
 * by default; the app passes its own language through UiTextProvider. Components stay free of app state.
 */
export type UiText = {
  filter: string;
  noMatches: string;
  navigation: string;
  pinned: string;
  lockedNote: string;
  theme: Record<Theme, string>;
};

export const UI_TEXT_EN: UiText = {
  filter: 'Filter',
  noMatches: 'No matches',
  navigation: 'Navigation',
  pinned: 'Pinned',
  lockedNote: 'Can only be changed in config.json',
  theme: { system: 'System', light: 'Light', dark: 'Dark' },
};

const UiTextContext = createContext<UiText>(UI_TEXT_EN);

export function UiTextProvider({ value, children }: { value: UiText; children: ReactNode }) {
  return <UiTextContext.Provider value={value}>{children}</UiTextContext.Provider>;
}

export const useUiText = (): UiText => useContext(UiTextContext);
