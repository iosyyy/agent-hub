'use client';

import { IconButton, useSkin } from '@agent-hub/ui';
import type { Board, Issue, Workspace } from '@shared/types';
import Link from 'next/link';
import { type MouseEvent, type ReactNode, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { useIssuePickers } from '@/features/issues/pickers';
import { workspaceTabs } from '@/features/workspace-tabs';
import { deleteRelation, stopRun } from '@/lib/api';
import { claimText, colLabel, hhmm, isAutoMember, issueById, issueTags, projectById, projectName, RELATION_LABEL, SOURCE_LABEL, STATE_SOURCE_LABEL } from '@/lib/board';
import { CAT_SOURCE_LABEL, categoryOf } from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';
import { useRunLog } from '@/lib/queries';
import { IssueTitle, PrioChip, TagChip, useToneColor } from '@/views/bits';

import { CategoryChip } from '../hierarchy/bits';
import { EstimateEdit } from '../hierarchy/EstimateEdit';

/** "由 agent 选" after a value the task's agent picked itself (set_meta); other sources say where it came from. */
function BySource({ src }: { src: string | null | undefined }) {
  if (!src || src === 'user') return null;
  const t = CAT_SOURCE_LABEL[src as keyof typeof CAT_SOURCE_LABEL] ?? src;
  return (
    <span className="bytag" title={src === 'agent' ? '这个任务的 agent 自己选的；你改了以后它不会再改' : `来源：${t}`}>
      {t}
    </span>
  );
}

const issueHref = (id: string) => `/?issue=${encodeURIComponent(id)}`;

/** A text action in a row or a box title: `.linkbtn` (board-v2) / md-text-button (material3). */
export function LinkAction({ children, onClick, title, disabled, trailingIcon }: { children: ReactNode; onClick: (e: MouseEvent<HTMLElement>) => void; title?: string; disabled?: boolean; trailingIcon?: string }) {
  const m3 = useSkin() === 'material3';
  if (m3)
    return (
      <md-text-button onClick={onClick} title={title} disabled={disabled} trailing-icon={trailingIcon ? true : undefined}>
        {children}
        {trailingIcon ? (
          <span className="sym" slot="icon" aria-hidden="true">
            {trailingIcon}
          </span>
        ) : null}
      </md-text-button>
    );
  return (
    <button type="button" className="linkbtn" onClick={onClick} title={title} disabled={disabled}>
      {children}
      {trailingIcon ? ' ▾' : ''}
    </button>
  );
}

const el = (e: MouseEvent<HTMLElement>) => e.currentTarget as HTMLElement;

/** 状态 (column control), 优先级, 标签, 需求, 父任务 rows of the panel, plus 最近一步. Board design B moved the card's
 *  自动归入 / 已手动固定 / 状态为推断 tags and the running card's last step here. */
export function PanelRows({ board, issue: i }: { board: Board | undefined; issue: Issue }) {
  const pk = useIssuePickers(board);
  const p = projectById(board, i.project_id);
  const auto = isAutoMember(board, i);
  const ws = i.workspaces[0];
  const src = ws ? (SOURCE_LABEL[ws.source] ?? ws.source) : '';
  const parent = issueById(board, i.parent_id);
  const tags = issueTags(board, i);
  const cat = categoryOf(i);
  return (
    <>
      <div className="row">
        <span>状态</span>
        <span>
          {colLabel(i.column)}
          {i.archived ? ' · 已归档' : ''}{' '}
          {i.state_source === 'hook' || i.state_source === 'agent' ? (
            <>
              <span className="tag" title="状态来自对话自己上报，不是从记录推断">
                {STATE_SOURCE_LABEL[i.state_source]}
              </span>{' '}
            </>
          ) : i.state_guessed ? (
            <>
              <span className="tag guess">{src || '来源'} · 状态为推断</span>{' '}
            </>
          ) : null}
          <LinkAction onClick={(e) => pk.column(el(e), i)} trailingIcon="arrow_drop_down" title="放到哪一列">
            {i.column_source === 'manual' ? '手动' : '跟随自动'}
          </LinkAction>
        </span>
      </div>
      <div className="row">
        <span>类型</span>
        <span>
          <CategoryChip cat={cat.cat} onClick={(e) => pk.category(el(e), i)} />
          <BySource src={cat.src === 'default' ? null : cat.src} />
        </span>
      </div>
      <div className="row">
        <span>优先级</span>
        <span>
          <PrioChip p={i.priority} onClick={(e) => pk.priority(el(e), i)} />
          <BySource src={i.priority_source} />
        </span>
      </div>
      <div className="row">
        <span>标签</span>
        <span className="vals">
          {tags.map((t) => (
            <TagChip key={t.id} name={t.name} color={t.color} />
          ))}
          <LinkAction onClick={(e) => pk.tags(el(e), i)}>＋ 标签</LinkAction>
          <BySource src={i.tags_source} />
        </span>
      </div>
      <div className="row">
        <span>估算</span>
        <span>
          <EstimateEdit issue={i} />
          {typeof i.estimate === 'number' ? null : <span className="hint-inline"> 像 Jira 的故事点，需求页会加总</span>}
        </span>
      </div>
      <div className="row">
        <span>需求</span>
        <span>
          {p ? (
            <Link className="plain" href={`/project?id=${encodeURIComponent(p.id)}`} title="打开需求页">
              {projectName(p)}
            </Link>
          ) : (
            '未归类'
          )}{' '}
          <LinkAction onClick={(e) => pk.project(el(e), i)} title="改需求">
            改
          </LinkAction>
          {auto ? (
            <>
              {' '}
              <span className="tag">自动归入 · {i.membership.evidence || '规则'}</span>
            </>
          ) : null}
          {i.membership?.locked ? (
            <>
              {' '}
              <span className="tag lock">已手动固定</span>
            </>
          ) : null}
        </span>
      </div>
      {i.claims?.length ? (
        <div className="row">
          <span>声明</span>
          <span>
            {i.claims.map((c) => (
              <div key={c.session} title={c.session}>
                <span className="tag">由 agent 自己声明</span> {claimText(c, board?.now ?? c.updated_at ?? 0)}
              </div>
            ))}
          </span>
        </div>
      ) : null}
      <div className="row">
        <span>父任务</span>
        <span>
          {parent ? (
            <Link className="plain" href={issueHref(parent.id)}>
              {parent.key ? `${parent.key} ` : ''}
              <IssueTitle title={parent.title} />
            </Link>
          ) : (
            '无'
          )}{' '}
          <LinkAction onClick={(e) => pk.parent(el(e), i)}>{parent ? '改' : '设置'}</LinkAction>
        </span>
      </div>
      {i.last_step ? (
        <div className="row">
          <span>最近一步</span>
          <span className="last-step">{i.last_step}</span>
        </div>
      ) : null}
    </>
  );
}

/** 子任务 and 关联 boxes; when the issue has neither, one compact row with both "＋" actions. */
export function TreeAndRelations({ board, issue: i }: { board: Board | undefined; issue: Issue }) {
  const m3 = useSkin() === 'material3';
  const tone = useToneColor();
  const { openNew, fixture } = useShell();
  const act = useAction(fixture);
  const pk = useIssuePickers(board);
  const kids = (i.children ?? []).map((id) => issueById(board, id)).filter((x): x is Issue => !!x);
  const rels = (i.relations ?? []).map((r) => ({ r, x: issueById(board, r.issue_id) }));
  const dot = (c: string) => tone(c === 'done' ? 'ok' : c === 'attention' ? 'warn' : c === 'running' ? 'blue' : 'none');
  const addKid = () => openNew({ parent_id: i.id, project_id: i.project_id ?? undefined });
  if (!kids.length && !rels.length)
    return (
      <div className="row">
        <span>关联</span>
        <span>
          无 <LinkAction onClick={addKid}>＋ 子任务</LinkAction> <LinkAction onClick={(e) => pk.relation(el(e), i)}>＋ 关联</LinkAction>
        </span>
      </div>
    );
  return (
    <>
      <div className="box">
        <h3>
          {kids.length ? `子任务 ${kids.length}` : '子任务'}
          <LinkAction onClick={addKid}>＋ 子任务</LinkAction>
        </h3>
        {kids.length ? (
          kids.map((k) => (
            <Link key={k.id} className="sub" href={issueHref(k.id)}>
              <span className="dot" style={{ background: dot(k.column) }} />
              <span className="st">{k.title}</span>
              <span className="tag">{colLabel(k.column)}</span>
              {m3 ? <md-ripple /> : null}
            </Link>
          ))
        ) : (
          <div className="step" style={{ color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' }}>
            没有子任务
          </div>
        )}
      </div>
      <div className="box">
        <h3>
          关联
          <LinkAction onClick={(e) => pk.relation(el(e), i)}>＋ 关联</LinkAction>
        </h3>
        {rels.length ? (
          rels.map(({ r, x }) => (
            <div className="rel" key={r.id}>
              <span className="rt">{RELATION_LABEL[r.type] ?? r.type}</span>
              {x ? <Link href={issueHref(x.id)}><IssueTitle title={x.title} /></Link> : <span style={{ flex: 1 }}>{r.issue_id}</span>}
              {x ? <span className="tag">{colLabel(x.column)}</span> : null}
              {m3 ? (
                <IconButton icon="close" label="去掉这条关联" className="x" onClick={() => act(() => deleteRelation(r.id), { ok: '已去掉关联' })} />
              ) : (
                <button type="button" className="x" title="去掉这条关联" aria-label="去掉这条关联" onClick={() => act(() => deleteRelation(r.id), { ok: '已去掉关联' })}>
                  ✕
                </button>
              )}
            </div>
          ))
        ) : (
          <div className="step" style={{ color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' }}>
            没有关联
          </div>
        )}
      </div>
    </>
  );
}

const RUN_STATE: Record<string, string> = { queued: '排队中', running: '运行中', done: '已完成', failed: '失败', stopped: '已停止', awaiting_approval: '等批准' };
const LOG_KIND: Record<string, string> = { text: 'agent', tool: '工具', result: '结果', error: '错误', system: '系统' };

function RunLog({ runId }: { runId: string }) {
  const q = useRunLog(runId);
  if (q.isPending) return <div className="runlog">读取中…</div>;
  if (q.error) return <div className="runlog">{q.error.message}</div>;
  const log = q.data?.log ?? [];
  return (
    <div className="runlog" role="log" aria-label="运行日志" aria-live="polite">
      {log.length ? (
        log.map((l, n) => (
          <div className={`ll ${l.kind}`} key={n}>
            <b>{LOG_KIND[l.kind] ?? l.kind}</b>
            {l.text}
          </div>
        ))
      ) : (
        <div className="ll system">还没有输出</div>
      )}
    </div>
  );
}

/**
 * Under each workspace: tabs (概览 + whatever the workspace UI registers), the run line, and the actions
 * (停止 / 发消息 / 运行日志 for hub runs, 移到… for every conversation).
 */
export function WorkspaceExtras({ board, issue, w, overview, onMessage }: { board: Board | undefined; issue: Issue; w: Workspace; overview: ReactNode; onMessage: (w: Workspace) => void }) {
  const m3 = useSkin() === 'material3';
  const { fixture } = useShell();
  const act = useAction(fixture);
  const pk = useIssuePickers(board);
  const [tab, setTab] = useState('overview');
  const [log, setLog] = useState(false);
  const run = w.run;
  const tabs = workspaceTabs.filter((t) => {
    try {
      return t.when(w as unknown as Record<string, unknown>);
    } catch {
      return false;
    }
  });
  const active = tabs.find((t) => t.id === tab);
  const live = run && (run.state === 'running' || run.state === 'queued');
  const stop = () => run && act(() => stopRun(run.id), { ok: '已停止' });
  const btn = (label: string, onClick: (e: MouseEvent<HTMLElement>) => void, danger = false, pressed?: boolean) =>
    m3 ? (
      <md-outlined-button class={danger ? 'm3-danger' : undefined} onClick={onClick} aria-pressed={pressed}>
        {label}
      </md-outlined-button>
    ) : (
      <button type="button" className={danger ? 'btn sm danger' : 'btn sm'} onClick={onClick} aria-pressed={pressed}>
        {label}
      </button>
    );
  return (
    <>
      {tabs.length || run ? (
        <div className="wtabs" role="tablist" aria-label="这个执行">
          <button type="button" role="tab" aria-selected={!active} className={!active ? 'on' : undefined} onClick={() => setTab('overview')}>
            概览
          </button>
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={active?.id === t.id} className={active?.id === t.id ? 'on' : undefined} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
      ) : null}
      {active ? (
        <active.Component issueId={issue.id} workspaceId={w.id} />
      ) : (
        <>
          {run ? (
            <div className="runline">
              <b>{RUN_STATE[run.state] ?? run.state}</b>·{' '}
              {run.budget_usd != null ? (run.cost_usd != null ? `$${run.cost_usd.toFixed(2)} / $${run.budget_usd}` : `预算 $${run.budget_usd}`) : run.cost_usd != null ? `$${run.cost_usd.toFixed(2)} / 不限` : '预算不限'}
              {run.permission_mode ? ` · ${run.permission_mode === 'approve' ? 'approve（逐个批准）' : run.permission_mode}` : ''}
              {run.started_at ? ` · 开始于 ${hhmm(run.started_at)}` : ''}
              {run.error ? <span style={{ color: m3 ? 'var(--md-sys-color-error)' : 'var(--red)' }}> · {run.error}</span> : null}
            </div>
          ) : null}
          {overview}
          <div className="wsact">
            {live ? btn('停止', stop, true) : null}
            {run ? btn('发消息', () => onMessage(w)) : null}
            {run ? btn(m3 ? '运行日志' : log ? '运行日志 ▴' : '运行日志 ▾', () => setLog((x) => !x), false, log) : null}
            {tabs.some((t) => t.id === 'chat') ? btn('在看板里聊', () => setTab('chat')) : null}
            {btn('移到…', (e) => pk.move(el(e), issue, w))}
          </div>
          {run && log ? <RunLog runId={run.id} /> : null}
        </>
      )}
    </>
  );
}
