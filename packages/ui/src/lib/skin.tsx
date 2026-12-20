'use client';

import { createContext, type ReactNode, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';

import { useMaterial } from './material';

export const SKINS = ['board-v2', 'material3'] as const;
export type Skin = (typeof SKINS)[number];
export const DEFAULT_SKIN: Skin = 'material3';

export const isSkin = (v: unknown): v is Skin => typeof v === 'string' && (SKINS as readonly string[]).includes(v);

/**
 * Which skin to show, in order: the `?skin=` URL parameter (a preview, never saved), the server's
 * `capabilities.ui.skin` (set by `bin/hub install --skin` or the settings page), then material3 (the default since 2026-12-20).
 */
export function resolveSkin(urlParam: string | null | undefined, serverSkin: string | null | undefined): Skin {
  if (isSkin(urlParam)) return urlParam;
  if (isSkin(serverSkin)) return serverSkin;
  return DEFAULT_SKIN;
}

/**
 * The skin the server stamped on <html data-skin> (first paint), if any. SKIN_BOOT_SCRIPT keeps that value in
 * data-server-skin before a `?skin=` preview overrides data-skin.
 */
export function stampedSkin(): Skin | null {
  if (typeof document === 'undefined') return null;
  const d = document.documentElement.dataset;
  const v = d.serverSkin ?? d.skin;
  return isSkin(v) ? v : null;
}

const noop = () => () => {};

type SkinState = { skin: Skin; preview: boolean; materialReady: boolean };
const SkinContext = createContext<SkinState>({ skin: DEFAULT_SKIN, preview: false, materialReady: false });

export function SkinProvider({
  serverSkin,
  urlSkin,
  children,
}: {
  serverSkin?: string | null;
  urlSkin?: string | null;
  children: ReactNode;
}) {
  // null while hydrating (the prerendered HTML knows no stamp), then the server's stamp.
  const stamp = useSyncExternalStore(noop, stampedSkin, () => null);
  const skin = resolveSkin(urlSkin, serverSkin ?? stamp);
  const materialReady = useMaterial(skin === 'material3');
  useEffect(() => {
    document.documentElement.dataset.skin = skin;
  }, [skin]);
  const value = useMemo(
    () => ({ skin, preview: isSkin(urlSkin) && urlSkin !== (serverSkin ?? stamp), materialReady }),
    [skin, urlSkin, serverSkin, stamp, materialReady],
  );
  return <SkinContext.Provider value={value}>{children}</SkinContext.Provider>;
}

export const useSkin = () => useContext(SkinContext).skin;
export const useSkinState = () => useContext(SkinContext);
