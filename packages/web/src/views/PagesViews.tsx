'use client';

import { Button, useSkin } from '@agent-hub/ui';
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
  ciOf,
  DOC_KIND,
  filterIssues,
  issueById,
  prLabel,
  projectById,
  projectName,
  prStatusText,
  spaceCrumb,
  withIssue,
} from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { useBoard } from '@/lib/queries';
import { selectFilters, useUrlState } from '@/lib/url-state';
import { docFrameUrl, safeUrl } from '@/lib/urls';

import { FixtureTag, IssueTitle, titleText, useToneColor } from './bits';
import { BoardTabs, FilterBar } from './BoardParts';
import { IssuePanel } from './IssuePanel';

const issueHref = (id: string) => `/?issue=${encodeURIComponent(id)}`;

/** /inbox — Unsorted: accept the suggestion, pick another requirement, make a new one, or archive (draft screen 4). */
export function InboxView() {
  const { data } = useBoard();
  const board = data?.board;
  const s = useUrlState();
  const { openProject, fixture } = useShell();
  const act = useAction(fixture);
  const pk = useIssuePickers(board);
  const list = (board?.issues ?? [])
    .filter((i) => !i.project_id && !i.archived && (!s.space || i.space === s.space))
    .sort((a, b) => b.last_at - a.last_at);
  const sel = issueById(board, s.issue);
  const suggestion = (i: Issue) => board?.inbox_suggestions.find((x) => x.issue_id === i.id);
  const ai = board?.inbox_ai;
  const running = ai?.state === 'running';
  const now = board?.now ?? 0;
  const aiLine = !ai
    ? t(
        'The AI reads only titles, sources, repos, branches, directory names and times, never the conversations; it gives suggestions, and each takes effect only after you confirm it.',
      )
    : running
      ? t('The AI is looking at {v0} tasks…', { v0: ai.count ?? '' })
      : ai.state === 'failed'
        ? t('The last AI sorting failed ({v0}): {v1}', {
            v0: ago(ai.finished_at || ai.at, now),
            v1: ai.error || t('no result'),
          })
        : t('Last AI sorting {v0} · looked at {v1} · {v2} suggestions · cost ${v3}', {
            v0: ago(ai.finished_at || ai.at, now),
            v1: ai.count ?? 0,
            v2: ai.suggested ?? 0,
            v3: (ai.cost ?? 0).toFixed(2),
          });
  // one click for the AI answers that need no dialog: put into an existing requirement, or archive
  const bulk = list
    .map((i) => ({ i, sg: suggestion(i) }))
    .filter(
      ({ sg }) =>
        sg?.source === 'ai' &&
        (sg.action === 'archive' || (sg.action === 'project' && projectById(board, sg.project_id))),
    );
  const acceptAll = () =>
    act(
      () =>
        Promise.all(
          bulk.map(({ i, sg }) =>
            sg!.action === 'archive'
              ? patchIssue(i.id, { archived: true })
              : inboxAccept({ issue_id: i.id, project_id: sg!.project_id }),
          ),
        ),
      { ok: t('Accepted {n} AI suggestions', { n: bulk.length }) },
    );
  return (
    <>
      <div className="head">
        <div className="crumb">
          {spaceCrumb(board, s.space)} {t('/ Unsorted')}
        </div>
        <div className="title">
          <h1>{t('Unsorted')}</h1>
          <FixtureTag on={!!data?.fixture} />
          <span className="grow" />
          {bulk.length ? (
            <Button onClick={acceptAll}>
              {t('Accept all AI suggestions (')}
              {bulk.length}
              {t(')')}
            </Button>
          ) : null}
          <Button
            variant="primary"
            disabled={running || !list.length}
            onClick={() => act(() => inboxClassify(), { ok: (r) => r.message })}
          >
            {running ? t('AI sorting…') : t('Let the AI sort')}
          </Button>
        </div>
      </div>
      <div className="note">
        {t(
          'Tasks with no ticket key and outside every spawn tree land here. Confirming records them as "pinned by hand", and the automatic rules no longer change them.',
        )}
      </div>
      <div className="note" data-inbox-ai={ai?.state ?? 'none'}>
        {aiLine}
      </div>
      <div className="body">
        <div className="inbox">
          {list.length ? (
            list.map((i) => {
              const sg = suggestion(i);
              const p =
                sg && (sg.action ?? 'project') === 'project'
                  ? projectById(board, sg.project_id)
                  : undefined;
              const isNew = sg?.action === 'new' && !!sg.new_title;
              const isArchive = sg?.action === 'archive';
              // every inbox task the AI wants in the same new requirement goes in with this one
              const sameNew = isNew
                ? list.filter((x) => {
                    const y = suggestion(x);
                    return y?.action === 'new' && y.new_title === sg!.new_title;
                  })
                : [];
              return (
                <div className="sug" key={i.id}>
                  <div>
                    <Link className="plain" href={`/inbox?issue=${encodeURIComponent(i.id)}`}>
                      <b>
                        <IssueTitle title={i.title} />
                      </b>
                    </Link>
                    <div className="why">
                      {sg && p ? (
                        <>
                          {t('Suggested requirement')} <b>{projectName(p)}</b> {t('· evidence: ')}
                          {sg.evidence}
                        </>
                      ) : isNew ? (
                        <>
                          {t('Suggested new requirement')} <b>{sg!.new_title}</b>
                          {sameNew.length > 1
                            ? t(' ({n} tasks in all, moved together when you confirm)', {
                                n: sameNew.length,
                              })
                            : ''}{' '}
                          {t('· evidence: ')}
                          {sg!.evidence}
                        </>
                      ) : isArchive ? (
                        <>
                          {t('Suggested archive · evidence: ')}
                          {sg!.evidence}
                        </>
                      ) : (
                        t('No suggestion · {v0} · {v1}', {
                          v0: i.repo || t('no repo'),
                          v1: ago(i.last_at, board?.now ?? 0),
                        })
                      )}
                    </div>
                  </div>
                  <div className="btnrow" style={{ margin: 0 }}>
                    {sg && p ? (
                      <Button
                        variant="primary"
                        onClick={() =>
                          act(() => inboxAccept({ issue_id: i.id, project_id: p.id }), {
                            ok: t('Filed under {v0}', { v0: projectName(p) }),
                            optimistic: (b) => withIssue(b, i.id, { project_id: p.id }),
                          })
                        }
                      >
                        {t('Confirm')}
                      </Button>
                    ) : isNew ? (
                      <Button
                        variant="primary"
                        onClick={() =>
                          openProject(
                            (pid) =>
                              void act(
                                () =>
                                  Promise.all(
                                    sameNew.map((x) =>
                                      inboxAccept({ issue_id: x.id, project_id: pid }),
                                    ),
                                  ),
                                {
                                  ok: t('Moved to the new requirement ({n} tasks)', {
                                    n: sameNew.length,
                                  }),
                                },
                              ),
                            sg!.new_title,
                          )
                        }
                      >
                        {t('Confirm')}
                      </Button>
                    ) : isArchive ? (
                      <Button
                        variant="primary"
                        onClick={() =>
                          act(() => patchIssue(i.id, { archived: true }), {
                            ok: t('Archived'),
                            optimistic: (b) => withIssue(b, i.id, { archived: true }),
                          })
                        }
                      >
                        {t('Confirm')}
                      </Button>
                    ) : null}
                    <Button
                      onClick={(e: MouseEvent<HTMLElement>) =>
                        pk.project(e.currentTarget as HTMLElement, i)
                      }
                    >
                      {sg ? t('Pick another requirement') : t('Move to a requirement')}
                    </Button>
                    <Button
                      onClick={() =>
                        openProject(
                          (pid) =>
                            void act(() => patchIssue(i.id, { project_id: pid }), {
                              ok: t('Moved to the new requirement'),
                            }),
                        )
                      }
                    >
                      {t('New requirement')}
                    </Button>
                    <Button
                      onClick={() =>
                        act(() => patchIssue(i.id, { archived: true }), {
                          ok: t('Archived'),
                          optimistic: (b) => withIssue(b, i.id, { archived: true }),
                        })
                      }
                    >
                      {t('Archive')}
                    </Button>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="empty">
              <h3>{t('No unsorted tasks')}</h3>
              {t('Every task is under a requirement')}
            </div>
          )}
        </div>
        {sel ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
      </div>
    </>
  );
}

/** /prs — every open PR of every workspace with CI and review state (the board's "PRs and CI" tab). */
export function PrsView() {
  const { data } = useBoard();
  const m3 = useSkin() === 'material3';
  const tone = useToneColor();
  const board = data?.board;
  const space = useUrlState((x) => x.space);
  const prs = (board?.prs ?? [])
    .filter((p) => !space || issueById(board, p.issue_id)?.space === space)
    .sort(
      (a, b) =>
        ciOf(b).fail - ciOf(a).fail || String(b.updated_at).localeCompare(String(a.updated_at)),
    );
  const red = prs.filter((p) => ciOf(p).fail).length;
  return (
    <>
      <div className="head">
        <div className="crumb">
          {spaceCrumb(board, space)} {t('/ PRs & CI')}
        </div>
        <div className="title">
          <h1>{t('PRs & CI')}</h1>
          <FixtureTag on={!!data?.fixture} />
          <span className="tag">
            {prs.length} {t(' open PRs')}
            {red ? t(' · {red} with CI failing', { red }) : ''}
          </span>
        </div>
        <BoardTabs active="prs" />
      </div>
      <div className="page">
        <div style={{ height: 12 }} />
        <div className="box">
          {prs.length ? (
            prs.map((p) => {
              const i = issueById(board, p.issue_id);
              const ci = ciOf(p);
              return (
                <div className="prrow" key={p.url}>
                  <span className="dot" style={{ background: tone(ci.tone) }} />
                  <div className="prmain">
                    <a href={safeUrl(p.url)} target="_blank" rel="noopener noreferrer">
                      <b>{prLabel(p)}</b> {p.title}
                    </a>
                    <div className="m">
                      {prStatusText(p)}
                      {p.branch ? ` · ${p.branch}` : ''}
                      {p.owner?.model ? ` · ${p.owner.model}` : ''}
                    </div>
                  </div>
                  {i ? (
                    <Link
                      className="link"
                      href={issueHref(i.id)}
                      style={{
                        maxWidth: '40%',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <IssueTitle title={i.title} />
                    </Link>
                  ) : null}
                </div>
              );
            })
          ) : (
            <div
              className="step"
              style={{ color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' }}
            >
              {t('No open PRs')}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** What the doc frame shows instead of the page (Chinese). */
export function docNote(
  url: string,
  frameUrl: string,
  state: 'probing' | 'ok' | 'down',
  contentPort: number | undefined,
): string {
  if (!url) return t('This doc has no address');
  if (!contentPort)
    return t(
      'The read-only content port is unknown (the board data has no content_port), so it is not opened on the board, for safety; use "Open in a new tab"',
    );
  if (!frameUrl)
    return t(
      'This doc is not under /d/ of the read-only content port {contentPort}, so it is not opened on the board, for safety; use "Open in a new tab"',
      { contentPort },
    );
  if (state === 'down')
    return t('Cannot open this doc: the content port is not running, or the doc was deleted.');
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
          {t('It may have been deleted.')}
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
            'The switch for publishing to claude.ai is not on yet (each doc needs your go-ahead)',
          )}
        >
          {t('Publish to claude.ai (each doc needs your go-ahead)')}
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
      <div className="head">
        <div className="crumb">
          {spaceCrumb(board, s.space)} / {s.mine ? t('Needs me') : t('Timeline')}
        </div>
        <div className="title">
          <h1>{t('Timeline')}</h1>
          <FixtureTag on={!!data?.fixture} />
        </div>
        <BoardTabs active="timeline" />
      </div>
      <FilterBar issues={board?.issues ?? []} board={board} />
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
