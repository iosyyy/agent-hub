'use client';

import type { Board, Category, Issue, Project } from '@shared/types';
import Link from 'next/link';
import { type MouseEvent, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { ActivityList } from '@/features/hierarchy/Activity';
import { CategoryChip, StatusChip } from '@/features/hierarchy/bits';
import { renameFlagged, ReqMenuButton, useRenameAi } from '@/features/hierarchy/RenameAi';
import { useIssuePickers } from '@/features/issues/pickers';
import { t } from '@/i18n';
import { patchProject } from '@/lib/api';
import {
  DOC_KIND,
  handlingWorkspace,
  issueById,
  issuePrs,
  PRIORITIES,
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
  themeColor,
  themeTree,
} from '@/lib/hierarchy';
import { useAction } from '@/lib/mutations';
import { useBoard } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';

import { AgentAvatar, FixtureTag, IssueTitle, PrioChip } from './bits';
import { IssuePanel } from './IssuePanel';

const CAT_ORDER = new Map(CATEGORIES.map(([c], n) => [c, n]));
const STATUS_LABEL: Record<string, string> = {
  get todo() {
    return t('To do');
  },
  get running() {
    return t('In progress');
  },
  get done() {
    return t('Complete');
  },
};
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

/** /project?id=<id> — the requirement page of design H1 (artboard design/hierarchy-h1.dc.html): the space's themes and
 *  requirements on the left, the requirement with its child tasks by category in the middle, its details on the right.
 *  The task panel opens next to it (?issue=). */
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
  const sel = issueById(board, s.issue);
  return (
    <div className="reqwrap">
      <div className="reqpage" data-testid="reqpage">
        <div className="rq3">
          <ReqTree board={board} p={p} />
          <ReqMain board={board} p={p} fixture={!!data?.fixture} />
          <ReqSide board={board} p={p} />
        </div>
      </div>
      {sel ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
    </div>
  );
}

/** Left 260 px: "<SPACE> — themes and requirements" — theme rows (caret, colour square, name, Theme) with their requirements under
 *  them, the selected one blue, No theme last. */
function ReqTree({ board, p }: { board: Board; p: Project }) {
  const space = (board.spaces ?? []).find((x) => x.key === p.space);
  const groups = themeTree(board, p.space);
  const [shut, setShut] = useState<Record<string, boolean>>({});
  return (
    <nav className="rtree" aria-label={t('Themes and requirements')}>
      <div className="h1cap">
        {space?.name ?? p.space ?? t('Other')} {t('— themes and requirements')}
      </div>
      {groups.map((g) => {
        const open = !shut[g.theme];
        return (
          <div
            key={g.theme || '_'}
            id={`theme-${g.theme || '_'}`}
            role="group"
            aria-label={g.theme || t('No theme')}
          >
            <button
              type="button"
              className="h1th"
              aria-expanded={open}
              onClick={() => setShut((x) => ({ ...x, [g.theme]: open }))}
            >
              <span className="h1car">{open ? '▾' : '▸'}</span>
              <span className="h1sq" style={{ background: g.color }} />
              {g.theme || t('No theme')}
              {g.theme ? <span className="h1k">{t('Theme')}</span> : null}
            </button>
            {open
              ? g.items.map((r) => (
                  <Link
                    key={r.id}
                    className={r.id === p.id ? 'h1rq h1on' : 'h1rq'}
                    href={`/project?id=${encodeURIComponent(r.id)}`}
                    aria-current={r.id === p.id ? 'page' : undefined}
                    title={`${reqId(r)} ${projectName(r)}`}
                  >
                    {projectName(r)}
                  </Link>
                ))
              : null}
          </div>
        );
      })}
    </nav>
  );
}

/** Centre: crumb (project / theme / requirement ID), title, description, Subtasks (by role) with the segmented bar and the table,
 *  then Linked tasks and Activity (Jira's Linked work items and Activity → History). */
function ReqMain({ board, p, fixture }: { board: Board; p: Project; fixture: boolean }) {
  const s = useUrlState();
  const { openNew, pick } = useShell();
  const act = useAction(fixture);
  const pk = useIssuePickers(board);
  const [rename, setRename] = useState<string | null>(null);
  const [desc, setDesc] = useState<string | null>(null);
  const ai = useRenameAi(p, fixture);
  const rows = childRows(board, p, s.archived);
  const prog = progressOf(rows);
  const est = estimateSum(rows);
  const space = (board.spaces ?? []).find((x) => x.key === p.space);
  const description = reqDescription(p, rows);
  const links = linkedOutside(board, rows);
  const rid = reqId(p);
  const newChild = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('New subtask: pick a type'),
      search: false,
      groups: [{ items: CATEGORIES.map(([id, , long]) => ({ value: id, label: long })) }],
      onPick: (v) => openNew({ project_id: p.id, category: v as Category }),
    });
  return (
    <div className="rmain">
      <div className="rcrumb">
        <Link href={space ? `/?space=${encodeURIComponent(space.key)}` : '/'}>
          {space?.name ?? t('All projects')}
        </Link>
        {' / '}
        <a href={`#theme-${p.theme || '_'}`}>
          {p.theme ? t('{theme} (theme)', { theme: p.theme }) : t('No theme')}
        </a>
        {' / '}
        <Link
          className="h1me"
          href={`/project?id=${encodeURIComponent(p.id)}`}
          title={t('Requirement key')}
        >
          {rid || projectName(p)}
        </Link>
      </div>
      <div className="rtitle">
        <span className="h1ep" aria-hidden="true">
          ⚡
        </span>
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
        {rename === null ? (
          <>
            {renameFlagged(p) ? (
              <button
                type="button"
                className="linkbtn renai-hint"
                title={t('Named after a conversation. Rename with AI')}
                onClick={ai.start}
              >
                {t('Rename with AI')}
              </button>
            ) : null}
            <span className="grow" />
            <ReqMenuButton p={p} onRename={ai.start} />
          </>
        ) : null}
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
            if (tv !== (p.body ?? ''))
              void act(() => patchProject(p.id, { body: tv || null }), {
                ok: t('Description saved'),
              });
          }}
          onKeyDown={(e) => e.key === 'Escape' && setDesc(null)}
        />
      ) : (
        <p
          className={description ? 'rdesc' : 'rdesc h1empty'}
          title={t('Edit description')}
          onClick={() => setDesc(p.body ?? description)}
        >
          {description || t('Add a description…')}
        </p>
      )}
      <section className="rsec" aria-label={t('Subtasks')}>
        <div className="h1hd">
          <span>{t('Subtasks by role')}</span>
          <span className="h1r">
            {prog.pct}
            {t('% done')}
            {est !== null ? t(' · estimate {v0}', { v0: fmtNum(est) }) : ''} ·{' '}
            <button type="button" onClick={(e) => newChild(el(e))} aria-haspopup="dialog">
              {t('+ New subtask')}
            </button>
          </span>
        </div>
        <div
          className="rbar"
          role="img"
          aria-label={t('Done {done} · In progress {doing} · To do {todo}', {
            done: prog.done,
            doing: prog.doing,
            todo: prog.todo,
          })}
        >
          {prog.done ? <span className="h1d" style={{ flex: prog.done }} /> : null}
          {prog.doing ? <span className="h1p" style={{ flex: prog.doing }} /> : null}
          {prog.todo ? <span className="h1t" style={{ flex: prog.todo }} /> : null}
          {!rows.length ? <span className="h1t" style={{ flex: 1 }} /> : null}
        </div>
        <table className="rtab">
          <thead>
            <tr>
              <th>{t('Type')}</th>
              <th>{t('Number')}</th>
              <th>{t('Content')}</th>
              <th>{t('Status')}</th>
              <th>{t('Agent')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map((i) => {
                const id = taskId(i);
                const ws = handlingWorkspace(i);
                const cat = categoryOf(i).cat;
                return (
                  <tr key={i.id} data-issue-row={i.id}>
                    <td>
                      <CategoryChip cat={cat} onClick={(e) => pk.category(el(e), i)} />
                    </td>
                    <td>
                      <a
                        className="h1k"
                        href={`/project?id=${encodeURIComponent(p.id)}&issue=${encodeURIComponent(i.id)}`}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                          e.preventDefault();
                          s.openIssue(i.id);
                        }}
                      >
                        {id || '—'}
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
                    <td>
                      <StatusChip col={i.column} onClick={(e) => pk.column(el(e), i)} />
                    </td>
                    <td>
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
              })
            ) : (
              <tr className="h1empty">
                <td colSpan={5}>
                  {t(
                    'No subtasks yet',
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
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
      <section className="rsec" aria-label={t('Activity')}>
        <div className="h1hd">
          <span>{t('Activity')}</span>
          <span className="h1r">{t('History')}</span>
        </div>
        <div className="rlist">
          <ActivityList board={board} list={rows} onOpen={s.openIssue} limit={20} />
        </div>
      </section>
    </div>
  );
}

/** Right 280 px on the column colour: Status, Theme, Project, Owner, Priority, Planned finish (Jira's ETAs), Docs, PR. */
function ReqSide({ board, p }: { board: Board; p: Project }) {
  const s = useUrlState();
  const { pick, fixture } = useShell();
  const act = useAction(fixture);
  const rows = childRows(board, p, false);
  const space = (board.spaces ?? []).find((x) => x.key === p.space);
  const themes = [
    ...new Set((board.projects ?? []).map((x) => x.theme).filter((tv): tv is string => !!tv)),
  ].sort((a, z) => a.localeCompare(z, 'zh'));
  const docs = new Map<string, string>();
  for (const d of p.docs ?? []) docs.set(d.id, d.kind);
  for (const i of rows) for (const d of i.docs) docs.set(d.id, d.kind);
  const byKind = new Map<string, number>();
  for (const k of docs.values()) byKind.set(k, (byKind.get(k) ?? 0) + 1);
  const prs = new Map<string, string>();
  for (const i of rows) for (const x of issuePrs(i)) prs.set(x.url, x.state);
  const openPrs = [...prs.values()].filter((x) => x === 'OPEN').length;
  const merged = [...prs.values()].filter((x) => x === 'MERGED').length;
  const status = p.status ?? 'todo';
  const eta = p.eta ?? {};
  const [added, setAdded] = useState<string[]>([]);
  const etaCats = CATEGORIES.map(([c]) => c).filter(
    (c) => eta[c] !== undefined || added.includes(c) || rows.some((i) => categoryOf(i).cat === c),
  );
  const setStatus = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Requirement status'),
      search: false,
      groups: [
        {
          items: [
            {
              value: 'auto',
              label: t('Auto (from subtasks)'),
              sub: p.status_manual ? '' : t('current'),
            },
            ...(['todo', 'running', 'done'] as const).map((x) => ({
              value: x,
              label: STATUS_LABEL[x]!,
              sub: p.status_manual === x ? t('current') : '',
            })),
          ],
        },
      ],
      onPick: (v) =>
        void act(
          () =>
            patchProject(p.id, {
              status: v === 'auto' ? null : (v as 'todo' | 'running' | 'done'),
            }),
          { ok: t('Status changed') },
        ),
    });
  const setTheme = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Theme'),
      placeholder: t('Filter or type a new theme'),
      note: t('Locked'),
      groups: [
        {
          items: themes.map((tv) => ({
            value: `t:${tv}`,
            label: tv,
            icon: <i className="swc" style={{ background: themeColor(tv) }} />,
            sub: tv === p.theme ? t('current') : '',
          })),
        },
        { items: p.theme ? [{ value: 'none', label: t('No theme') }] : [] },
      ],
      extra: (q) =>
        q && !themes.some((tv) => tv === q.trim())
          ? [{ value: `t:${q.trim()}`, label: t('+ New theme "{v0}"', { v0: q.trim() }) }]
          : [],
      onPick: (v) =>
        void act(() => patchProject(p.id, { theme: v === 'none' ? null : v.slice(2) }), {
          ok: t('Theme changed'),
        }),
    });
  // A requirement with no priority of its own shows its highest task priority (agents set those), like Jira's
  // roll-up; the user's own choice always shows as is.
  const childPrio =
    PRIORITIES.map(([id]) => id).find((id) => rows.some((i) => i.priority === id)) ?? null;
  const setPrio = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Priority'),
      search: false,
      groups: [
        {
          items: [
            ...PRIORITIES.map(([id]) => ({
              value: id,
              label: '',
              icon: <PrioChip p={id} />,
              sub: p.priority === id ? t('current') : '',
            })),
            { value: 'none', label: t('Not set') },
          ],
        },
      ],
      onPick: (v) =>
        void act(
          () =>
            patchProject(p.id, {
              priority: v === 'none' ? null : (v as 'urgent' | 'high' | 'medium' | 'low'),
            }),
          { ok: t('Priority changed') },
        ),
    });
  const addEta = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Role'),
      search: false,
      groups: [
        {
          items: CATEGORIES.filter(([c]) => !etaCats.includes(c)).map(([id, , long]) => ({
            value: id,
            label: long,
          })),
        },
      ],
      onPick: (v) => setAdded((xs) => [...xs, v]),
    });
  return (
    <aside className="rside" aria-label={t('Requirement details')}>
      <button
        type="button"
        className="h1st"
        data-st={status}
        onClick={(e) => setStatus(el(e))}
        aria-haspopup="dialog"
        title={p.status_manual ? t('Status: locked') : t('From subtasks')}
      >
        {STATUS_LABEL[status]} ▾
      </button>
      <div className="h1fld">
        <span>{t('Theme')}</span>
        <span className="h1v">
          <button
            type="button"
            className={p.theme ? 'h1thchip' : 'h1thchip h1none'}
            onClick={(e) => setTheme(el(e))}
            aria-haspopup="dialog"
          >
            {p.theme || t('Set theme')}
          </button>
        </span>
      </div>
      <div className="h1fld">
        <span>{t('Project')}</span>
        <span className="h1v">
          {space ? (
            <Link href={`/?space=${encodeURIComponent(space.key)}`}>
              {space.name}
              {t(' (')}
              {space.key}
              {t(')')}
            </Link>
          ) : (
            t('Other')
          )}
        </span>
      </div>
      <div className="h1fld">
        <span>{t('Owner')}</span>
        <span className="h1v">{t('You · this machine')}</span>
      </div>
      <div className="h1fld">
        <span>{t('Priority')}</span>
        <span className="h1v">
          <PrioChip p={p.priority ?? childPrio} onClick={(e) => setPrio(el(e))} />
          {!p.priority && childPrio ? (
            <span
              className="h1hint"
              title={t(
                'Highest of its subtasks',
              )}
            >
              {t('from subtasks')}
            </span>
          ) : null}
        </span>
      </div>
      <div className="h1fld">
        <span>{t('Planned finish')}</span>
        {etaCats.map((c) => {
          const d = eta[c] ?? '';
          const mineC = rows.filter((i) => categoryOf(i).cat === c);
          const doneAll = mineC.length > 0 && mineC.every((i) => i.column === 'done'); // no task yet = nothing delivered
          const over = isOverdue(d, board.now * 1000) && !doneAll;
          return (
            <span className={over ? 'h1eta h1over' : 'h1eta'} key={c}>
              <CategoryChip cat={c} title={t('Planned finish date of {v0}', { v0: catLong(c) })} />
              <input
                type="date"
                value={d}
                aria-label={t('{v0} planned finish date', { v0: catLong(c) })}
                onChange={(e) =>
                  void act(
                    () => patchProject(p.id, { eta: { ...eta, [c]: e.target.value || null } }),
                    { ok: e.target.value ? t('Date set') : t('Date cleared') },
                  )
                }
              />
              {over ? <span className="h1ov">{t('Overdue')}</span> : null}
            </span>
          );
        })}
        <span className="h1v">
          <button
            type="button"
            className="h1vbtn"
            style={{ color: 'var(--sec)', fontSize: 12.5 }}
            onClick={(e) => addEta(el(e))}
            aria-haspopup="dialog"
          >
            {t('+ Set date')}
          </button>
        </span>
      </div>
      <div className="h1fld">
        <span>{t('Docs')}</span>
        <span className="h1v">
          <Link href={space ? `/docs?space=${encodeURIComponent(space.key)}` : '/docs'}>
            {byKind.size
              ? [...byKind].map(([k, n]) => t('{v0}: {n}', { v0: DOC_KIND[k] ?? k, n })).join(' · ')
              : t('No docs yet')}
          </Link>
        </span>
      </div>
      <div className="h1fld">
        <span>PR</span>
        <span className="h1v">
          {prs.size
            ? t('{openPrs} open{v1}{v2}', {
                openPrs,
                v1: merged ? t(' · {merged} merged', { merged }) : '',
                v2:
                  prs.size - openPrs - merged
                    ? t(' · {v0} closed', { v0: prs.size - openPrs - merged })
                    : '',
              })
            : t('No PR yet')}
        </span>
      </div>
      <div className="h1more">
        <button
          type="button"
          onClick={() =>
            act(() => patchProject(p.id, { pinned: !p.pinned }), {
              ok: p.pinned ? t('Unpinned') : t('Pinned'),
            })
          }
        >
          {p.pinned ? t('Unpin') : t('Pin')}
        </button>
        <button
          type="button"
          onClick={() =>
            act(() => patchProject(p.id, { archived: !p.archived }), {
              ok: p.archived ? t('Unarchived') : t('Archived'),
            })
          }
        >
          {p.archived ? t('Unarchive') : t('Archive')}
        </button>
        <Link href={`/?space=${encodeURIComponent(p.space ?? '')}`} style={{ color: 'var(--sec)' }}>
          {t('View on board')}
        </Link>
        {s.archived ? null : (
          <span style={{ color: 'var(--ter)' }}>
            {rows.length} {t(' subtasks')}
          </span>
        )}
      </div>
    </aside>
  );
}
