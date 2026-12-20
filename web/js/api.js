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
  mount(el, html`<span class="dot" style="background:${kind === 'err' ? 'var(--red)' : 'var(--green)'}"></span><span class="tt">${text}</span><button class="ibtn tx" aria-label="关闭提示">✕</button>`);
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
    const msg = write ? '连不上 Agent Hub 服务，这次没有保存' : '连不上 Agent Hub 服务';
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
  if (status === 403) return '服务拒绝了这次操作（403）：请从 127.0.0.1 打开看板';
  if (status === 404) return '找不到这一项（404），可能已经被删除';
  if (status === 409) return '现在不能这样做（409），稍后再试';
  if (status === 501) return '服务还不支持这个操作（501）';
  return `操作失败（${status}）`;
}
