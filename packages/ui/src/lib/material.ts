'use client';

import { useEffect, useState } from 'react';

import { MATERIAL_SCRIPT_ID, MATERIAL_SRC } from './boot';

// Material Web (@material/web 2.5.0) is not part of the Next bundle: scripts/build-material.mjs (packages/web) bundles
// ./material-entry.ts into public/m3/material.js, and SKIN_BOOT_SCRIPT adds it to <head> when the page opens in the
// material3 skin, so the md-* elements are defined about as early as the stylesheets apply (no unstyled first paint).
// A skin switch at run time (settings, ?skin= preview) adds the same script here.

/** The last element the bundle defines; once it is defined, every md-* element is. */
const LAST = 'md-radio';

let loading: Promise<void> | null = null;

/** Adds the Material bundle to <head> unless the boot script already did; resolves once its elements are defined. */
export function loadMaterial(): Promise<void> {
  if (loading) return loading;
  if (typeof window === 'undefined' || !window.customElements) return Promise.resolve();
  if (!document.getElementById(MATERIAL_SCRIPT_ID)) {
    const s = document.createElement('script');
    s.type = 'module';
    s.src = MATERIAL_SRC;
    s.id = MATERIAL_SCRIPT_ID;
    s.onerror = () => console.warn('Material Web failed to load', MATERIAL_SRC);
    document.head.appendChild(s);
  }
  loading = customElements.whenDefined(LAST).then(() => undefined);
  return loading;
}

/** Loads Material Web when `enabled`; returns true once the elements are defined. */
export function useMaterial(enabled = true): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    loadMaterial().then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, [enabled]);
  return enabled && ready;
}
