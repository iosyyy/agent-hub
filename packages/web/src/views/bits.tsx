'use client';

import { LinearProgress, useSkin } from '@agent-hub/ui';
import type { ContextUse, Workspace } from '@shared/types';
import { type MouseEvent, type ReactNode } from 'react';

import { AgentLogo, hasAgentLogo } from '@/components/AgentLogo';
import { t } from '@/i18n';
import {
  agentLabel,
  agentLetter,
  agentMark,
  AV_B,
  ctxTone,
  kfmt,
  pct,
  prioOf,
  type Tone,
  typeOf,
  wsMark,
} from '@/lib/board';

/** Status colours. Both skins carry the board-v2 palette (material3 maps it onto the M3 roles). */
export function useToneColor() {
  return (tv: Tone | 'none' | 'blue' | 'purple') =>
    ({
      ok: 'var(--green)',
      warn: 'var(--yellow)',
      bad: 'var(--red)',
      none: 'var(--line2)',
      blue: 'var(--blue)',
      purple: 'var(--purple)',
    })[tv];
}

/** `live` (board-v2, design B cards): the 8 px green dot at the bottom right. */
export function Avatar({
  model,
  live,
  vendor,
}: {
  model?: string | null;
  live?: boolean;
  vendor?: string | null;
}) {
  const m3 = useSkin() === 'material3';
  const l = agentLetter(model);
  const dot = live && !m3 ? <i className="lv" aria-label={t('running')} /> : null;
  const mk = agentMark(model, vendor);
  if (mk && hasAgentLogo(mk.vendor))
    return (
      <span className="av logo" title={model ?? undefined} data-vendor={mk.vendor}>
        <AgentLogo vendor={mk.vendor} size={24} />
        {dot}
      </span>
    );
  if (!l)
    return (
      <span
        className="av"
        style={
          m3
            ? {
                background: 'var(--md-sys-color-surface-container-highest)',
                color: 'var(--md-sys-color-on-surface-variant)',
              }
            : { background: 'var(--line2)', color: 'var(--ter)' }
        }
        title={t('not dispatched')}
      >
        −{dot}
      </span>
    );
  return (
    <span className="av" style={{ background: AV_B[l] ?? '#9fadbc' }} title={model ?? ''}>
      {l}
      {dot}
    </span>
  );
}

/** Design B's type icons (16 px, a 12 px rounded square with a mark), board-v2 only. */
const TYPE_MARK: Record<string, ReactNode> = {
  task: <path d="m8 12 3 3 5-6" fill="none" stroke="var(--bg)" strokeWidth="2.4" />,
  bug: (
    <path
      d="M12 7.5v5M12 16.5h.01"
      fill="none"
      stroke="var(--bg)"
      strokeWidth="2.4"
      strokeLinecap="round"
    />
  ),
  story: <path d="M9 7h6v10l-3-2.2L9 17z" fill="var(--bg)" />,
};

export function TypeIcon({ type }: { type: string }) {
  const m3 = useSkin() === 'material3';
  const [color, glyph, symbol] = typeOf(type);
  if (!m3)
    return (
      <svg className="ty" width="16" height="16" viewBox="0 0 24 24" role="img" aria-label={type}>
        <rect
          x="3"
          y="3"
          width="18"
          height="18"
          rx="4"
          fill={type === 'task' || !TYPE_MARK[type] ? 'var(--blue)' : color}
        />
        {TYPE_MARK[type] ?? TYPE_MARK.task}
      </svg>
    );
  return (
    <span className={m3 ? 'ty sym' : 'ty'} style={{ background: color }} aria-label={type}>
      {m3 ? symbol : glyph}
    </span>
  );
}

export function CtxBar({ c, suffix = '' }: { c: ContextUse | null | undefined; suffix?: string }) {
  if (!c || !c.window) return null;
  const v = (c.used || 0) / c.window;
  const tone = ctxTone(v);
  return (
    <div className={tone === 'ok' ? 'ctx' : `ctx ${tone === 'warn' ? 'warn' : 'bad'}`}>
      {t('Context')}
      <LinearProgress value={v} tone={tone} label={t('Context used')} />
      {pct(v)}%{suffix}
    </div>
  );
}

export const ctxSuffix = (c: ContextUse) => ` · ${kfmt(c.used)} / ${kfmt(c.window)}`;

export function FixtureTag({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span
      className="tag"
      title={t(
        'Not connected; showing sample data',
      )}
    >
      {t('Sample data')}
    </span>
  );
}

export function Sym({ name }: { name: string }) {
  return (
    <span className="sym" aria-hidden="true">
      {name}
    </span>
  );
}

/** Priority chip (`.prio.<p>`): board-v2 arrows, material3 Material Symbols. `button` makes it a picker trigger. */
export function PrioChip({
  p,
  onClick,
  id,
}: {
  p: string | null | undefined;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  id?: string;
}) {
  const m3 = useSkin() === 'material3';
  const x = prioOf(p);
  const inner = x ? (
    <>
      {m3 ? <Sym name={x[3]} /> : <span className="pi">{x[2]}</span>}
      {x[1]}
    </>
  ) : (
    t('Not set')
  );
  const cls = `prio ${x ? x[0] : 'none'}`;
  if (onClick)
    return (
      <button
        type="button"
        className={cls}
        onClick={onClick}
        id={id}
        title={x ? t('Priority: {v0}', { v0: x[1] }) : t('Set priority')}
        aria-haspopup="dialog"
      >
        {inner}
      </button>
    );
  return (
    <span className={cls} title={t('Priority: {v0}', { v0: x ? x[1] : t('Not set') })}>
      {inner}
    </span>
  );
}

/** A tag chip with its colour dot (`.tag.lbl`). */
export function TagChip({ name, color }: { name: string; color: string }) {
  return (
    <span className="tag lbl">
      <i style={{ background: color }} />
      {name}
    </span>
  );
}

/** Design B's needs / CI mark: a 14 px circle with "!" (board-v2). */
export function NeedIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6M12 17h.01" />
    </svg>
  );
}

/** Design A's context ring + percent in the card meta row (board-v2, ungrouped board). */
export function CtxRing({ c }: { c: ContextUse | null | undefined }) {
  if (!c || !c.window) return null;
  const v = (c.used || 0) / c.window;
  const p = pct(v);
  const tone = ctxTone(v);
  const color = tone === 'ok' ? 'var(--green)' : tone === 'warn' ? 'var(--yellow)' : 'var(--red)';
  return (
    <span
      className="cring"
      title={t('Context used {v0} / {v1}', { v0: kfmt(c.used), v1: kfmt(c.window) })}
    >
      <span className="metain">
      <svg width="14" height="14" viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="18" cy="18" r="15" fill="none" stroke="var(--line2)" strokeWidth="5" />
        <circle
          cx="18"
          cy="18"
          r="15"
          fill="none"
          stroke={color}
          strokeWidth="5"
          strokeDasharray={`${(p * 0.942).toFixed(1)} 94.2`}
          transform="rotate(-90 18 18)"
        />
      </svg>
      {p}%
      </span>
    </span>
  );
}

/** The priority as a bare glyph (design B card meta; the full chip stays in the panel). `always`: an unset priority
 *  still shows, as a muted "=" (Jira shows medium the same way). */
export function PrioIcon({
  p,
  always = false,
}: {
  p: string | null | undefined;
  always?: boolean;
}) {
  const x = prioOf(p);
  if (!x)
    return always ? (
      <span
        className="picon none"
        title={t('Priority: not set')}
        aria-label={t('Priority: not set')}
      >
        =
      </span>
    ) : null;
  return (
    <span
      className={`picon ${x[0]}`}
      title={t('Priority: {v0}', { v0: x[1] })}
      aria-label={t('Priority: {v0}', { v0: x[1] })}
    >
      {x[2]}
    </span>
  );
}

/** board-v2 card: the agent handling the task — its vendor's logo (Claude / OpenAI for Codex …) in a 24 px circle,
 *  else (no logo, or it failed to load) the two-letter mark (Op / So / Ha / Cx / Ge …); no workspace = not dispatched.
 *  The live dot stays; the tier (Opus vs Sonnet) is in the title. */
export function AgentAvatar({ ws, live }: { ws: Workspace | undefined; live?: boolean }) {
  const dot = live ? <i className="lv" aria-label={t('running')} /> : null;
  const m = wsMark(ws);
  if (!ws || !m) {
    const tv = (ws && agentLabel(ws)) || t('not dispatched');
    return (
      <span
        className="av"
        style={{ background: 'var(--line2)', color: 'var(--ter)' }}
        title={tv}
        aria-label={tv}
      >
        −{dot}
      </span>
    );
  }
  const label = agentLabel(ws);
  if (hasAgentLogo(m.vendor))
    return (
      <span className="av ag logo" title={label} aria-label={label} data-vendor={m.vendor}>
        <AgentLogo vendor={m.vendor} size={24} />
        {dot}
      </span>
    );
  return (
    <span className="av ag" style={{ background: m.color }} title={label} aria-label={label}>
      {m.mark}
      {dot}
    </span>
  );
}

/** board-v2 card: the requirement in Jira-epic style (bordered, colour square, "key title" cut to one line, ▾); a
 *  button that opens the requirement picker without opening the card. */
export function ReqChip({
  name,
  color,
  onPick,
}: {
  name: string;
  color: string;
  onPick: (anchor: HTMLElement) => void;
}) {
  return (
    <button
      type="button"
      className="proj"
      title={t('Requirement: {name}', { name })}
      aria-haspopup="dialog"
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        onPick(e.currentTarget);
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <i style={{ background: color }} />
      <span>{name}</span>
      <b className="car" aria-hidden="true">
        ▾
      </b>
    </button>
  );
}

/** A task created without a title shows Untitled (muted) until the agent that takes it names it. */
export const UNTITLED = (): string => t('Untitled');

/** The title as plain text (labels, tooltips, pickers): Untitled when it is empty. */
export const titleText = (tv: string | null | undefined) => (tv ?? '').trim() || UNTITLED();

/** The title as an element: the muted Untitled placeholder when it is empty. */
export function IssueTitle({ title }: { title: string | null | undefined }) {
  const tv = (title ?? '').trim();
  return tv ? <>{tv}</> : <span className="untitled">{UNTITLED()}</span>;
}

/** Where a task's (or a conversation's) state comes from, as a dot and a short phrase: green "Live from the agent"
 *  when its hooks or the agent itself report it, grey "From records" when it is inferred; the detail is the tooltip. */
export function StateSource({
  source,
  guessed,
}: {
  source: string | null | undefined;
  guessed?: boolean;
}) {
  const live = source === 'hook' || source === 'agent';
  if (!live && !guessed) return null;
  return (
    <span
      className={live ? 'stsrc is-live' : 'stsrc'}
      title={
        source === 'hook'
          ? t("Reported by the agent's hooks")
          : source === 'agent'
            ? t('Reported by the agent itself')
            : t('Inferred from records')
      }
    >
      <i aria-hidden="true" />
      {live ? t('Live from the agent') : t('From records')}
    </span>
  );
}

/** One small ✦ after a value the task's agent set itself (set_meta); the tooltip says so. Nothing for other sources. */
export function AgentSet({ src }: { src: string | null | undefined }) {
  if (src !== 'agent') return null;
  const tip = t('Set by the agent; your change locks it');
  return (
    <span className="byagent" role="img" aria-label={tip} title={tip}>
      ✦
    </span>
  );
}
