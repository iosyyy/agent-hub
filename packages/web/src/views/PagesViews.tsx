'use client';

import { Button } from '@agent-hub/ui';
import type { Issue } from '@shared/types';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { type MouseEvent, useEffect, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { BoardChat } from '@/features/chat/BoardChat';
import { useIssuePickers } from '@/features/issues/pickers';
import { BoardTimeline } from '@/features/timeline/Timeline';
import { t } from '@/i18n';
import { getDoc, inboxAccept, inboxClassify, linkDoc, patchIssue } from '@/lib/api';
import {
  ago,
  DOC_KIND,
  filterIssues,
  issueById,
  projectById,
  projectName,
  spaceCrumb,
  withIssue,
} from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { useBoard } from '@/lib/queries';
import { selectFilters, useUrlState } from '@/lib/url-state';
import { docFrameUrl, safeUrl } from '@/lib/urls';

import { FixtureTag, IssueTitle, titleText } from './bits';
import { BoardHead } from './BoardParts';
import { IssuePanel } from './IssuePanel';

/** What the doc frame shows instead of the page (Chinese). */
export function docNote(
  url: string,
  frameUrl: string,
  state: 'probing' | 'ok' | 'down',
  contentPort: number | undefined,
): string {
  if (!url) return t('This doc has no URL');
  if (!contentPort)
    return t(
      'Content port unknown; use "Open in a new tab"',
    );
  if (!frameUrl)
    return t(
      'Not served by content port {contentPort}; use "Open in a new tab"',
      { contentPort },
    );
  if (state === 'down')
    return t('Couldn\'t open doc. Content port off, or doc deleted');
  return t('Opening…');
}

/** /doc?id= — the draft's doc page (screen 3): the doc framed from the read-only content port, links, actions. */
export function DocView() {
  const { data } = useBoard();
  const board = data?.board;
  const id = useUrlState((s) => s.id);
  const { pick, fixture } = useShell();
  const act = useAction(fixture);
  const fromBoard =
    board?.issues.flatMap((i) => i.docs).find((d) => d.id === id) ??
    board?.projects.flatMap((p) => p.docs ?? []).find((d) => d.id === id);
  const detail = useQuery({
    queryKey: ['doc', id],
    queryFn: () => getDoc(id),
    enabled: !!id && !fixture,
    retry: false,
  });
  const doc = detail.data?.doc ?? fromBoard;
  const url = safeUrl(doc?.url);
  // Framed only from the read-only content port (never the app's origin); the probe goes to that URL only.
  const frameUrl = docFrameUrl(doc?.url, board?.capabilities?.content_port);
  // Probe the read-only content port first, so a stopped port shows a sentence instead of a broken frame.
  const [probe, setProbe] = useState<{ url: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!frameUrl) return;
    let live = true;
    fetch(frameUrl, { mode: 'no-cors', cache: 'no-store' }).then(
      () => live && setProbe({ url: frameUrl, ok: true }),
      () => live && setProbe({ url: frameUrl, ok: false }),
    );
    return () => {
      live = false;
    };
  }, [frameUrl]);
  const state = probe?.url === frameUrl ? (probe.ok ? 'ok' : 'down') : 'probing';
  const linkedIssues = board?.issues.filter((i) => i.docs.some((d) => d.id === id)) ?? [];
  const linkedProjects =
    board?.projects.filter((p) => (p.docs ?? []).some((d) => d.id === id)) ?? [];
  const crumbProject = linkedProjects[0] ?? projectById(board, linkedIssues[0]?.project_id);
  const link = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Link to'),
      placeholder: t('Search tasks or requirements'),
      groups: [
        {
          label: t('Tasks'),
          items: (board?.issues ?? [])
            .filter((i) => !i.archived && !linkedIssues.includes(i))
            .map((i) => ({ value: `issue:${i.id}`, label: titleText(i.title), sub: i.key })),
        },
        {
          label: t('Requirements'),
          items: (board?.projects ?? [])
            .filter((p) => !p.archived && !linkedProjects.includes(p))
            .map((p) => ({ value: `project:${p.id}`, label: projectName(p) })),
        },
      ],
      onPick: (v) => {
        const [k, x] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
        void act(() => linkDoc(id, k === 'issue' ? { issue_id: x } : { project_id: x }), {
          ok: t('Linked'),
        });
      },
    });
  if (!doc)
    return (
      <>
        <div className="head">
          <div className="crumb">{t('Docs')}</div>
          <div className="title">
            <h1>{detail.isPending && !fixture ? t('Loading…') : t('Doc not found')}</h1>
          </div>
        </div>
        <div className="note">
          {t('It may have been deleted')}
          <Link className="link" href="/">
            {t('Back to the board')}
          </Link>
        </div>
      </>
    );
  return (
    <div className="docview">
      <div className="docbar">
        <span className="crumb">
          {crumbProject
            ? t('{v0} / Docs /', { v0: crumbProject.key || crumbProject.title })
            : t('Docs /')}
        </span>
        <b>
          {doc.title} · {DOC_KIND[doc.kind] ?? doc.kind}
        </b>
        <span className="tag">{doc.kind}</span>
        <FixtureTag on={!!data?.fixture} />
        <span className="grow" />
        <span style={{ fontSize: 13, opacity: 0.8 }}>
          {t('Linked: ')}
          {[
            ...linkedProjects.map((p) => p.key || p.title),
            ...linkedIssues.map((i) => i.key || i.title),
          ].join(' · ') || t('none')}
        </span>
        <Button onClick={(e: MouseEvent<HTMLElement>) => link(e.currentTarget as HTMLElement)}>
          {t('+ Link')}
        </Button>
        <Button href={url || undefined} target="_blank" disabled={!url}>
          {t('Open in a new tab')}
        </Button>
        <Button
          disabled
          title={t(
            'Publishing to claude.ai is off',
          )}
        >
          {t('Publish to claude.ai')}
        </Button>
      </div>
      <div className="frame">
        {frameUrl && state === 'ok' ? (
          <iframe
            title={doc.title}
            src={frameUrl}
            sandbox="allow-scripts allow-popups"
            referrerPolicy="no-referrer"
          />
        ) : (
          <span className="frame-note">
            {docNote(url, frameUrl, state, board?.capabilities?.content_port)}
          </span>
        )}
      </div>
    </div>
  );
}

/** /timeline — every event of the tasks that pass the board's filters, newest first, by day; a row opens its task. */
export function TimelineView() {
  const { data, isPending } = useBoard();
  const s = useUrlState();
  const board = data?.board;
  const list = filterIssues(board, board?.issues ?? [], selectFilters(s));
  const sel = issueById(board, s.issue);
  return (
    <>
      <BoardHead
        active="timeline"
        title={s.mine ? t('Needs me') : t('Timeline')}
        board={board}
        fixture={!!data?.fixture}
      />
      <div className="body">
        <div className="page" data-scroll="timeline">
          <div style={{ height: 12 }} />
          <div className="box">
            {isPending || !board ? (
              <div className="step">{t('Loading…')}</div>
            ) : (
              <BoardTimeline board={board} list={list} />
            )}
          </div>
        </div>
        {sel && board ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
        <BoardChat />
      </div>
    </>
  );
}
