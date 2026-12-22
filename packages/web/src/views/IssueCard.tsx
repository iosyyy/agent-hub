'use client';

import './stuck.css';

import { Card, useSkin } from '@agent-hub/ui';
import type { Board, Issue, Tag } from '@shared/types';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { CardApprovals } from '@/features/approvals/Approvals';
import { CategoryIcon } from '@/features/hierarchy/bits';
import { useIssuePickers } from '@/features/issues/pickers';
import { t } from '@/i18n';
import {
  agentProgress,
  ciOf,
  handlingWorkspace,
  isLive,
  issueById,
  issuePrs,
  issueTags,
  prLabel,
  projectById,
  projectName,
  subtaskCount,
  taskId,
} from '@/lib/board';
import { CAT_SOURCE_LABEL, categoryOf, catLong } from '@/lib/hierarchy';
import { issuePageHref, useUrlState } from '@/lib/url-state';

import {
  AgentAvatar,
  CtxRing,
  IssueTitle,
  NeedIcon,
  PrioIcon,
  ReqChip,
  Sym,
  TagChip,
  titleText,
  useToneColor,
} from './bits';

/** The card's left icon: the task's category (design H1), titled with where the category came from. */
function CardCategory({ issue }: { issue: Issue }) {
  const { cat, src } = categoryOf(issue);
  return (
    <CategoryIcon
      cat={cat}
      title={t('Type: {v0} ({v1})', { v0: catLong(cat), v1: CAT_SOURCE_LABEL[src] })}
    />
  );
}

/** "Maybe stuck · 42 min" on its own line in the card's footer, above the meta row (a five-column card is too
 *  narrow to fit it next to the task ID): In progress, a session running, and no activity for a while. */
function StuckMark({ issue }: { issue: Issue }) {
  if (!issue.stuck) return null;
  const min = issue.stuck_min ?? 0;
  return (
    <div className="stuck" title={t('Running, but no activity for {min} min', { min })}>
      {t('Maybe stuck · {min} min', { min })}
    </div>
  );
}

export type CardDrag = {
  dragging: boolean;
  onPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
};
type CardProps = {
  board: Board | undefined;
  issue: Issue;
  selected: boolean;
  onOpen: (id: string) => void;
  drag?: CardDrag;
  grouped?: boolean;
  /** The lane already names the requirement (lanes per requirement): the card drops its requirement picker. */
  noReq?: boolean;
};

/** Tags a card shows before the rest fold into "+N". */
export const CARD_TAGS = 2;

/** The card's tags: the first two, then "+N" with the rest in its tooltip. */
function CardTags({ tags }: { tags: Tag[] }) {
  if (!tags.length) return null;
  const rest = tags.slice(CARD_TAGS);
  return (
    <div className="tags">
      {tags.slice(0, CARD_TAGS).map((tv) => (
        <TagChip key={tv.id} name={tv.name} color={tv.color} />
      ))}
      {rest.length ? (
        <span className="tag more" title={rest.map((tv) => tv.name).join(', ')}>
          +{rest.length}
        </span>
      ) : null}
    </div>
  );
}

/** One board card: board design B's content (docs/design-b.md § Card) with the Jira-like meta row (2026-12-20) in
 *  either skin — `grouped` (lanes on) drops the context ring. material3 draws it with Material parts (IssueCardM3).
 *  `drag` makes it draggable between columns (pointer drag, useBoardDnd). */
export function IssueCard(props: CardProps) {
  const m3 = useSkin() === 'material3';
  return m3 ? <IssueCardM3 {...props} /> : <IssueCardB {...props} />;
}

/** Design B with Jira's card (2026-12-20): title · needs / approvals / CI failed lines · [child: ↳ parent line] ·
 *  requirement chip (Jira-epic style, a picker button; not in a requirement's own lane) · user tags (two, then +N) · meta row:
 *  category icon (design H1: PM / Design / Frontend / Backend … where Jira puts the type), task ID, [parent: ☰ done/total], open #PR with its
 *  CI dot, spacer, [ungrouped: context ring], priority (always; unset = muted =), the handling agent's logo + live dot.
 *  auto-filed / pinned by hand / status inferred and the last step are in the panel only. */
function IssueCardB({ board, issue: i, selected, onOpen, drag, grouped = false, noReq = false }: CardProps) {
  const tone = useToneColor();
  const pk = useIssuePickers(board);
  const p = projectById(board, i.project_id);
  const ws = handlingWorkspace(i);
  const prs = issuePrs(i).filter((x) => x.state === 'OPEN');
  const pr = prs[0];
  const fail = prs.reduce((n, x) => n + (ciOf(x).fail || 0), 0);
  const showCtx = !grouped && (i.column === 'attention' || i.column === 'running');
  const tags = issueTags(board, i);
  const id = taskId(i);
  const urlKeep = useUrlState(useShallow((x) => ({ skin: x.skin, fixture: x.fixture })));
  const parent = i.parent_id ? issueById(board, i.parent_id) : undefined;
  const sub = subtaskCount(board, i);
  const prog = agentProgress(i);
  return (
    <Card
      label={titleText(i.title)}
      selected={selected}
      archived={i.archived}
      dataIssue={i.id}
      onClick={() => onOpen(i.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(i.id);
        }
      }}
      grab={!!drag}
      dragging={drag?.dragging}
      onPointerDown={drag?.onPointerDown}
    >
      <div className="t">
        <IssueTitle title={i.title} />
      </div>
      {i.needs ? (
        <div className="need">
          <NeedIcon />
          <span>{i.needs}</span>
        </div>
      ) : null}
      <CardApprovals board={board} issue={i} />
      {i.ci_red ? (
        <div className="need ci-red">
          <NeedIcon />
          <span>
            {t('CI failed')}
            {fail ? t(' {fail}', { fail }) : ''}
          </span>
        </div>
      ) : null}
      {parent ? (
        <button
          type="button"
          className="par"
          title={t('Parent task: {v0} {v1}', { v0: taskId(parent), v1: titleText(parent.title) })}
          onClick={(e) => {
            e.stopPropagation();
            onOpen(parent.id);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <span aria-hidden="true">↳</span>
          <span className="pk">{taskId(parent)}</span>
          <span className="pt">
            <IssueTitle title={parent.title} />
          </span>
        </button>
      ) : null}
      {p && !noReq ? (
        <ReqChip
          name={projectName(p)}
          color={p.color || '#738496'}
          onPick={(a) => pk.project(a, i)}
        />
      ) : null}
      <CardTags tags={tags} />
      {prog ? (
        <div
          className="cprog"
          role="progressbar"
          aria-label={prog.title}
          aria-valuenow={prog.pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <i style={{ width: `${prog.pct}%` }} />
        </div>
      ) : null}
      {/* 100% reported while still In progress: said in words at the start of the bar (the bar's label says it too) */}
      {prog?.wrapping ? (
        <span className="cprog-l" aria-hidden="true">
          {t('Wrapping up')}
        </span>
      ) : null}
      <StuckMark issue={i} />
      <div className="meta">
        <CardCategory issue={i} />
        {id ? (
          <a
            className="k"
            href={issuePageHref(i.id, urlKeep)}
            title={t('Open {id} (⌘-click for new tab)', { id })}
            onClick={(e) => {
              e.stopPropagation();
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // new tab / window: let the browser have it
              e.preventDefault();
              onOpen(i.id);
            }}
          >
            {id}
          </a>
        ) : null}
        {sub.total ? (
          <span
            className="subs"
            title={t('Subtasks: {done}/{total} done', { done: sub.done, total: sub.total })}
            aria-label={t('Subtasks: {done}/{total} done', { done: sub.done, total: sub.total })}
          >
            ☰ {sub.done}/{sub.total}
          </span>
        ) : null}
        {prog ? (
          <span className="prog" title={prog.title}>
            {prog.label}
          </span>
        ) : null}
        {pr ? (
          <span className="mt" title={`${prLabel(pr)} · ${ciOf(pr).text}`}>
            #{pr.number}
            <span
              className="dot"
              style={{ background: tone(ciOf(pr).tone) }}
              title={ciOf(pr).text}
            />
          </span>
        ) : null}
        <span className="sp" />
        {showCtx ? <CtxRing c={i.context} /> : null}
        <PrioIcon p={i.priority} always />
        <AgentAvatar ws={ws} live={isLive(i)} />
        {/* touch screens cannot drag: the same column picker as the panel's Status control (CSS shows it on coarse pointers) */}
        <button
          type="button"
          className="cmove"
          aria-haspopup="dialog"
          title={t('Move to another column')}
          onClick={(e) => {
            e.stopPropagation();
            pk.column(e.currentTarget, i);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {t('Move to…')}
        </button>
      </div>
    </Card>
  );
}

/** material3 (the default skin since 2026-12-20): IssueCardB's content in the same order, drawn with Material 3 parts
 *  and the board-v2 colours (docs/design-b.md § Material 3) — a filled card surface with a ripple, Material Symbols for
 *  the needs / CI / parent / sub-task marks, an md-assist-chip for the requirement (▾ opens the picker), and the same
 *  meta row: category icon, task ID, sub-tasks, open #PR + CI dot, [ungrouped: context ring], priority, agent logo. */
function IssueCardM3({ board, issue: i, selected, onOpen, drag, grouped = false, noReq = false }: CardProps) {
  const tone = useToneColor();
  const pk = useIssuePickers(board);
  const p = projectById(board, i.project_id);
  const ws = handlingWorkspace(i);
  const prs = issuePrs(i).filter((x) => x.state === 'OPEN');
  const pr = prs[0];
  const fail = prs.reduce((n, x) => n + (ciOf(x).fail || 0), 0);
  const showCtx = !grouped && (i.column === 'attention' || i.column === 'running');
  const tags = issueTags(board, i);
  const id = taskId(i);
  const urlKeep = useUrlState(useShallow((x) => ({ skin: x.skin, fixture: x.fixture })));
  const parent = i.parent_id ? issueById(board, i.parent_id) : undefined;
  const sub = subtaskCount(board, i);
  const prog = agentProgress(i);
  const reqName = p ? projectName(p) : '';
  return (
    <Card
      label={titleText(i.title)}
      selected={selected}
      archived={i.archived}
      dataIssue={i.id}
      onClick={() => onOpen(i.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(i.id);
        }
      }}
      grab={!!drag}
      dragging={drag?.dragging}
      onPointerDown={drag?.onPointerDown}
    >
      <div className="t">
        <IssueTitle title={i.title} />
      </div>
      {i.needs ? (
        <div className="need">
          <Sym name="back_hand" />
          <span>{i.needs}</span>
        </div>
      ) : null}
      <CardApprovals board={board} issue={i} />
      {i.ci_red ? (
        <div className="need ci-red">
          <Sym name="error" />
          <span>
            {t('CI failed')}
            {fail ? t(' {fail}', { fail }) : ''}
          </span>
        </div>
      ) : null}
      {parent ? (
        <button
          type="button"
          className="par"
          title={t('Parent task: {v0} {v1}', { v0: taskId(parent), v1: titleText(parent.title) })}
          onClick={(e) => {
            e.stopPropagation();
            onOpen(parent.id);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Sym name="subdirectory_arrow_right" />
          <span className="pk">{taskId(parent)}</span>
          <span className="pt">
            <IssueTitle title={parent.title} />
          </span>
        </button>
      ) : null}
      {p && !noReq ? (
        <md-assist-chip
          class="reqchip"
          has-icon
          title={t('Requirement: {reqName}', { reqName })}
          aria-label={t('Requirement: {reqName}', { reqName })}
          aria-haspopup="dialog"
          onClick={(e: MouseEvent<HTMLElement>) => {
            e.stopPropagation();
            pk.project(e.currentTarget, i);
          }}
          onKeyDown={(e: KeyboardEvent<HTMLElement>) => e.stopPropagation()}
        >
          <i slot="icon" className="rsq" style={{ background: p.color || '#738496' }} />
          <span className="rq">
            <span className="rn">{reqName}</span>
            <span className="sym car" aria-hidden="true">
              arrow_drop_down
            </span>
          </span>
        </md-assist-chip>
      ) : null}
      <CardTags tags={tags} />
      {prog ? (
        <div
          className="cprog"
          role="progressbar"
          aria-label={prog.title}
          aria-valuenow={prog.pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <i style={{ width: `${prog.pct}%` }} />
        </div>
      ) : null}
      {/* 100% reported while still In progress: said in words at the start of the bar (the bar's label says it too) */}
      {prog?.wrapping ? (
        <span className="cprog-l" aria-hidden="true">
          {t('Wrapping up')}
        </span>
      ) : null}
      <StuckMark issue={i} />
      <div className="meta">
        <CardCategory issue={i} />
        {id ? (
          <a
            className="k"
            href={issuePageHref(i.id, urlKeep)}
            title={t('Open {id} (⌘-click for new tab)', { id })}
            onClick={(e) => {
              e.stopPropagation();
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // new tab / window: let the browser have it
              e.preventDefault();
              onOpen(i.id);
            }}
          >
            {id}
          </a>
        ) : null}
        {sub.total ? (
          <span
            className="subs"
            title={t('Subtasks: {done}/{total} done', { done: sub.done, total: sub.total })}
            aria-label={t('Subtasks: {done}/{total} done', { done: sub.done, total: sub.total })}
          >
            <Sym name="checklist" />
            {sub.done}/{sub.total}
          </span>
        ) : null}
        {prog ? (
          <span className="prog" title={prog.title}>
            {prog.label}
          </span>
        ) : null}
        {pr ? (
          <span className="mt" title={`${prLabel(pr)} · ${ciOf(pr).text}`}>
            #{pr.number}
            <span
              className="dot"
              style={{ background: tone(ciOf(pr).tone) }}
              title={ciOf(pr).text}
            />
          </span>
        ) : null}
        <span className="sp" />
        {showCtx ? <CtxRing c={i.context} /> : null}
        <PrioIcon p={i.priority} always />
        <AgentAvatar ws={ws} live={isLive(i)} />
        {/* touch screens cannot drag: the same column picker as the panel's Status control (CSS shows it on coarse pointers) */}
        <button
          type="button"
          className="cmove"
          aria-haspopup="dialog"
          title={t('Move to another column')}
          onClick={(e) => {
            e.stopPropagation();
            pk.column(e.currentTarget, i);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {t('Move to…')}
        </button>
      </div>
    </Card>
  );
}
