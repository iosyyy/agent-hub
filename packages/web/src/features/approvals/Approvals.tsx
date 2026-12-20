'use client';

import { Button, Select, TextField, useSkin, useToast } from '@agent-hub/ui';
import type { Board, Issue } from '@shared/types';
import { useState } from 'react';

import { useShell } from '@/components/shell-context';
import { approveRunRequest, decideApproval, rejectRunRequest } from '@/lib/api';
import { ago, issueApprovals, issueRunRequests } from '@/lib/board';
import { useAction } from '@/lib/mutations';
import type { ApprovalX, RunRequest } from '@/lib/types-extra';
import { NeedIcon, Sym } from '@/views/bits';

import { BUDGET_LABEL, budgetPlaceholder, MODE_LABEL, parseBudget } from '../issues/run-fields';

/** allow / deny / always-allow one pending tool call (docs/api-v3.md § H, needs the page token). */
function useDecide() {
  const { fixture } = useShell();
  const act = useAction(fixture);
  return (a: ApprovalX, decision: 'allow' | 'deny', remember = false, message = '') =>
    act(() => decideApproval(a.id, { decision, ...(remember ? { remember: true } : {}), ...(message.trim() ? { message: message.trim() } : {}) }), {
      ok: decision === 'deny' ? `已拒绝 ${a.tool}` : remember ? `本次运行之后的 ${a.tool} 都直接允许` : `已允许 ${a.tool}`,
    });
}

const whereOf = (b: Board | undefined, i: Issue, a: ApprovalX) => {
  const w = i.workspaces.find((x) => x.run?.id === a.run_id);
  return w ? [w.model, w.branch].filter(Boolean).join(' · ') : a.run_id;
};

/** The card banner "✋ 等你批准：<tool> · <summary>"; the decision is made in the panel (a click opens it). */
export function CardApprovals({ board, issue }: { board: Board | undefined; issue: Issue }) {
  const m3 = useSkin() === 'material3';
  const aps = issueApprovals(board, issue);
  if (!aps.length) return null;
  const a = aps[0]!;
  return (
    <div className="need" title="点开卡片在侧栏里允许或拒绝">
      {m3 ? <Sym name="gpp_maybe" /> : <NeedIcon />}
      {/* one text box in both skins: the card cuts it to two lines */}
      <span>
        等你批准：{a.tool} · {a.input_summary || a.summary}
        {aps.length > 1 ? `（还有 ${aps.length - 1} 个）` : ''}
      </span>
    </div>
  );
}

/** Panel box "等你批准 n": every pending call with its input summary and allow / deny / always allow. */
export function ApprovalBox({ board, issue }: { board: Board | undefined; issue: Issue }) {
  const aps = issueApprovals(board, issue);
  if (!aps.length) return null;
  return (
    <div className="box appr" role="region" aria-label="等你批准">
      <h3>等你批准 {aps.length}</h3>
      {aps.map((a) => (
        <ApprovalRow key={a.id} board={board} issue={issue} a={a} />
      ))}
    </div>
  );
}

/** One pending call. 拒绝 first asks for an optional reason, which the agent receives as the deny message. */
function ApprovalRow({ board, issue, a }: { board: Board | undefined; issue: Issue; a: ApprovalX }) {
  const m3 = useSkin() === 'material3';
  const decide = useDecide();
  const [denying, setDenying] = useState(false);
  const [why, setWhy] = useState('');
  const now = board?.now ?? 0;
  const deny = async () => {
    const r = await decide(a, 'deny', false, why);
    if (r) setDenying(false);
  };
  return (
    <div className="ap">
      <div className="apt">
        <b>{a.tool}</b>
        <span className="tag">{whereOf(board, issue, a)}</span>
        <span className="grow" />
        {a.created_at ? <span style={{ fontSize: 12, color: m3 ? undefined : 'var(--ter)' }}>{ago(a.created_at, now)}</span> : null}
      </div>
      <pre>{a.input_summary || a.summary || '（没有参数）'}</pre>
      {denying ? (
        <>
          <TextField label="拒绝理由（可选，会转告 agent）" value={why} onChange={setWhy} placeholder="例如：先别跑全量测试，只跑改动的" />
          <div className="btnrow">
            <Button variant="danger" className="sm" onClick={deny}>
              确认拒绝
            </Button>
            <Button variant="text" onClick={() => setDenying(false)}>
              取消
            </Button>
          </div>
        </>
      ) : (
        <div className="btnrow">
          {m3 ? (
            <>
              <md-filled-tonal-button onClick={() => decide(a, 'allow')}>允许</md-filled-tonal-button>
              <md-outlined-button onClick={() => setDenying(true)}>拒绝</md-outlined-button>
              <md-text-button onClick={() => decide(a, 'allow', true)}>本次运行总是允许 {a.tool}</md-text-button>
            </>
          ) : (
            <>
              <Button variant="primary" className="sm" onClick={() => decide(a, 'allow')}>
                允许
              </Button>
              <Button variant="danger" className="sm" onClick={() => setDenying(true)}>
                拒绝
              </Button>
              <Button variant="text" onClick={() => decide(a, 'allow', true)}>
                本次运行总是允许 {a.tool}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function RunRequestRow({ board, rq }: { board: Board | undefined; rq: RunRequest }) {
  const m3 = useSkin() === 'material3';
  const { fixture } = useShell();
  const act = useAction(fixture);
  const toast = useToast();
  const caps = board?.capabilities;
  const [budget, setBudget] = useState(rq.budget_usd != null ? String(rq.budget_usd) : '');
  const [mode, setMode] = useState(caps?.default_permission_mode ?? '');
  const profile = caps?.profiles.find((p) => p.name === rq.profile);
  const now = board?.now ?? 0;
  const approve = () => {
    const b = parseBudget(budget);
    if (b === 'bad') return toast.show('预算要填大于 0 的数字（美元），或者留空 = 不限', 'error');
    void act(() => approveRunRequest(rq.id, { ...(b !== null ? { budget_usd: b } : {}), ...(mode ? { permission_mode: mode } : {}) }), { ok: (r) => (r.run?.state === 'queued' ? '已批准，派发在排队' : '已批准并派发') });
  };
  const reject = () => void act(() => rejectRunRequest(rq.id, {}), { ok: '已拒绝这个派发申请' });
  const modes = caps?.permission_modes?.length ? caps.permission_modes : ['default', 'acceptEdits', 'plan'];
  return (
    <div className="ap">
      <div className="apt">
        <b>{profile?.label ?? rq.profile}</b>
        {rq.requested_by ? <span className="tag">{rq.requested_by} 申请</span> : null}
        <span className="grow" />
        {rq.created_at ? <span style={{ fontSize: 12, color: m3 ? undefined : 'var(--ter)' }}>{ago(rq.created_at, now)}</span> : null}
      </div>
      {rq.note ? <pre>{rq.note}</pre> : null}
      {rq.error ? <div className="formerr">上次批准没派出去：{rq.error}</div> : null}
      <div className="two">
        <TextField label={BUDGET_LABEL} value={budget} onChange={setBudget} placeholder={budgetPlaceholder(caps?.default_budget_usd)} prefix={m3 ? '$' : undefined} />
        <Select label="权限模式" value={mode} onChange={setMode} options={[...(caps?.default_permission_mode ? [] : [{ value: '', label: '默认' }]), ...modes.map((m) => ({ value: m, label: MODE_LABEL[m] ?? m }))]} />
      </div>
      <div className="btnrow">
        {m3 ? (
          <>
            <md-filled-tonal-button onClick={approve}>批准派发</md-filled-tonal-button>
            <md-outlined-button onClick={reject}>拒绝</md-outlined-button>
          </>
        ) : (
          <>
            <Button variant="primary" className="sm" onClick={approve}>
              批准派发
            </Button>
            <Button variant="danger" className="sm" onClick={reject}>
              拒绝
            </Button>
          </>
        )}
        <span style={{ fontSize: 12, color: m3 ? undefined : 'var(--ter)' }}>批准才会花钱；agent 自己不能派发</span>
      </div>
    </div>
  );
}

/** Panel box "agent 申请派发 n" (MCP start_run requests waiting for the user's click). */
export function RunRequestBox({ board, issue }: { board: Board | undefined; issue: Issue }) {
  const rqs = issueRunRequests(issue);
  if (!rqs.length) return null;
  return (
    <div className="box appr" role="region" aria-label="agent 申请派发">
      <h3>agent 申请派发 {rqs.length}</h3>
      {rqs.map((rq) => (
        <RunRequestRow key={rq.id} board={board} rq={rq} />
      ))}
    </div>
  );
}
