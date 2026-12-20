// Plain (server-safe) constants: inline <head> scripts that run before the first paint. Kept out of the
// 'use client' modules so a server component (the root layout) can read their values.

// Same key and JSON values as the phase-1 page (web/js/theme.js): "auto" | "light" | "dark".
export const THEME_KEY = 'agent-hub.theme';

/** Where the Material Web bundle is served (packages/web/public/m3, built by scripts/build-material.mjs). */
export const MATERIAL_SRC = '/m3/material.js';
export const MATERIAL_SCRIPT_ID = 'm3-bundle';

/** Applies the saved theme before the first paint (no flash). */
export const THEME_BOOT_SCRIPT = `try{var t=JSON.parse(localStorage.getItem('${THEME_KEY}')||'"auto"');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}`;

/**
 * Remembers the server's skin (data-server-skin), applies a `?skin=` preview, and, in the material3 skin, starts
 * loading the Material Web bundle right away (a module script added here runs as soon as it arrives, usually before
 * the app's own chunks), so the md-* elements are defined by the time the page is painted.
 */
export const SKIN_BOOT_SCRIPT = `try{var r=document.documentElement;if(r.dataset.serverSkin===undefined)r.dataset.serverSkin=r.dataset.skin||'';var s=new URLSearchParams(location.search).get('skin');if(s==='board-v2'||s==='material3')r.dataset.skin=s;if(r.dataset.skin==='material3'&&!document.getElementById('${MATERIAL_SCRIPT_ID}')){var m=document.createElement('script');m.type='module';m.src='${MATERIAL_SRC}';m.id='${MATERIAL_SCRIPT_ID}';document.head.appendChild(m)}}catch(e){}`;
