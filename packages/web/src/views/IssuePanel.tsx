'use client';

import { Button, IconButton, useSkin } from '@agent-hub/ui';
import type { Board, Issue, Workspace } from '@shared/types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useShell } from '@/components/shell-context';
import { ApprovalBox, RunRequestBox } from '@/features/approvals/Approvals';
import { ActivityList } from '@/features/hierarchy/Activity';
import { Composer } from '@/features/panel/Composer';
import {
  LinkAction,
  PanelRows,
  TreeAndRelations,
  WorkspaceExtras,
} from '@/features/panel/PanelParts';
import { t } from '@/i18n';
import { patchIssue, stopRun } from '@/lib/api';
import {
  ago,
  ciOf,
  issueById,
  issuePrs,
  prLabel,
  projectById,
  projectName,
  prStatusText,
  STATE_SOURCE_LABEL,
  stepTone,
  taskId,
  withIssue,
  WS_KIND,
} from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { issuePageHref, useUrlState } from '@/lib/url-state';
import { safeUrl } from '@/lib/urls';

import { Avatar, CtxBar, ctxSuffix, IssueTitle, titleText, TypeIcon, useToneColor } from './bits';

export { safeUrl } from '@/lib/urls';

const isLiveRun = (w: Workspace) =>
  !!w.run && (w.run.state === 'running' || w.run.state === 'queued');

function WorkspaceBlock({
  board,
  w,
  issue,
  first,
  onMessage,
}: {
  board: Board | undefined;
  w: Workspace;
  issue: Issue;
  first: boolean;
  onMessage: (w: Workspace) => void;
}) {
  const m3 = useSkin() === 'material3';
  const tone = useToneColor();
  const kind = WS_KIND[w.source] ?? w.source;
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  // worktree · branch; a run with neither (a Codex one-off) shows its folder, so runs of one folded card differ
  const home = /^\/Users\/[^/]+/;
  const folder = !w.worktree && !w.branch && w.cwd ? w.cwd.replace(home, '~') : '';
  const when = board && w.last_at ? ago(w.last_at, board.now) : '';
  const where = [w.worktree || folder, w.branch, when].filter(Boolean).join(' · ');
  const c = first && issue.context?.window ? issue.context : null;
  const recent = (w.progress?.recent ?? []).slice(-3);
  const purl = safeUrl(w.progress?.url);
  const overview = (
    <>
      {c ? <CtxBar c={c} suffix={ctxSuffix(c)} /> : null}
      {recent.map((s, n) => (
        <div className="step" key={n}>
          <span className="dot" style={{ background: tone(stepTone(s.status)) }} />
          {s.text || s.step}
        </div>
      ))}
      {!recent.length && w.report ? (
        <div
          className="step"
          style={{ color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--sec)' }}
        >
          {w.report}
        </div>
      ) : null}
      {purl ? (
        <a className="link" href={purl} target="_blank" rel="noopener noreferrer">
          {t('Open progress page →')}
        </a>
      ) : null}
    </>
  );
  return (
    <div className="ws">
      <div className="h">
        <Avatar model={w.model} vendor={w.vendor} />
        <b>
          {w.agent_name ? `${w.agent_name} · ` : ''}
          {w.model || t('Unknown model')} · {kind}
        </b>
        {w.live ? (
          <span className="live">
            <i />
            {t('running')}
          </span>
        ) : null}
        {w.state_source === 'hook' || w.state_source === 'agent' ? (
          <span className="tag">{STATE_SOURCE_LABEL[w.state_source]}</span>
        ) : issue.state_guessed && !w.run ? (
          <span className="tag guess">{t('status inferred')}</span>
        ) : null}
      </div>
      {w.parent_title ? (
        <div className="sub-of" style={{ fontSize: 12, ...muted }}>
          <span aria-hidden="true">↳ </span>
          {t('Sub-agent of "{title}"', { title: w.parent_title })}
        </div>
      ) : null}
      {where ? (
        <div
          className="mono"
          style={{
            fontSize: 12,
            color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)',
          }}
        >
          {where}
        </div>
      ) : null}
      <WorkspaceExtras
        board={board}
        issue={issue}
        w={w}
        overview={overview}
        onMessage={onMessage}
      />
    </div>
  );
}

/** The issue panel: the draft's `.panel` with every action of design/*-board-actions.html screens 4–6. */
export function IssuePanel({
  board,
  issue: i,
  onClose,
}: {
  board: Board | undefined;
  issue: Issue;
  onClose: () => void;
}) {
  const m3 = useSkin() === 'material3';
  const tone = useToneColor();
  const { openDispatch, openDoc, fixture } = useShell();
  const act = useAction(fixture);
  const router = useRouter();
  const urlKeep = useUrlState(useShallow((s) => ({ skin: s.skin, fixture: s.fixture })));
  const [composeFor, setComposeFor] = useState<string | null>(null);
  const prs = issuePrs(i);
  const openUrl = safeUrl(i.workspaces.find((w) => safeUrl(w.open_url))?.open_url);
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  const runs = i.workspaces.filter((w) => w.run);
  const liveRuns = runs.filter(isLiveRun);
  // "Message the agent" goes to the newest hub run, else (Desktop / CLI / Codex) to the clipboard.
  const target = i.workspaces.find((w) => w.id === composeFor) ?? null;
  const msgDefault =
    runs
      .slice()
      .reverse()
      .find((w) => !isLiveRun(w)) ??
    runs.at(-1) ??
    i.workspaces[0] ??
    null;
  const stopAll = () => {
    if (!liveRuns.length) return;
    void act(() => Promise.all(liveRuns.map((w) => stopRun(w.run!.id))), {
      ok: liveRuns.length > 1 ? t('Stopped {n} runs', { n: liveRuns.length }) : t('Stopped'),
    });
  };
  const archive = () =>
    act(() => patchIssue(i.id, { archived: !i.archived }), {
      ok: i.archived ? t('Unarchived') : t('Archived'),
      optimistic: (b) => withIssue(b, i.id, { archived: !i.archived }),
      then: () => (i.archived ? undefined : onClose()),
    });
  return (
    <aside className="panel" aria-label={t('Task details')}>
      <div className="k">
        <TypeIcon type={i.type} />
        <PanelCrumb board={board} issue={i} />
        <span className="grow" />
        <IconButton
          icon="open_in_full"
          glyph="⤢"
          label={t('Open in a new page')}
          onClick={() => router.push(issuePageHref(i.id, urlKeep))}
        />
        <IconButton icon="close" glyph="✕" label={t('Close (Esc)')} onClick={onClose} />
      </div>
      <h2>
        <IssueTitle title={i.title} />
      </h2>
      <ApprovalBox board={board} issue={i} />
      <RunRequestBox board={board} issue={i} />
      <PanelRows board={board} issue={i} />
      <div className="row">
        <span>{t('Repo')}</span>
        <span>{i.repo || '—'}</span>
      </div>
      {i.derived_from ? (
        <div className="row">
          <span>{t('Spawned from')}</span>
          <span>
            {i.derived_from}
            {t(' (no shared branch, PR or ticket)')}
          </span>
        </div>
      ) : null}
      {i.collapsed ? (
        <div className="row">
          <span>{t('Folded')}</span>
          <span>
            {i.collapsed.count} {t(' one-off Codex runs without a branch; the latest')}{' '}
            {i.workspaces.length} {t('are listed below')}
          </span>
        </div>
      ) : null}
      <TreeAndRelations board={board} issue={i} />
      <div className="box">
        <h3>
          {t('Runs')}
          <LinkAction
            onClick={() => openDispatch(i.id)}
            disabled={!board?.capabilities?.dispatch}
            title={
              board?.capabilities?.dispatch
                ? undefined
                : t('No repo or agent found; can\'t dispatch')
            }
          >
            {t('+ Dispatch another')}
          </LinkAction>
        </h3>
        {i.workspaces.length ? (
          i.workspaces.map((w, n) => (
            <WorkspaceBlock
              key={w.id}
              board={board}
              w={w}
              issue={i}
              first={n === 0}
              onMessage={(x) => setComposeFor(x.id)}
            />
          ))
        ) : (
          <div className="ws">
            <div className="h">
              <Avatar model="" />
              <b>{t('Not dispatched')}</b>
            </div>
          </div>
        )}
      </div>
      {composeFor !== null ? (
        <Composer key={composeFor} target={target} onClose={() => setComposeFor(null)} />
      ) : null}
      <div className="box">
        <h3>PR</h3>
        {prs.length ? (
          prs.map((x) => (
            <div className="step" key={x.url}>
              <span
                className="dot"
                style={{ background: x.state === 'MERGED' ? tone('purple') : tone(ciOf(x).tone) }}
              />
              <a className="plain" href={safeUrl(x.url)} target="_blank" rel="noopener noreferrer">
                {prLabel(x)}
              </a>
              {' · '}
              {prStatusText(x)}
            </div>
          ))
        ) : (
          <div className="step" style={muted}>
            {t('No PR yet')}
          </div>
        )}
      </div>
      <div className="box">
        <h3>
          {t('Docs and designs')}
          <LinkAction onClick={() => openDoc({ issue_id: i.id })}>{t('+ Link')}</LinkAction>
        </h3>
        {i.docs.length ? (
          i.docs.map((d) => (
            <div className="step" key={d.id}>
              <Link className="plain" href={`/doc?id=${encodeURIComponent(d.id)}`}>
                {d.title}
              </Link>
            </div>
          ))
        ) : (
          <div className="step" style={muted}>
            {t('No docs yet')}
          </div>
        )}
      </div>
      <div className="box">
        <h3>{t('Activity')}</h3>
        <div className="rlist plainlist">
          <ActivityList board={board} list={[i]} limit={12} />
        </div>
      </div>
      <div className="btnrow">
        <Button
          variant="primary"
          href={openUrl || undefined}
          disabled={!openUrl}
          title={openUrl ? undefined : t('No Claude link')}
        >
          {t('Open in Claude')}
        </Button>
        <Button
          onClick={() => setComposeFor(composeFor === null ? (msgDefault?.id ?? '') : null)}
          disabled={!i.workspaces.length}
          title={i.workspaces.length ? undefined : t('Not dispatched')}
        >
          {t('Message the agent')}
        </Button>
        <Button
          onClick={stopAll}
          disabled={!liveRuns.length}
          title={liveRuns.length ? undefined : t('No active run')}
        >
          {t('Stop')}
        </Button>
        <Button onClick={() => void archive()}>{i.archived ? t('Unarchive') : t('Archive')}</Button>
      </div>
      <div className="hint" style={{ marginTop: m3 ? 12 : 10 }}>
        {t(
          'Only Agent Hub runs take messages; others are copied',
        )}
      </div>
    </aside>
  );
}

/** Like Jira's issue breadcrumb (Acme Agent / ACME-1850 / ACME-1924): project › requirement › parent › this task, each a
 *  link; the task's own ID links to itself so it can be copied or opened in a new tab. */
function PanelCrumb({ board, issue: i }: { board: Board | undefined; issue: Issue }) {
  const p = projectById(board, i.project_id);
  const space = (board?.spaces ?? []).find((s) => s.key === i.space);
  const parent = i.parent_id ? issueById(board, i.parent_id) : undefined;
  const id = taskId(i) || i.key || '';
  const urlKeep = useUrlState(useShallow((s) => ({ skin: s.skin, fixture: s.fixture })));
  const parts: { href: string; text: string; title: string; self?: boolean }[] = [];
  if (space)
    parts.push({
      href: `/?space=${encodeURIComponent(space.key)}`,
      text: space.name,
      title: t('Project {name}', { name: space.name }),
    });
  if (p)
    parts.push({
      href: `/project?id=${encodeURIComponent(p.id)}`,
      text: projectName(p),
      title: t('Requirement'),
    });
  else parts.push({ href: '/inbox', text: t('Unsorted'), title: t('No requirement') });
  if (parent)
    parts.push({
      href: `/?issue=${encodeURIComponent(parent.id)}`,
      text: taskId(parent) || titleText(parent.title),
      title: t('Parent task: {v0}', { v0: titleText(parent.title) }),
    });
  if (id)
    parts.push({
      href: issuePageHref(i.id, urlKeep),
      text: id,
      title: t('{id} (⌘-click for new tab)', { id }),
      self: true,
    });
  return (
    <nav className="pcrumb" aria-label={t('Location')}>
      {parts.map((x, n) => (
        <span key={x.href + n}>
          {n ? <span className="sep"> / </span> : null}
          <Link
            href={x.href}
            title={x.title}
            className={x.self ? 'pcur' : undefined}
            onClick={
              x.self
                ? (e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // new tab / window: the page
                    e.preventDefault(); // the panel is this task already
                  }
                : undefined
            }
          >
            {x.text}
          </Link>
        </span>
      ))}
    </nav>
  );
}
