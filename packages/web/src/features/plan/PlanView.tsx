'use client';

import './plan.css';

import { Button, Select, Switch, useToast } from '@agent-hub/ui';
import type { Board, PatchPlanBody, Plan, PlanTask } from '@shared/types';
import { useEffect, useRef, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
import { patchPlan, planAct } from '@/lib/api';
import { useAction } from '@/lib/mutations';
import { useUrlState } from '@/lib/url-state';

import { afterMerge, batches, heldBack, newTaskId, settled, stuck } from './plan';
import { PlanFlow, planTaskId } from './PlanFlow';
import { TaskEditor } from './TaskEditor';
import { useSetPlan } from './use-plan';

const SAVE_MS = 500;
const usd = (v: number) => `$${Number.isInteger(v) ? v : v.toFixed(2)}`;
const label = (board: Board, name: string) =>
  board.capabilities?.profiles?.find((x) => x.name === name)?.label ?? name;

type Props = { board: Board; plan: Plan; fixture: boolean };

export function PlanView(props: Props & { onSplit: () => void }) {
  const { plan } = props;
  if (plan.state === 'splitting') return <Splitting {...props} />;
  if (plan.state === 'failed') return <Failed {...props} />;
  if (plan.state === 'ready') return <Ready key={plan.id} {...props} />;
  return <UnderWay {...props} />;
}

function useSeconds(since: number) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.round(now - since));
  return s < 60 ? t('{n} s', { n: s }) : t('{m} min {s} s', { m: Math.floor(s / 60), s: s % 60 });
}

/** An agent reads the code: what it looked at so far, from its own tool calls. */
function Splitting({ board, plan, fixture }: Props) {
  const act = useAction(fixture);
  const set = useSetPlan(plan.project_id);
  const took = useSeconds(plan.created_at);
  return (
    <section className="pl-think" aria-live="polite">
      <b>{t('{who} is splitting it', { who: label(board, plan.profile) })}</b> <span className="pl-mut">{took}</span>
      <ul>
        {plan.repos.map((r) => (
          <li key={r} data-now={plan.reading === r || undefined} data-ok={(!!plan.files[r] && plan.reading !== r) || undefined}>
            {plan.files[r] ? t('Reading {repo}: {n} lookups', { repo: r, n: plan.files[r] }) : t('Reading {repo}', { repo: r })}
          </li>
        ))}
        <li>{t('Tasks and their order')}</li>
      </ul>
      <Button onClick={() => void act(() => planAct(plan.id, 'drop')).then(set)}>{t('Cancel')}</Button>
    </section>
  );
}

function Failed({ plan, fixture, onSplit }: Props & { onSplit: () => void }) {
  const act = useAction(fixture);
  const set = useSetPlan(plan.project_id);
  return (
    <div className="pl-ban" role="alert">
      <span>
        <b>{t('Couldn\'t split it')}</b>
        <small>{plan.error}</small>
      </span>
      <span className="pl-acts">
        <Button onClick={onSplit}>{t('Try again')}</Button>
        <Button variant="text" onClick={() => void act(() => planAct(plan.id, 'drop')).then(set)}>
          {t('Close')}
        </Button>
      </span>
    </div>
  );
}

/** What is wrong with the draft, in words; null when it can be saved. */
export function problem(tasks: PlanTask[]): string | null {
  if (tasks.some((x) => !x.title.trim())) return t('Every task needs a title');
  if (tasks.some((x) => !(x.budget_usd > 0))) return t('Every task needs a budget');
  return null;
}

const edits = (tasks: PlanTask[]): NonNullable<PatchPlanBody['tasks']> =>
  tasks.map(({ id, category, title, body, accept, repo, profile, budget_usd, deps }) => ({
    id, category, title, body, accept, repo, profile, budget_usd, deps,
  }));

/** The plan before the user's yes: a flow chart, an editor for the picked task, the terms, and the yes. */
function Ready({ board, plan, fixture }: Props) {
  const act = useAction(fixture);
  const toast = useToast();
  const set = useSetPlan(plan.project_id);
  const [tasks, setTasks] = useState(plan.tasks);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(tasks);

  const flush = async (): Promise<boolean> => {
    if (!pending.current) return true;
    clearTimeout(pending.current);
    pending.current = null;
    return !!(await act(() => patchPlan(plan.id, { tasks: edits(latest.current) })));
  };
  const change = (next: PlanTask[]) => {
    latest.current = next;
    setTasks(next);
    if (pending.current) clearTimeout(pending.current);
    // an unfinished edit (an empty title, no budget) is kept here and saved once it is complete
    pending.current = setTimeout(() => void (problem(latest.current) ? null : flush()), SAVE_MS);
  };
  useEffect(
    () => () => {
      if (!pending.current) return;
      clearTimeout(pending.current);
      if (!problem(latest.current)) void patchPlan(plan.id, { tasks: edits(latest.current) }).catch(() => {});
    },
    [plan.id],
  );

  const term = (body: PatchPlanBody) => void act(() => patchPlan(plan.id, body)).then(set);
  const finish = async (how: 'start' | 'save') => {
    const bad = problem(latest.current);
    if (bad) return toast.show(bad, 'error');
    setBusy(true);
    const r = (await flush()) && (await act(() => planAct(plan.id, how), {
      ok: how === 'start' ? t('Started. The next batches follow by themselves') : t('Saved as To dos'),
    }));
    setBusy(false);
    if (r) set(r);
  };
  const task = tasks.find((x) => x.id === picked);
  const add = () => {
    const id = newTaskId(tasks);
    const blank: PlanTask = {
      ...tasks[0]!, id, title: '', body: '', accept: '', deps: [], issue_id: '', run_id: '', wid: '', pr: null, budget_usd: 2,
    };
    change([...tasks, blank]);
    setPicked(id);
  };
  const capped = tasks.filter((x) => !plan.uncapped.includes(label(board, x.profile)));
  const loose = [...new Set(tasks.filter((x) => !capped.includes(x)).map((x) => label(board, x.profile)))];
  const total = capped.reduce((n, x) => n + (x.budget_usd || 0), 0);
  return (
    <>
      <div className="pl-sum">
        <b>{t('Plan: {n} tasks in {m} batches', { n: tasks.length, m: batches(tasks).length })}</b>
        <span className="pl-mut">{t('Nothing has started. Pick a task to change it')}</span>
        <span className="pl-acts">
          <Button variant="text" onClick={() => void act(() => planAct(plan.id, 'drop')).then(set)}>
            {t('Discard')}
          </Button>
          <Button onClick={add} disabled={tasks.length >= 12}>
            {t('+ Add one')}
          </Button>
        </span>
      </div>
      <div className={task ? 'pl-work ed' : 'pl-work'}>
        <PlanFlow board={board} tasks={tasks} run={false} selected={picked} onPick={(x) => setPicked(x.id === picked ? null : x.id)} />
        {task ? (
          <TaskEditor
            key={task.id}
            board={board}
            tasks={tasks}
            task={task}
            onChange={(next) => change(latest.current.map((x) => (x.id === next.id ? next : x)))}
            onDelete={() => {
              change(tasks.filter((x) => x.id !== task.id).map((x) => ({ ...x, deps: x.deps.filter((d) => d !== task.id) })));
              setPicked(null);
            }}
            onClose={() => setPicked(null)}
          />
        ) : null}
      </div>
      <div className="pl-terms">
        <span className="pl-total">
          <b>{t('At most {usd}', { usd: usd(total) })}</b>
          {loose.length ? <small>{t('{who}: no cap possible', { who: loose.join(', ') })}</small> : null}
        </span>
        <label>
          {t('Side by side')}
          <Select
            value={String(plan.par)}
            onChange={(v) => term({ par: Number(v) })}
            options={Array.from({ length: plan.max_par }, (_, n) => ({ value: String(n + 1), label: String(n + 1) }))}
          />
        </label>
        <label>
          {t('Next batch')}
          <Select
            value={plan.start_when}
            onChange={(v) => term({ start_when: v as Plan['start_when'] })}
            options={[
              { value: 'merged', label: t('when you merged the PRs before') },
              { value: 'done', label: t('as soon as the ones before finish') },
            ]}
          />
        </label>
        <label title={t('Failed checks, review comments and conflicts on its PR go back to it, up to {n} rounds', { n: 3 })}>
          <Switch checked={plan.rework} onChange={(rework) => term({ rework })} label={t('Auto rework')} />
          {t('Auto rework')}
        </label>
        <span className="pl-note">{t('Each task gets a draft PR. Merging stays with you')}</span>
        <span className="pl-acts">
          <Button onClick={() => void finish('save')} disabled={busy}>
            {t('Save as To dos')}
          </Button>
          <Button variant="primary" onClick={() => void finish('start')} disabled={busy}>
            {t('Agree and start')}
          </Button>
        </span>
      </div>
    </>
  );
}

function hint(board: Board, plan: Plan): string {
  const m = afterMerge(plan.tasks);
  if (!m || plan.start_when !== 'merged') return '';
  const id = (x: PlanTask) => planTaskId(board, plan.tasks, x);
  return m.rest.length
    ? t('Once PR #{n} is merged, {next} only waits for {rest}', { n: m.merge.pr!.number, next: id(m.next), rest: m.rest.map(id).join(', ') })
    : t('Once PR #{n} is merged, {next} starts', { n: m.merge.pr!.number, next: id(m.next) });
}

/** The plan at work: who does what, what waits for the user, and what to do about a task that stopped. */
function UnderWay({ board, plan, fixture }: Props) {
  const { openHandover } = useShell();
  const openIssue = useUrlState((x) => x.openIssue);
  const act = useAction(fixture);
  const set = useSetPlan(plan.project_id);
  const go = (how: Parameters<typeof planAct>[1], body = {}) => void act(() => planAct(plan.id, how, body)).then(set);
  const done = plan.tasks.filter(settled).length;
  const more = hint(board, plan);
  return (
    <>
      {plan.tasks.filter(stuck).map((x) => {
        const held = heldBack(plan.tasks, x.id).length;
        const spent = x.status === 'stopped' && !!x.run_id && x.cost_usd >= x.budget_usd * 0.98;
        return (
          <div className="pl-ban" role="alert" key={x.id}>
            <span>
              <b>
                {planTaskId(board, plan.tasks, x)} {x.status === 'asks' ? t('asks you') : t('stopped')}
                {x.text ? `: ${x.text}` : ''}
              </b>
              {held ? <small>{held === 1 ? t('1 later task waits for it') : t('{n} later tasks wait for it', { n: held })}</small> : null}
            </span>
            <span className="pl-acts">
              {x.status === 'asks' ? (
                <Button onClick={() => openIssue(x.issue_id)}>{t('Answer')}</Button>
              ) : (
                <Button onClick={() => go(`tasks/${x.id}/resume`, spent ? { add_usd: 2 } : {})}>
                  {spent ? t('Add $2 and go on') : t('Go on')}
                </Button>
              )}
              {x.wid ? <Button onClick={() => openHandover(x.wid)}>{t('Hand over…')}</Button> : null}
              <Button onClick={() => go(`tasks/${x.id}/skip`)}>{t('Skip it')}</Button>
            </span>
          </div>
        );
      })}
      <div className="pl-sum">
        <b>{t('{n}/{m} done', { n: done, m: plan.tasks.length })}</b>
        <span className="pl-mut">
          {[plan.state === 'paused' ? t('Paused: nothing new starts') : '', t('Spent {a} of at most {b}', { a: usd(plan.spent_usd), b: usd(plan.cap_usd) }), more]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      <PlanFlow board={board} tasks={plan.tasks} run selected={null} onPick={(x) => (x.issue_id ? openIssue(x.issue_id) : undefined)} />
    </>
  );
}

/** The header buttons of a plan under way. */
export function PlanHeadActions({ plan, fixture }: { plan: Plan; fixture: boolean }) {
  const act = useAction(fixture);
  const set = useSetPlan(plan.project_id);
  const trouble = plan.tasks.some(stuck);
  const paused = plan.state === 'paused';
  return (
    <Button onClick={() => void act(() => planAct(plan.id, 'pause', { on: !paused, stop: trouble && !paused })).then(set)}>
      {paused ? t('Go on') : trouble ? t('Stop all') : t('Pause')}
    </Button>
  );
}
