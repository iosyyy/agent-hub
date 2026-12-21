'use client';

import { Select, TextField, useSkin } from '@agent-hub/ui';
import type { Board, Capabilities } from '@shared/types';
import { useState } from 'react';

import { t } from '@/i18n';

export const MODE_LABEL: Record<string, string> = {
  get approve() {
    return t('approve (each tool call waits for your approval)');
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

export type RunBody = { profile: string; budget_usd?: number; permission_mode?: string };

/** Short Chinese text for an account failure (spend cap, quota), the CLI's own words otherwise. */
export function blockedText(reason: string) {
  if (/spend cap/i.test(reason)) return t('The workspace spend cap is used up');
  if (/usage limit|rate.?limit/i.test(reason)) return t('The usage limit was reached');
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

export const BUDGET_LABEL = (): string => t('Budget cap (dollars; empty = no cap)');

/** The budget field's placeholder: "No cap", or the configured default an empty field falls back to. */
export const budgetPlaceholder = (def: number | null | undefined) =>
  typeof def === 'number' && def > 0 ? t('Empty uses the default ${def}', { def }) : t('No cap');

/** "Who does it" + budget + permission mode, shared by New task and + Dispatch another. `todo` adds "Create only, dispatch later". */
export function useRunFields(caps: Capabilities | undefined, opts: { todo: boolean }) {
  const [who, setWho] = useState<string>(opts.todo ? 'todo' : 'free');
  const [budget, setBudget] = useState('');
  const [mode, setMode] = useState('');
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
      return { error: t('The budget must be a number above 0 (dollars), or empty = no cap') };
    const m = mode || caps?.default_permission_mode || '';
    return {
      body: {
        profile,
        ...(b !== null ? { budget_usd: b } : {}),
        ...(m ? { permission_mode: m } : {}),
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
    free,
    profiles,
    caps,
    todo: opts.todo,
    value,
    dispatching: who !== 'todo',
  };
}

export function RunFields({
  run,
  board,
  showWho = true,
}: {
  run: ReturnType<typeof useRunFields>;
  board: Board | undefined;
  showWho?: boolean;
}) {
  const m3 = useSkin() === 'material3';
  const caps = run.caps ?? board?.capabilities;
  const { free } = run;
  const freeSub = free
    ? free.running < free.cap
      ? t('Now {label} ({running} / {cap} running)', {
          label: free.label,
          running: free.running,
          cap: free.cap,
        })
      : t('All busy; queued for {label}', { label: free.label })
    : t('No profile available');
  const options: Array<{ id: string; label: string; sub: string }> = [
    ...(run.todo
      ? [
          {
            id: 'todo',
            label: t('Create only, dispatch later'),
            sub: t('Put it in "To do" to dispatch later or do it yourself'),
          },
        ]
      : []),
    { id: 'free', label: t('Dispatch to a free profile'), sub: freeSub },
    // every configured tier is offered (the grid wraps to another row); none is hidden to fit the draft's 2 × 2
    ...run.profiles.map((p) => ({
      id: p.name,
      label: p.label,
      sub: p.blocked
        ? t('Unavailable for now: {v0} ({v1})', {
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
            <div className="flabel">{t('Who does it')}</div>
            <div className="who" role="radiogroup" aria-label={t('Who does it')}>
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
            <label>{t('Who does it')}</label>
            <div className="opts" role="radiogroup" aria-label={t('Who does it')}>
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
                : t('You set the default'),
            },
            ...modes.map((m) => ({ value: m, label: MODE_LABEL[m] ?? m })),
          ]}
        />
      </div>
      <div className="hint">
        {t(
          'After dispatch: a worktree is cut from the latest origin/main and the agent works in it; one code-writing task per repo at a time; when done it only opens a draft PR, ',
        )}
        <b>{t('never merges automatically')}</b>
        {t(
          '. "A free profile" = that model still has a free slot, not stuffing the task into an existing conversation.',
        )}
      </div>
    </>
  );
}
