import { html, trusted, cssColor } from './html.js';

export const COLS = [
  ['todo', 'To do'],
  ['attention', 'Needs you'],
  ['running', 'In progress'],
  ['review', 'In review'],
  ['done', 'Done'],
];
export const colLabel = (id) => (COLS.find((c) => c[0] === id) || [id, id])[1];

export const TYPES = { bug: ['#e2483d', '!'], task: ['#4688ec', '✓'], story: ['#63ba3c', '▲'] };
export const AV = { O: '#d97757', S: '#b4a7f5', C: '#e2e2e2' };
export const SOURCE_LABEL = { desktop: 'Desktop', claude_cli: 'CLI', cli: 'CLI', codex: 'Codex', manual: 'Registered by hand', 'hub-run': 'Agent Hub' };
export const WS_KIND = { desktop: 'Desktop conversation', claude_cli: 'CLI session', cli: 'CLI session', codex: 'exec', manual: 'Registered by hand', 'hub-run': 'Agent Hub dispatch' };
export const DOC_KIND = { design: 'Design', spec: 'Spec', report: 'Report', note: 'Note' };
export const RUN_STATE = { queued: 'Queued', running: 'running', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
export const RUN_COLOR = { queued: 'var(--ter)', running: 'var(--green)', done: 'var(--green)', failed: 'var(--red)', stopped: 'var(--ter)' };
export const money = (v) => `$${(Number(v) || 0).toFixed(2)}`;

// Short names for the sample repos of the bundled fixture board; any other repo shows its own name.
export const REPO_SHORT = {
  'acme/acme-h5': 'h5',
  'acme/acme-backend': 'backend',
  'acme/acme-data': 'data',
};
export const repoShort = (full) => REPO_SHORT[full] || String(full || '').split('/').pop() || '—';
export const prLabel = (p) => `${repoShort(p.repo)}#${p.number}`;

export function agentLetter(model) {
  const m = String(model || '');
  if (/opus/i.test(m)) return 'O';
  if (/sonnet/i.test(m)) return 'S';
  if (/codex|gpt/i.test(m)) return 'C';
  if (/haiku/i.test(m)) return 'H';
  return m ? m[0].toUpperCase() : '';
}
export const profileLetter = (p) => ({ opus: 'O', sonnet: 'S', codex: 'C' })[p] || String(p || '?')[0].toUpperCase();

export function avatar(model, extra = '') {
  const l = agentLetter(model);
  if (!l) return html`<span class="av" style="background:var(--line2);color:var(--ter)" title="Not dispatched">–</span>`;
  return html`<span class="av" style="background:${cssColor(AV[l], '#9fadbc')}" title="${model}">${l}${trusted(extra)}</span>`;
}

export function typeIcon(t) {
  const [c, g] = TYPES[t] || TYPES.task;
  return html`<span class="ty" style="background:${c}">${g}</span>`;
}

export function ago(ts, now) {
  const d = Math.max(0, (now || Date.now() / 1000) - (Number(ts) || 0));
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  return `${Math.floor(d / 86400)} d ago`;
}

export function hhmm(ts) {
  const d = new Date((Number(ts) || 0) * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const ctxColor = (v) => (v > 0.8 ? 'var(--red)' : v > 0.6 ? 'var(--yellow)' : 'var(--green)');
export const kfmt = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n || 0));

export function ciOf(p) {
  const ci = (p && p.ci) || {};
  const fail = ci.fail || 0;
  const pending = ci.pending || 0;
  if (fail > 0) return { color: 'var(--red)', text: `CI: ${fail} failed`, fail };
  if (pending > 0) return { color: 'var(--yellow)', text: 'CI running', fail: 0 };
  return { color: 'var(--green)', text: 'CI passed', fail: 0 };
}

export function prStatusText(p) {
  if (p.state === 'MERGED') return 'Merged';
  if (p.state === 'CLOSED') return 'Closed';
  const ci = ciOf(p);
  const parts = [ci.text];
  if (!ci.fail) {
    if (p.review === 'APPROVED') parts.push('Approved');
    else parts.push('In review');
    if (p.merge_state === 'CLEAN') parts.push('Mergeable');
  }
  if (p.draft) parts.push('Draft');
  return parts.join(' · ');
}

export const stepColor = (s) =>
  ({ PASS: 'var(--green)', DONE: 'var(--green)', FAIL: 'var(--red)', RUNNING: 'var(--yellow)', WARN: 'var(--yellow)' })[
    s
  ] || 'var(--line2)';

export const colDot = (c) =>
  ({ done: 'var(--green)', attention: 'var(--yellow)', running: 'var(--blue)' })[c] ||
  'var(--line2)';

export const LOGO = trusted(
  '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#22c98c"/><rect x="7" y="8" width="4.5" height="16" rx="1.5" fill="#fff"/><rect x="13.75" y="8" width="4.5" height="11" rx="1.5" fill="#fff" opacity=".8"/><rect x="20.5" y="8" width="4.5" height="7" rx="1.5" fill="#fff" opacity=".6"/><circle cx="22.75" cy="21.5" r="2.6" fill="#fff"/></svg>',
);

export const PHASE2 = 'Phase 2';
