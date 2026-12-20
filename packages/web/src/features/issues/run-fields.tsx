'use client';

import { Select, TextField, useSkin } from '@agent-hub/ui';
import type { Board, Capabilities } from '@shared/types';
import { useState } from 'react';

export const MODE_LABEL: Record<string, string> = { approve: 'approve（每个工具调用等你批准）' };
const USE: Record<string, string> = { opus: '设计、跨仓库、难题', sonnet: '小修小改、审查', codex: '并行切片、复核' };

export type RunBody = { profile: string; budget_usd?: number; permission_mode?: string };

/** Short Chinese text for an account failure (spend cap, quota), the CLI's own words otherwise. */
export function blockedText(reason: string) {
  if (/spend cap/i.test(reason)) return '工作区花费额度用完了';
  if (/usage limit|rate.?limit/i.test(reason)) return '用量上限到了';
  if (/quota|credit/i.test(reason)) return '额度或余额不足';
  return reason.length > 60 ? `${reason.slice(0, 60)}…` : reason;
}

export function agoText(at: number, now = Date.now() / 1000) {
  const m = Math.max(0, Math.round((now - at) / 60));
  return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : `${Math.round(m / 60)} 小时前`;
}

/** A budget field: '' = no limit (null), a number > 0, or 'bad'. */
export function parseBudget(raw: string): number | null | 'bad' {
  const t = raw.trim();
  if (!t) return null;
  const b = Number(t);
  return Number.isFinite(b) && b > 0 ? b : 'bad';
}

export const BUDGET_LABEL = '预算上限（美元，留空 = 不限）';

/** The budget field's placeholder: "不限", or the configured default an empty field falls back to. */
export const budgetPlaceholder = (def: number | null | undefined) =>
  typeof def === 'number' && def > 0 ? `留空用默认 $${def}` : '不限';

/** "谁来做" + budget + permission mode, shared by 新建任务 and ＋ 再派一个. `todo` adds "只建任务，先不派". */
export function useRunFields(caps: Capabilities | undefined, opts: { todo: boolean }) {
  const [who, setWho] = useState<string>(opts.todo ? 'todo' : 'free');
  const [budget, setBudget] = useState('');
  const [mode, setMode] = useState('');
  const profiles = caps?.profiles ?? [];
  // a tier whose CLI just failed for an account reason (spend cap, quota) is not "free"
  const usable = profiles.filter((p) => !p.blocked);
  const free =
    usable.find((p) => p.running < p.cap) ?? usable.find((p) => p.name === caps?.default_profile) ?? usable[0] ?? profiles[0];
  const value = (): { body: RunBody } | { error: string } => {
    const profile = who === 'free' || who === 'todo' ? free?.name : who;
    if (!profile) return { error: '没有可用的档位' };
    const b = parseBudget(budget);
    if (b === 'bad') return { error: '预算要填大于 0 的数字（美元），或者留空 = 不限' };
    const m = mode || caps?.default_permission_mode || '';
    return { body: { profile, ...(b !== null ? { budget_usd: b } : {}), ...(m ? { permission_mode: m } : {}) } };
  };
  return { who, setWho, budget, setBudget, mode, setMode, free, profiles, caps, todo: opts.todo, value, dispatching: who !== 'todo' };
}

export function RunFields({ run, board, showWho = true }: { run: ReturnType<typeof useRunFields>; board: Board | undefined; showWho?: boolean }) {
  const m3 = useSkin() === 'material3';
  const caps = run.caps ?? board?.capabilities;
  const { free } = run;
  const freeSub = free ? (free.running < free.cap ? `现在是 ${free.label}（${free.running} / ${free.cap} 在跑）` : `都在忙，会排队给 ${free.label}`) : '没有可用的档位';
  const options: Array<{ id: string; label: string; sub: string }> = [
    ...(run.todo ? [{ id: 'todo', label: '只建任务，先不派', sub: '放进"待办"，之后再派或自己做' }] : []),
    { id: 'free', label: '派给有空的档位', sub: freeSub },
    // every configured tier is offered (the grid wraps to another row); none is hidden to fit the draft's 2 × 2
    ...run.profiles.map((p) => ({
      id: p.name,
      label: p.label,
      sub: p.blocked
        ? `暂不可用：${blockedText(p.blocked.reason)}（${agoText(p.blocked.at)}）`
        : `${USE[p.name] ?? p.model}${!run.todo && (p.running || p.queued) ? ` · ${p.running} / ${p.cap} 在跑${p.queued ? `，${p.queued} 个排队` : ''}` : ''}`,
    })),
  ];
  const modes = caps?.permission_modes?.length ? caps.permission_modes : ['default', 'acceptEdits', 'plan'];
  return (
    <>
      {showWho ? (
        m3 ? (
          <div>
            <div className="flabel">谁来做</div>
            <div className="who" role="radiogroup" aria-label="谁来做">
              {options.map((o) => (
                <label key={o.id} className={run.who === o.id ? 'on' : undefined} onClick={() => run.setWho(o.id)}>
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
            <label>谁来做</label>
            <div className="opts" role="radiogroup" aria-label="谁来做">
              {options.map((o) => (
                <div
                  key={o.id}
                  className={run.who === o.id ? 'opt on' : 'opt'}
                  role="radio"
                  aria-checked={run.who === o.id}
                  tabIndex={0}
                  onClick={() => run.setWho(o.id)}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), run.setWho(o.id))}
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
          label={BUDGET_LABEL}
          value={run.budget}
          onChange={run.setBudget}
          placeholder={budgetPlaceholder(caps?.default_budget_usd)}
          prefix={m3 ? '$' : undefined}
          disabled={!run.dispatching}
        />
        <Select
          label="权限模式"
          value={run.mode}
          onChange={run.setMode}
          disabled={!run.dispatching}
          options={[
            { value: '', label: caps?.default_permission_mode ? `默认（${caps.default_permission_mode}）` : '由你定默认值' },
            ...modes.map((m) => ({ value: m, label: MODE_LABEL[m] ?? m })),
          ]}
        />
      </div>
      <div className="hint">
        派发后：从最新 origin/main 建 worktree，agent 在里面干活；同一仓库同时只跑一个写代码的任务；做完只开草稿 PR，<b>永不自动合并</b>。&quot;有空的档位&quot;= 该模型还有并发名额，不是往已有对话里塞任务。
      </div>
    </>
  );
}
