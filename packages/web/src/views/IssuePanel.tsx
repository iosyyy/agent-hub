'use client';

import '@/features/workspace-tabs/styles';

import { Button, IconButton, useSkin } from '@agent-hub/ui';
import type { Board, Issue, Workspace } from '@shared/types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useShell } from '@/components/shell-context';
import { ApprovalBox, RunRequestBox } from '@/features/approvals/Approvals';
import { useDiffFiles } from '@/features/changes/queries';
import { ActivityList } from '@/features/hierarchy/Activity';
import { Composer } from '@/features/panel/Composer';
import { LinkAction, PanelRows, WorkspaceExtras } from '@/features/panel/PanelParts';
import { type WorkspaceTab, workspaceTabs } from '@/features/workspace-tabs/registry';
import { WorkspaceTabBody } from '@/features/workspace-tabs/WorkspaceTabsHost';
import { t } from '@/i18n';
import { patchIssue, stopRun } from '@/lib/api';
import {
  ago,
  handlingWorkspace,
  issueById,
  projectById,
  projectName,
  stepTone,
  taskId,
  withIssue,
  WS_KIND,
} from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { issuePageHref, useUrlState } from '@/lib/url-state';
import { safeUrl } from '@/lib/urls';

import {
  Avatar,
  CtxBar,
  ctxSuffix,
  IssueTitle,
  StateSource,
  titleText,
  TypeIcon,
  useToneColor,
} from './bits';

export { safeUrl } from '@/lib/urls';

const isLiveRun = (w: Workspace) =>
  !!w.run && (w.run.state === 'running' || w.run.state === 'queued');

function WorkspaceBlock({
  board,
  w,
  issue,
  first,
  onMessage,
  onChat,
  current,
}: {
  board: Board | undefined;
  w: Workspace;
  issue: Issue;
  first: boolean;
  onMessage: (w: Workspace) => void;
  onChat?: () => void;
  current: boolean;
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
    <div className={current && onChat ? 'ws on' : 'ws'} aria-current={current && onChat ? 'true' : undefined}>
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
        <StateSource source={w.state_source} guessed={issue.state_guessed && !w.run} />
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
        onChat={onChat}
        current={current}
      />
    </div>
  );
}

const tabsOf = (w: Workspace | undefined): WorkspaceTab[] =>
  w
    ? workspaceTabs.filter((tv) => {
        try {
          return tv.when(w as unknown as Record<string, unknown>);
        } catch {
          return false;
        }
      })
    : [];

/** The workspace tabs the panel shows after Conversation and Activity, in this order (the others as before). */
const WS_TABS = ['changes', 'git', 'processes', 'preview'];

/** The task panel (design/r3r4-dialogs.html, R4): crumb, title, one status row, the latest progress, a compact details grid, "More",
 *  then the tabs: Conversation first (the task's conversations, the one the tabs follow, and its chat), Activity,
 *  and the workspace's Changes / Git / Processes / Preview. */
export function IssuePanel(props: {
  board: Board | undefined;
  issue: Issue;
  onClose: () => void;
}) {
  // a fresh panel per task: the picked workspace and the open tab belong to one task
  return <Panel key={props.issue.id} {...props} />;
}

function Panel({
  board,
  issue: i,
  onClose,
}: {
  board: Board | undefined;
  issue: Issue;
  onClose: () => void;
}) {
  const m3 = useSkin() === 'material3';
  const { openDispatch, fixture } = useShell();
  const act = useAction(fixture);
  const router = useRouter();
  const urlKeep = useUrlState(useShallow((s) => ({ skin: s.skin, fixture: s.fixture })));
  const [composeFor, setComposeFor] = useState<string | null>(null);
  // The workspace the tabs follow: the one handling the task, until another is picked in Conversation.
  const [wid, setWid] = useState<string | null>(null);
  const [tab, setTab] = useState('chat');
  const ws = i.workspaces.find((w) => w.id === wid) ?? handlingWorkspace(i);
  const avail = tabsOf(ws);
  const hasChanges = avail.some((tv) => tv.id === 'changes');
  // The count on Changes: asked for up front only where a worktree is on record (a bare working directory may not be
  // a checkout, and that request would fail); elsewhere it shows once the tab has loaded the changes.
  const diff = useDiffFiles(ws?.id ?? '', hasChanges && !!(ws?.worktree || ws?.run?.worktree));
  const nChanged = hasChanges ? diff.data?.files.length : undefined;
  const tabs: { id: string; label: string }[] = [
    { id: 'chat', label: t('Conversation') },
    { id: 'activity', label: t('Activity') },
    ...WS_TABS.flatMap((id) => {
      const tv = avail.find((x) => x.id === id);
      if (!tv) return [];
      return [
        {
          id,
          label: id === 'changes' && nChanged !== undefined ? `${tv.label} ${nChanged}` : tv.label,
        },
      ];
    }),
  ];
  const cur = tabs.find((x) => x.id === tab) ?? tabs[0]!;
  const wsTab = avail.find((tv) => tv.id === cur.id);
  const openUrl = safeUrl(i.workspaces.find((w) => safeUrl(w.open_url))?.open_url);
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
  const compose = (id: string | null) => {
    setComposeFor(id);
    if (id !== null) setTab('chat'); // the message box is part of Conversation
  };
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
  const chatTab = avail.find((tv) => tv.id === 'chat');
  const several = i.workspaces.length > 1;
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
      <div className="ptabs" role="tablist" aria-label={t('Task')}>
        {tabs.map((tv) => (
          <button
            key={tv.id}
            type="button"
            role="tab"
            id={`ptab-${tv.id}`}
            aria-selected={tv.id === cur.id}
            onClick={() => setTab(tv.id)}
          >
            {tv.label}
          </button>
        ))}
      </div>
      <div className="pbody" role="tabpanel" aria-labelledby={`ptab-${cur.id}`}>
        {cur.id === 'chat' ? (
          <>
            <div className="box">
              <h3>
                {t('Runs')}
                <LinkAction
                  onClick={() => openDispatch(i.id)}
                  disabled={!board?.capabilities?.dispatch}
                  title={
                    board?.capabilities?.dispatch
                      ? undefined
                      : t("No repo or agent found; can't dispatch")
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
                    onMessage={(x) => compose(x.id)}
                    onChat={several ? () => setWid(w.id) : undefined}
                    current={w.id === ws?.id}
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
            {ws && chatTab ? (
              <WorkspaceTabBody
                key={`${ws.id}-chat`}
                tab={chatTab}
                issueId={i.id}
                workspaceId={ws.id}
              />
            ) : null}
          </>
        ) : cur.id === 'activity' ? (
          <div className="rlist plainlist">
            <ActivityList board={board} list={[i]} limit={30} />
          </div>
        ) : ws && wsTab ? (
          <WorkspaceTabBody
            key={`${ws.id}-${wsTab.id}`}
            tab={wsTab}
            issueId={i.id}
            workspaceId={ws.id}
          />
        ) : null}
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
          onClick={() => compose(composeFor === null ? (msgDefault?.id ?? '') : null)}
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
        {t('Only Agent Hub runs take messages; others are copied')}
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
