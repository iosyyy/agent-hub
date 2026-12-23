'use client';

import '@/features/hierarchy/requirement.css';

import { Button } from '@agent-hub/ui';
import type { Board, Category, Issue, Plan, Project } from '@shared/types';
import Link from 'next/link';
import { type MouseEvent, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { CategoryChip, StatusChip } from '@/features/hierarchy/bits';
import { PlannedDate } from '@/features/hierarchy/PlannedDate';
import { renameFlagged, ReqMenuButton, useRenameAi } from '@/features/hierarchy/RenameAi';
import { archiveWrite, dateWrite, pinWrite } from '@/features/hierarchy/req-writes';
import { ReqDetails } from '@/features/hierarchy/ReqDetails';
import { ReqTabs } from '@/features/hierarchy/ReqTabs';
import { useIssuePickers } from '@/features/issues/pickers';
import { onPage, underWay } from '@/features/plan/plan';
import { PlanHeadActions, PlanView } from '@/features/plan/PlanView';
import { SplitDialog } from '@/features/plan/SplitDialog';
import { usePlan } from '@/features/plan/use-plan';
import type { Measure } from '@/features/spend/chart';
import { Est } from '@/features/spend/Est';
import { MEASURE_KEY, MEASURES, money } from '@/features/spend/spend';
import { useSpend } from '@/features/spend/use-spend';
import { t } from '@/i18n';
import { patchProject } from '@/lib/api';
import {
  handlingWorkspace,
  issueById,
  projectById,
  projectName,
  projectUnnamed,
  RELATION_LABEL,
  taskId,
} from '@/lib/board';
import {
  CATEGORIES,
  categoryOf,
  catLong,
  estimateSum,
  fmtNum,
  isOverdue,
  linkedOutside,
  progressOf,
  reqDescription,
  reqId,
  requirementPrs,
} from '@/lib/hierarchy';
import { useKept } from '@/lib/kept';
import { useAction } from '@/lib/mutations';
import { useBoard } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';

import { AgentAvatar, FixtureTag, IssueTitle } from './bits';
import { IssuePanel } from './IssuePanel';

const CAT_ORDER = new Map(CATEGORIES.map(([c], n) => [c, n]));
const el = (e: MouseEvent<HTMLElement>) => e.currentTarget as HTMLElement;

/** The requirement's tasks in Jira's child-item order: by category (PM, Design, Data, Backend, Frontend, QA …), then by ID. */
function childRows(b: Board, p: Project, archived: boolean): Issue[] {
  return b.issues
    .filter((i) => i.project_id === p.id && (archived || !i.archived))
    .sort(
      (a, z) =>
        (CAT_ORDER.get(categoryOf(a).cat) ?? 99) - (CAT_ORDER.get(categoryOf(z).cat) ?? 99) ||
        (a.seq ?? a.num ?? 0) - (z.seq ?? z.num ?? 0),
    );
}

/** /project?id=<id> — the requirement page (design U4): title and actions, four numbers, the subtasks with their planned
 *  finish, Activity / Docs / PRs, its details on the right. The task panel opens next to it (?issue=). */
export function ProjectView() {
  const { data, isPending } = useBoard();
  const s = useUrlState();
  const board = data?.board;
  const p = projectById(board, s.id);
  if (isPending || !board)
    return (
      <div className="head">
        <div className="crumb">{t('Requirement')}</div>
        <div className="title">
          <h1>{t('Loading…')}</h1>
        </div>
      </div>
    );
  if (!p)
    return (
      <>
        <div className="head">
          <div className="crumb">{t('Requirement')}</div>
          <div className="title">
            <h1>{t('Requirement not found')}</h1>
          </div>
        </div>
        <div className="note">
          {t('It may have been merged or archived')}
          <Link className="link" href="/">
            {t('Back to the board')}
          </Link>
        </div>
      </>
    );
  return <Requirement key={p.id} board={board} p={p} fixture={!!data?.fixture} />;
}

function Requirement({ board, p, fixture }: { board: Board; p: Project; fixture: boolean }) {
  const s = useUrlState();
  const sel = issueById(board, s.issue);
  const tasks = childRows(board, p, false);
  const plan = usePlan(p.id, fixture);
  const [splitting, setSplitting] = useState(false);
  const split = () => setSplitting(true);
  const shown = onPage(plan) ? plan : null;
  const part = { board, p, tasks, fixture, plan: shown, onSplit: split };
  return (
    <div className="reqwrap">
      <div className="reqpage" data-testid="reqpage">
        <div className={shown ? 'rqp wide' : 'rqp'}>
          <ReqHead {...part} />
          {shown ? null : <ReqDetails board={board} p={p} tasks={tasks} />}
          {shown ? <PlanBody {...part} plan={shown} /> : <ReqBody {...part} />}
        </div>
      </div>
      {sel ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
      {splitting ? (
        <SplitDialog
          p={p}
          goal={p.body || reqDescription(p, tasks) || projectName(p)}
          caps={board.capabilities}
          last={plan && (plan.state === 'ready' || plan.state === 'failed') ? plan : null}
          fixture={fixture}
          onClose={() => setSplitting(false)}
        />
      ) : null}
    </div>
  );
}

type PartProps = {
  board: Board;
  p: Project;
  tasks: Issue[];
  fixture: boolean;
  /** The plan when it has the page (being made, waiting for a yes, under way). */
  plan: Plan | null;
  onSplit: () => void;
};
type Progress = ReturnType<typeof progressOf>;

/** Crumb (project / theme / requirement ID), title with its actions, one line of description. */
function ReqHead({ board, p, tasks, fixture, plan, onSplit }: PartProps) {
  const { openNew, pick } = useShell();
  const act = useAction(fixture);
  const [rename, setRename] = useState<string | null>(null);
  const [desc, setDesc] = useState<string | null>(null);
  const ai = useRenameAi(p, fixture);
  const space = (board.spaces ?? []).find((x) => x.key === p.space);
  const description = (!p.body && plan?.goal) || reqDescription(p, tasks);
  const newChild = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('New subtask: pick a type'),
      search: false,
      groups: [{ items: CATEGORIES.map(([id, , long]) => ({ value: id, label: long })) }],
      onPick: (v) => openNew({ project_id: p.id, category: v as Category }),
    });
  return (
    <header className="rhead">
      <div className="rcrumb">
        <Link href={space ? `/?space=${encodeURIComponent(space.key)}` : '/'}>
          {space?.name ?? t('All projects')}
        </Link>
        {p.theme ? ` / ${p.theme}` : ''}
        {' / '}
        <Link
          className="h1me"
          href={`/project?id=${encodeURIComponent(p.id)}`}
          title={t('Requirement key')}
        >
          {reqId(p) || projectName(p)}
        </Link>
      </div>
      <div className="rtitle">
        {rename !== null ? (
          <input
            value={rename}
            aria-label={t('Requirement name')}
            autoFocus
            onChange={(e) => setRename(e.target.value)}
            onBlur={() => {
              const tv = rename.trim();
              setRename(null);
              if (tv && tv !== projectName(p))
                void act(() => patchProject(p.id, { title: tv }), { ok: t('Renamed') });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setRename(null);
            }}
          />
        ) : (
          <h1 title={t('Rename')} onClick={() => setRename(p.title)}>
            {projectUnnamed(p) ? (
              <span className="untitled">{projectName(p)}</span>
            ) : (
              projectName(p)
            )}
          </h1>
        )}
        <FixtureTag on={fixture} />
        {rename === null && renameFlagged(p) ? (
          <button
            type="button"
            className="linkbtn renai-hint"
            title={t('Named after a conversation. Rename with AI')}
            onClick={ai.start}
          >
            {t('Rename with AI')}
          </button>
        ) : null}
        <span className="rqp-acts">
          {plan?.state === 'ready' ? (
            <Button onClick={onSplit}>{t('Split again')}</Button>
          ) : underWay(plan) ? (
            <PlanHeadActions plan={plan!} fixture={fixture} />
          ) : plan ? null : (
            <>
              <Button variant="tonal" onClick={onSplit}>
                {t('Split into tasks')}
              </Button>
              <Button onClick={(e) => newChild(el(e))}>{t('+ Subtask')}</Button>
            </>
          )}
          {!plan || underWay(plan) ? (
            <Button href={`/?space=${encodeURIComponent(p.space ?? '')}`}>
              {t('View on board')}
            </Button>
          ) : null}
          <ReqMenuButton
            p={p}
            className="rqp-more"
            onRename={ai.start}
            onRenameByHand={() => setRename(p.title)}
            more={[
              {
                value: 'pin',
                label: p.pinned ? t('Unpin') : t('Pin'),
                run: () => void act(...pinWrite(p)),
              },
              {
                value: 'archive',
                label: p.archived ? t('Unarchive') : t('Archive'),
                run: () => void act(...archiveWrite(p)),
              },
            ]}
          />
        </span>
        {ai.dialog}
      </div>
      {desc !== null ? (
        <textarea
          className="rdesc-edit"
          value={desc}
          aria-label={t('Requirement description')}
          autoFocus
          onChange={(e) => setDesc(e.target.value)}
          onBlur={() => {
            const tv = desc.trim();
            setDesc(null);
            // the text may be a task's, shown because the requirement has none: reading it here is not writing it
            if (tv !== (p.body || description).trim())
              void act(() => patchProject(p.id, { body: tv || null }), {
                ok: t('Description saved'),
              });
          }}
          onKeyDown={(e) => e.key === 'Escape' && setDesc(null)}
        />
      ) : (
        <button
          type="button"
          className={description ? 'rdesc' : 'rdesc h1empty'}
          title={description || t('Edit description')}
          onClick={() => setDesc(p.body || description)}
        >
          {description || t('Add a description…')}
        </button>
      )}
      {p.archived_auto ? (
        <p className="rqp-arch">{t('Archived automatically: done, nothing new for 7 days')}</p>
      ) : null}
    </header>
  );
}

/** The four numbers: done / total, in progress, merged PRs, what its conversations cost in the last 7 days. */
function ReqStats({ p, prog, merged }: { p: Project; prog: Progress; merged: number }) {
  const { data } = useSpend('7d');
  // no figure before the hub has read the usage through once: $0 would be wrong, not small
  const ready = data && !data.scanning ? data : null;
  const row = ready?.by_requirement.find((x) => x.id === p.id);
  // the measure picked on the Usage page; tokens have no place among these figures
  const [measure] = useKept<Measure>(MEASURE_KEY, MEASURES, 'plan');
  const plan = measure === 'plan' && !!ready?.quota?.some((v) => v.rated);
  return (
    <div className="rqp-stats">
      <div>
        <b>
          {prog.done}/{prog.done + prog.doing + prog.todo}
        </b>
        <span>{t('Complete')}</span>
      </div>
      <div>
        <b>{prog.doing}</b>
        <span>{t('In progress')}</span>
      </div>
      <div>
        <b className={merged ? 'ok' : undefined}>{merged}</b>
        <span>{t('PRs merged so far')}</span>
      </div>
      <a
        href="/usage"
        title={data?.scanning ? t('Counting usage for the first time…') : t('Open Usage')}
        data-spend={ready ? 'ready' : 'waiting'}
      >
        <b>
          {ready ? money((plan ? row?.plan : row?.cost) ?? 0) : '—'}
          <Est on={!!row?.estimated} />
        </b>
        <span>{plan ? t('Plan quota, last 7 days') : t('API billing, last 7 days')}</span>
      </a>
    </div>
  );
}

/** The numbers, one segmented bar, the subtasks, linked tasks when there are any, then the tabs. */
/** The page while a plan has it: the plan, and under one at work what else the requirement holds. */
function PlanBody({ board, p, tasks, fixture, plan, onSplit }: PartProps & { plan: Plan }) {
  const s = useUrlState();
  const ours = new Set(plan.tasks.map((x) => x.issue_id));
  const others = tasks.filter((i) => !ours.has(i.id));
  return (
    <div className="rbody">
      <PlanView board={board} plan={plan} fixture={fixture} onSplit={onSplit} />
      {underWay(plan) ? (
        <>
          {others.length ? (
            <>
              <h2 className="rqp-others">{t('Not part of this plan')}</h2>
              <Subtasks board={board} p={p} rows={others} fixture={fixture} />
            </>
          ) : null}
          <ReqTabs
            board={board}
            p={p}
            tasks={tasks}
            prs={requirementPrs(board, childRows(board, p, true))}
            onOpen={s.openIssue}
          />
        </>
      ) : null}
    </div>
  );
}

function ReqBody({ board, p, tasks, fixture, onSplit }: PartProps) {
  const s = useUrlState();
  const rows = s.archived ? childRows(board, p, true) : tasks;
  const prog = progressOf(tasks);
  const est = estimateSum(tasks);
  const links = linkedOutside(board, rows);
  // archived tasks too: archiving a finished task does not take its merged PRs back
  const prs = requirementPrs(board, childRows(board, p, true));
  const bar = `${t('Done {done} · In progress {doing} · To do {todo}', {
    done: prog.done,
    doing: prog.doing,
    todo: prog.todo,
  })}${est !== null ? t(' · estimate {v0}', { v0: fmtNum(est) }) : ''}`;
  return (
    <div className="rbody">
      <ReqStats p={p} prog={prog} merged={prs.filter((x) => x.pr.state === 'MERGED').length} />
      <div className="rbar" role="img" aria-label={bar} title={bar}>
        {prog.done ? <span className="h1d" style={{ flex: prog.done }} /> : null}
        {prog.doing ? <span className="h1p" style={{ flex: prog.doing }} /> : null}
        {prog.todo || !tasks.length ? (
          <span className="h1t" style={{ flex: prog.todo || 1 }} />
        ) : null}
      </div>
      {rows.length ? (
        <Subtasks board={board} p={p} rows={rows} fixture={fixture} />
      ) : (
        <NoTasks p={p} onSplit={onSplit} />
      )}
      {links.length ? (
        <section className="rsec" aria-label={t('Linked tasks')}>
          <div className="h1hd">
            <span>{t('Linked tasks')}</span>
            <span className="h1r">{t('{n} links', { n: links.length })}</span>
          </div>
          <div className="rlist">
            {links.map((x) => (
              <div className="h1it" key={`${x.from.id}-${x.type}-${x.to.id}`}>
                <a
                  href={`/?issue=${encodeURIComponent(x.from.id)}`}
                  onClick={(e) => (e.preventDefault(), s.openIssue(x.from.id))}
                >
                  {taskId(x.from)}
                </a>
                <span className="h1rel">
                  {RELATION_LABEL[x.type as keyof typeof RELATION_LABEL] ?? x.type}
                </span>
                <a
                  href={`/?issue=${encodeURIComponent(x.to.id)}`}
                  onClick={(e) => (e.preventDefault(), s.openIssue(x.to.id))}
                >
                  {taskId(x.to)}
                </a>
                <span>{x.to.title}</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      <ReqTabs board={board} p={p} tasks={rows} prs={prs} onOpen={s.openIssue} />
    </div>
  );
}

/** A requirement without tasks: let an agent split it, or add one by hand. */
function NoTasks({ p, onSplit }: { p: Project; onSplit: () => void }) {
  const { openNew } = useShell();
  return (
    <section className="pl-empty">
      <h2>{t('No subtasks yet')}</h2>
      <p>{t('An agent reads the code, splits this into tasks and puts them in order. Nothing starts before you agree.')}</p>
      <div>
        <Button variant="primary" onClick={onSplit}>
          {t('Split into tasks')}
        </Button>
        <Button onClick={() => openNew({ project_id: p.id })}>{t('Add one yourself')}</Button>
      </div>
    </section>
  );
}

function Subtasks({
  board,
  p,
  rows,
  fixture,
}: {
  board: Board;
  p: Project;
  rows: Issue[];
  fixture: boolean;
}) {
  const openIssue = useUrlState((x) => x.openIssue);
  const pk = useIssuePickers(board);
  const act = useAction(fixture);
  const now = board.now * 1000;
  return (
    <table className="rtab" aria-label={t('Subtasks')}>
      <thead>
        <tr>
          <th>{t('Type')}</th>
          <th>{t('Number')}</th>
          <th>{t('Content')}</th>
          <th>{t('Status')}</th>
          <th>{t('Planned finish')}</th>
          <th aria-label={t('Agent')} />
        </tr>
      </thead>
      <tbody>
        {rows.map((i) => {
          const ws = handlingWorkspace(i);
          const cat = categoryOf(i).cat;
          const date = p.eta?.[cat] ?? '';
          return (
            <tr
              key={i.id}
              data-issue-row={i.id}
              onClick={(e) => {
                // the row opens the task; the chips, the date and the ID keep their own click
                if (!(e.target as HTMLElement).closest('a, button, input')) openIssue(i.id);
              }}
            >
              <td className="rqp-ty">
                <CategoryChip cat={cat} onClick={(e) => pk.category(el(e), i)} />
              </td>
              <td className="rqp-id">
                <a
                  className="h1k"
                  href={`/project?id=${encodeURIComponent(p.id)}&issue=${encodeURIComponent(i.id)}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    openIssue(i.id);
                  }}
                >
                  {taskId(i) || '—'}
                </a>
              </td>
              <td className="h1ct">
                <IssueTitle title={i.title} />
                {typeof i.estimate === 'number' ? (
                  <span className="h1est" title={t('Estimate')}>
                    {fmtNum(i.estimate)}
                  </span>
                ) : null}
              </td>
              <td className="rqp-st">
                <StatusChip col={i.column} onClick={(e) => pk.column(el(e), i)} />
              </td>
              <td className="rqp-dt">
                <PlannedDate
                  value={date}
                  label={t('{v0} planned finish date', { v0: catLong(cat) })}
                  title={t('Planned finish, shared by all {v0} subtasks', { v0: catLong(cat) })}
                  over={isOverdue(date, now) && i.column !== 'done'}
                  now={now}
                  onSave={(d) => void act(...dateWrite(p, cat, d))}
                />
              </td>
              <td className="rqp-ag">
                {ws ? (
                  <AgentAvatar ws={ws} />
                ) : (
                  <span
                    className="h1noag"
                    title={t('No agent yet')}
                    aria-label={t('No agent yet')}
                  />
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
