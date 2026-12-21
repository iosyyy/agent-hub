// Writes to the Agent Hub service (docs/api-v2.md, "Phase 2 additions") and the toast that reports them.
// Every write sends X-Agent-Hub: 1 and JSON; a failure shows the server's Chinese {error}; a success re-reads
// /api/v2/board before resolving, so the caller can navigate to what it just created.
import { html, mount } from './html.js';
import { canWrite, reload, RO_TITLE } from './store.js';

export class ApiError extends Error {}

let toastBox = null;
export function toast(text, kind = 'ok') {
  if (!toastBox) {
    toastBox = document.createElement('div');
    toastBox.className = 'toasts';
    toastBox.setAttribute('role', 'status');
    toastBox.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastBox);
  }
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'err' ? ' err' : '');
  mount(el, html`<span class="dot" style="background:${kind === 'err' ? 'var(--red)' : 'var(--green)'}"></span><span class="tt">${text}</span><button class="ibtn tx" aria-label="Close notice">✕</button>`);
  el.querySelector('button').addEventListener('click', () => el.remove());
  toastBox.appendChild(el);
  while (toastBox.children.length > 3) toastBox.firstChild.remove();
  setTimeout(() => el.remove(), kind === 'err' ? 8000 : 3500);
}

export async function api(method, path, body) {
  const write = method !== 'GET';
  if (write && !canWrite()) {
    toast(RO_TITLE, 'err');
    throw new ApiError(RO_TITLE);
  }
  const opt = { method, cache: 'no-store', headers: { 'X-Agent-Hub': '1' } };
  if (write) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body || {});
  }
  let r;
  try {
    r = await fetch(path, opt);
  } catch (e) {
    const msg = write ? 'Cannot reach the Agent Hub service; nothing was saved' : 'Cannot reach the Agent Hub service';
    toast(msg, 'err');
    throw new ApiError(msg);
  }
  let j = {};
  try {
    j = await r.json();
  } catch (e) {
    j = {};
  }
  if (!r.ok || j.ok === false) {
    const msg = (j && j.error) || httpText(r.status);
    toast(msg, 'err');
    if (write) reload().catch(() => {}); // drop any optimistic change
    throw new ApiError(msg);
  }
  if (write) await reload().catch(() => {});
  return j;
}

function httpText(status) {
  if (status === 403) return 'The service refused this action (403): open the board from 127.0.0.1';
  if (status === 404) return 'This item was not found (404); it may have been deleted';
  if (status === 409) return 'This cannot be done right now (409); try again later';
  if (status === 501) return 'The service does not support this action yet (501)';
  return `The action failed (${status})`;
}
