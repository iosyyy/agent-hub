'use client';

import { Button, Select, TextField, useSkin, useToast } from '@agent-hub/ui';
import type { Board, Issue } from '@shared/types';
import { useState } from 'react';

import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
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
    act(
      () =>
        decideApproval(a.id, {
          decision,
          ...(remember ? { remember: true } : {}),
          ...(message.trim() ? { message: message.trim() } : {}),
        }),
      {
        ok:
          decision === 'deny'
            ? t('Denied {tool}', { tool: a.tool })
            : remember
              ? t('{tool} is now always allowed for the rest of this run', { tool: a.tool })
              : t('Allowed {tool}', { tool: a.tool }),
      },
    );
}

const whereOf = (b: Board | undefined, i: Issue, a: ApprovalX) => {
  const w = i.workspaces.find((x) => x.run?.id === a.run_id);
  return w ? [w.model, w.branch].filter(Boolean).join(' · ') : a.run_id;
};

/** The card banner "✋ Waiting for your approval: <tool> · <summary>"; the decision is made in the panel (a click opens it). */
export function CardApprovals({ board, issue }: { board: Board | undefined; issue: Issue }) {
  const m3 = useSkin() === 'material3';
  const aps = issueApprovals(board, issue);
  if (!aps.length) return null;
  const a = aps[0]!;
  return (
    <div className="need" title={t('Open the card to allow or deny in the side panel')}>
      {m3 ? <Sym name="gpp_maybe" /> : <NeedIcon />}
      {/* one text box in both skins: the card cuts it to two lines */}
      <span>
        {t('Waiting for your approval: ')}
        {a.tool} · {a.input_summary || a.summary}
        {aps.length > 1 ? t(' ({v0} more)', { v0: aps.length - 1 }) : ''}
      </span>
    </div>
  );
}

/** Panel box "Waiting for your approval n": every pending call with its input summary and allow / deny / always allow. */
export function ApprovalBox({ board, issue }: { board: Board | undefined; issue: Issue }) {
  const aps = issueApprovals(board, issue);
  if (!aps.length) return null;
  return (
    <div className="box appr" role="region" aria-label={t('Waiting for your approval')}>
      <h3>
        {t('Waiting for your approval')} {aps.length}
      </h3>
      {aps.map((a) => (
        <ApprovalRow key={a.id} board={board} issue={issue} a={a} />
      ))}
    </div>
  );
}

/** One pending call. Deny first asks for an optional reason, which the agent receives as the deny message. */
function ApprovalRow({
  board,
  issue,
  a,
}: {
  board: Board | undefined;
  issue: Issue;
  a: ApprovalX;
}) {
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
        {a.created_at ? (
          <span style={{ fontSize: 12, color: m3 ? undefined : 'var(--ter)' }}>
            {ago(a.created_at, now)}
          </span>
        ) : null}
      </div>
      <pre>{a.input_summary || a.summary || t('(no arguments)')}</pre>
      {denying ? (
        <>
          <TextField
            label={t('Reason for denying (optional, passed on to the agent)')}
            value={why}
            onChange={setWhy}
            placeholder={t("e.g. don't run the full test suite yet, only the changed tests")}
          />
          <div className="btnrow">
            <Button variant="danger" className="sm" onClick={deny}>
              {t('Confirm deny')}
            </Button>
            <Button variant="text" onClick={() => setDenying(false)}>
              {t('Cancel')}
            </Button>
          </div>
        </>
      ) : (
        <div className="btnrow">
          {m3 ? (
            <>
              <md-filled-tonal-button onClick={() => decide(a, 'allow')}>
                {t('Allow')}
              </md-filled-tonal-button>
              <md-outlined-button onClick={() => setDenying(true)}>{t('Deny')}</md-outlined-button>
              <md-text-button onClick={() => decide(a, 'allow', true)}>
                {t('Always allow in this run')} {a.tool}
              </md-text-button>
            </>
          ) : (
            <>
              <Button variant="primary" className="sm" onClick={() => decide(a, 'allow')}>
                {t('Allow')}
              </Button>
              <Button variant="danger" className="sm" onClick={() => setDenying(true)}>
                {t('Deny')}
              </Button>
              <Button variant="text" onClick={() => decide(a, 'allow', true)}>
                {t('Always allow in this run')} {a.tool}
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
    if (b === 'bad')
      return toast.show(
        t('The budget must be a number above 0 (dollars), or empty = no cap'),
        'error',
      );
    void act(
      () =>
        approveRunRequest(rq.id, {
          ...(b !== null ? { budget_usd: b } : {}),
          ...(mode ? { permission_mode: mode } : {}),
        }),
      {
        ok: (r) =>
          r.run?.state === 'queued'
            ? t('Approved; the dispatch is queued')
            : t('Approved and dispatched'),
      },
    );
  };
  const reject = () =>
    void act(() => rejectRunRequest(rq.id, {}), { ok: t('Dispatch request denied') });
  const modes = caps?.permission_modes?.length
    ? caps.permission_modes
    : ['default', 'acceptEdits', 'plan'];
  return (
    <div className="ap">
      <div className="apt">
        <b>{profile?.label ?? rq.profile}</b>
        {rq.requested_by ? (
          <span className="tag">
            {rq.requested_by} {t('Request')}
          </span>
        ) : null}
        <span className="grow" />
        {rq.created_at ? (
          <span style={{ fontSize: 12, color: m3 ? undefined : 'var(--ter)' }}>
            {ago(rq.created_at, now)}
          </span>
        ) : null}
      </div>
      {rq.note ? <pre>{rq.note}</pre> : null}
      {rq.error ? (
        <div className="formerr">
          {t('The last approval was not dispatched: ')}
          {rq.error}
        </div>
      ) : null}
      <div className="two">
        <TextField
          label={BUDGET_LABEL()}
          value={budget}
          onChange={setBudget}
          placeholder={budgetPlaceholder(caps?.default_budget_usd)}
          prefix={m3 ? '$' : undefined}
        />
        <Select
          label={t('Permission mode')}
          value={mode}
          onChange={setMode}
          options={[
            ...(caps?.default_permission_mode ? [] : [{ value: '', label: t('Default') }]),
            ...modes.map((m) => ({ value: m, label: MODE_LABEL[m] ?? m })),
          ]}
        />
      </div>
      <div className="btnrow">
        {m3 ? (
          <>
            <md-filled-tonal-button onClick={approve}>
              {t('Approve dispatch')}
            </md-filled-tonal-button>
            <md-outlined-button onClick={reject}>{t('Deny')}</md-outlined-button>
          </>
        ) : (
          <>
            <Button variant="primary" className="sm" onClick={approve}>
              {t('Approve dispatch')}
            </Button>
            <Button variant="danger" className="sm" onClick={reject}>
              {t('Deny')}
            </Button>
          </>
        )}
        <span style={{ fontSize: 12, color: m3 ? undefined : 'var(--ter)' }}>
          {t('Money is spent only after you approve; agents cannot dispatch by themselves')}
        </span>
      </div>
    </div>
  );
}

/** Panel box "Agent dispatch request n" (MCP start_run requests waiting for the user's click). */
export function RunRequestBox({ board, issue }: { board: Board | undefined; issue: Issue }) {
  const rqs = issueRunRequests(issue);
  if (!rqs.length) return null;
  return (
    <div className="box appr" role="region" aria-label={t('Agent dispatch request')}>
      <h3>
        {t('Agent dispatch request')} {rqs.length}
      </h3>
      {rqs.map((rq) => (
        <RunRequestRow key={rq.id} board={board} rq={rq} />
      ))}
    </div>
  );
}
