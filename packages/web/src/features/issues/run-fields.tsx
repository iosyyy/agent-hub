'use client';

import './rework-switch.css';

import { Select, Switch, TextField, useSkin } from '@agent-hub/ui';
import type { Board, Capabilities } from '@shared/types';
import { type ReactNode, useState } from 'react';

import { t } from '@/i18n';

export const MODE_LABEL: Record<string, string> = {
  get approve() {
    return t('approve (approve each tool call)');
  },
};
const USE: Record<string, string> = {
  get opus() {
    return t('design, cross-repo work, hard problems');
  },
  get sonnet() {
    return t('small fixes, reviews');
  },
  get codex() {
    return t('parallel slices, second checks');
  },
};

/** What a tier is good for, by its name (the shipped tiers), else its model. */
export const profileUse = (name: string, model: string): string => USE[name] ?? model;

/** A tier's note from the config: the shipped English defaults are translated, anything the user wrote is shown as it is. */
export function tierNote(text: string | null | undefined): string {
  const v = (text ?? '').trim();
  return Object.values(USE_BY_TEXT).find((x) => x.en === v)?.text() ?? v;
}
const USE_BY_TEXT = {
  opus: { en: 'design, cross-repo work, hard problems', text: () => USE.opus! },
  sonnet: { en: 'small fixes, reviews', text: () => USE.sonnet! },
  codex: { en: 'parallel slices, second checks', text: () => USE.codex! },
};

export type RunBody = {
  profile: string;
  budget_usd?: number;
  permission_mode?: string;
  rework?: boolean;
};

/** Short Chinese text for an account failure (spend cap, quota), the CLI's own words otherwise. */
export function blockedText(reason: string) {
  if (/spend cap/i.test(reason)) return t('Workspace spend cap reached');
  if (/usage limit|rate.?limit/i.test(reason)) return t('Usage limit reached');
  if (/quota|credit/i.test(reason)) return t('Not enough quota or balance');
  return reason.length > 60 ? `${reason.slice(0, 60)}…` : reason;
}

export function agoText(at: number, now = Date.now() / 1000) {
  const m = Math.max(0, Math.round((now - at) / 60));
  return m < 1
    ? t('just now')
    : m < 60
      ? t('{m} min ago', { m })
      : t('{v0} h ago', { v0: Math.round(m / 60) });
}

/** A budget field: '' = no limit (null), a number > 0, or 'bad'. */
export function parseBudget(raw: string): number | null | 'bad' {
  const tv = raw.trim();
  if (!tv) return null;
  const b = Number(tv);
  return Number.isFinite(b) && b > 0 ? b : 'bad';
}

export const BUDGET_LABEL = (): string => t('Budget cap ($)');

/** The budget field's placeholder: "No cap", or the configured default an empty field falls back to. */
export const budgetPlaceholder = (def: number | null | undefined) =>
  typeof def === 'number' && def > 0 ? t('Default ${def}', { def }) : t('No cap');

/** "Agent" + budget + permission mode, shared by New task and + Dispatch another. `todo` adds "Create only". */
export function useRunFields(caps: Capabilities | undefined, opts: { todo: boolean }) {
  const [who, setWho] = useState<string>(opts.todo ? 'todo' : 'free');
  const [budget, setBudget] = useState('');
  const [mode, setMode] = useState('');
  const [rework, setRework] = useState(false);
  const profiles = caps?.profiles ?? [];
  // a tier whose CLI just failed for an account reason (spend cap, quota) is not "free"
  const usable = profiles.filter((p) => !p.blocked);
  const free =
    usable.find((p) => p.running < p.cap) ??
    usable.find((p) => p.name === caps?.default_profile) ??
    usable[0] ??
    profiles[0];
  const value = (): { body: RunBody } | { error: string } => {
    const profile = who === 'free' || who === 'todo' ? free?.name : who;
    if (!profile) return { error: t('No profile available') };
    const b = parseBudget(budget);
    if (b === 'bad')
      return { error: t('Budget must be above $0, or empty') };
    const m = mode || caps?.default_permission_mode || '';
    return {
      body: {
        profile,
        ...(b !== null ? { budget_usd: b } : {}),
        ...(m ? { permission_mode: m } : {}),
        ...(rework ? { rework } : {}),
      },
    };
  };
  return {
    who,
    setWho,
    budget,
    setBudget,
    mode,
    setMode,
    rework,
    setRework,
    free,
    profiles,
    caps,
    todo: opts.todo,
    value,
    dispatching: who !== 'todo',
  };
}

/** Auto rework, a choice of this one run: off unless switched on. */
export function ReworkSwitch({ run }: { run: ReturnType<typeof useRunFields> }) {
  return (
    <div className="rwswitch">
      <Switch checked={run.rework} onChange={run.setRework} label={t('Auto rework')} disabled={!run.dispatching} />
      <div>
        <b>{t('Auto rework')}</b>
        <small>
          {t('Failed checks, review comments and conflicts on its PR go back to it, up to {n} rounds', { n: 3 })}
        </small>
      </div>
    </div>
  );
}

export function RunFields({
  run,
  board,
  showWho = true,
  hint,
}: {
  run: ReturnType<typeof useRunFields>;
  board: Board | undefined;
  showWho?: boolean;
  /** What the run starts from, when that is not origin/main. */
  hint?: ReactNode;
}) {
  const m3 = useSkin() === 'material3';
  const caps = run.caps ?? board?.capabilities;
  const { free } = run;
  const freeSub = free
    ? free.running < free.cap
      ? t('{label} · {running} / {cap} running', {
          label: free.label,
          running: free.running,
          cap: free.cap,
        })
      : t('All busy, queued for {label}', { label: free.label })
    : t('No profile available');
  const options: Array<{ id: string; label: string; sub: string }> = [
    ...(run.todo
      ? [
          {
            id: 'todo',
            label: t('Create only'),
            sub: t('Goes to To do'),
          },
        ]
      : []),
    { id: 'free', label: t('Any free profile'), sub: freeSub },
    // every configured tier is offered (the grid wraps to another row); none is hidden to fit the draft's 2 × 2
    ...run.profiles.map((p) => ({
      id: p.name,
      label: p.label,
      sub: p.blocked
        ? t('Unavailable: {v0} ({v1})', {
            v0: blockedText(p.blocked.reason),
            v1: agoText(p.blocked.at),
          })
        : `${USE[p.name] ?? p.model}${!run.todo && (p.running || p.queued) ? t(' · {running} / {cap} running{v2}', { running: p.running, cap: p.cap, v2: p.queued ? t(', {queued} queued', { queued: p.queued }) : '' }) : ''}`,
    })),
  ];
  const modes = caps?.permission_modes?.length
    ? caps.permission_modes
    : ['default', 'acceptEdits', 'plan'];
  return (
    <>
      {showWho ? (
        m3 ? (
          <div>
            <div className="flabel">{t('Agent')}</div>
            <div className="who" role="radiogroup" aria-label={t('Agent')}>
              {options.map((o) => (
                <label
                  key={o.id}
                  className={run.who === o.id ? 'on' : undefined}
                  onClick={() => run.setWho(o.id)}
                >
                  <md-radio name="who" checked={run.who === o.id} />
                  <span>
                    {o.label}
                    <small>{o.sub}</small>
                  </span>
                </label>
              ))}
            </div>
          </div>
        ) : (
          <div className="f">
            <label>{t('Agent')}</label>
            <div className="opts" role="radiogroup" aria-label={t('Agent')}>
              {options.map((o) => (
                <div
                  key={o.id}
                  className={run.who === o.id ? 'opt on' : 'opt'}
                  role="radio"
                  aria-checked={run.who === o.id}
                  tabIndex={0}
                  onClick={() => run.setWho(o.id)}
                  onKeyDown={(e) =>
                    (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), run.setWho(o.id))
                  }
                >
                  {o.label}
                  <small>{o.sub}</small>
                </div>
              ))}
            </div>
          </div>
        )
      ) : null}
      <div className="two" style={{ opacity: run.dispatching ? 1 : 0.5 }}>
        <TextField
          label={BUDGET_LABEL()}
          value={run.budget}
          onChange={run.setBudget}
          placeholder={budgetPlaceholder(caps?.default_budget_usd)}
          prefix={m3 ? '$' : undefined}
          disabled={!run.dispatching}
        />
        <Select
          label={t('Permission mode')}
          value={run.mode}
          onChange={run.setMode}
          disabled={!run.dispatching}
          options={[
            {
              value: '',
              label: caps?.default_permission_mode
                ? t('Default ({default_permission_mode})', {
                    default_permission_mode: caps.default_permission_mode,
                  })
                : t('Set by you'),
            },
            ...modes.map((m) => ({ value: m, label: MODE_LABEL[m] ?? m })),
          ]}
        />
      </div>
      <ReworkSwitch run={run} />
      <div className="hint">
        {hint ?? t('Runs in a fresh worktree off origin/main and opens a draft PR. ')}
        <b>{t('Never merges')}</b>
      </div>
    </>
  );
}
