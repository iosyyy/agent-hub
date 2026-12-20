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
import { getDoc, inboxAccept, inboxClassify, linkDoc, patchIssue } from '@/lib/api';
import { ago, ciOf, DOC_KIND, filterIssues, issueById, prLabel, projectById, projectName, prStatusText, spaceCrumb, withIssue } from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { useBoard } from '@/lib/queries';
import { selectFilters, useUrlState } from '@/lib/url-state';
import { docFrameUrl, safeUrl } from '@/lib/urls';

import { FixtureTag, IssueTitle, titleText, useToneColor } from './bits';
import { BoardTabs, FilterBar } from './BoardParts';
import { IssuePanel } from './IssuePanel';

const issueHref = (id: string) => `/?issue=${encodeURIComponent(id)}`;

/** /inbox — 未归类: accept the suggestion, pick another requirement, make a new one, or archive (draft screen 4). */
export function InboxView() {
  const { data } = useBoard();
  const board = data?.board;
  const s = useUrlState();
  const { openProject, fixture } = useShell();
  const act = useAction(fixture);
  const pk = useIssuePickers(board);
  const list = (board?.issues ?? []).filter((i) => !i.project_id && !i.archived && (!s.space || i.space === s.space)).sort((a, b) => b.last_at - a.last_at);
  const sel = issueById(board, s.issue);
  const suggestion = (i: Issue) => board?.inbox_suggestions.find((x) => x.issue_id === i.id);
  const ai = board?.inbox_ai;
  const running = ai?.state === 'running';
  const now = board?.now ?? 0;
  const aiLine = !ai
    ? 'AI 只看标题、来源、仓库、分支、目录名和时间，不读对话内容；给的是建议，每条要你确认才生效。'
    : running
      ? `AI 正在看 ${ai.count ?? ''} 个任务…`
      : ai.state === 'failed'
        ? `上次 AI 分类没成功（${ago(ai.finished_at || ai.at, now)}）：${ai.error || '没有结果'}`
        : `上次 AI 分类 ${ago(ai.finished_at || ai.at, now)} · 看了 ${ai.count ?? 0} 个 · 给出 ${ai.suggested ?? 0} 条建议 · 花费 $${(ai.cost ?? 0).toFixed(2)}`;
  // one click for the AI answers that need no dialog: put into an existing requirement, or archive
  const bulk = list.map((i) => ({ i, sg: suggestion(i) })).filter(({ sg }) => sg?.source === 'ai' && (sg.action === 'archive' || (sg.action === 'project' && projectById(board, sg.project_id))));
  const acceptAll = () =>
    act(
      () =>
        Promise.all(
          bulk.map(({ i, sg }) => (sg!.action === 'archive' ? patchIssue(i.id, { archived: true }) : inboxAccept({ issue_id: i.id, project_id: sg!.project_id }))),
        ),
      { ok: `已确认 ${bulk.length} 条 AI 建议` },
    );
  return (
    <>
      <div className="head">
        <div className="crumb">{spaceCrumb(board, s.space)} / 未归类</div>
        <div className="title">
          <h1>未归类</h1>
          <FixtureTag on={!!data?.fixture} />
          <span className="grow" />
          {bulk.length ? <Button onClick={acceptAll}>确认全部 AI 建议（{bulk.length}）</Button> : null}
          <Button variant="primary" disabled={running || !list.length} onClick={() => act(() => inboxClassify(), { ok: (r) => r.message })}>
            {running ? 'AI 分类中…' : '让 AI 分类'}
          </Button>
        </div>
      </div>
      <div className="note">找不到单号、也不在任何派生树里的任务放这里。确认后会记成&quot;手动固定&quot;，之后自动规则不再改它。</div>
      <div className="note" data-inbox-ai={ai?.state ?? 'none'}>
        {aiLine}
      </div>
      <div className="body">
        <div className="inbox">
          {list.length ? (
            list.map((i) => {
              const sg = suggestion(i);
              const p = sg && (sg.action ?? 'project') === 'project' ? projectById(board, sg.project_id) : undefined;
              const isNew = sg?.action === 'new' && !!sg.new_title;
              const isArchive = sg?.action === 'archive';
              // every inbox task the AI wants in the same new requirement goes in with this one
              const sameNew = isNew ? list.filter((x) => { const y = suggestion(x); return y?.action === 'new' && y.new_title === sg!.new_title; }) : [];
              return (
                <div className="sug" key={i.id}>
                  <div>
                    <Link className="plain" href={`/inbox?issue=${encodeURIComponent(i.id)}`}>
                      <b><IssueTitle title={i.title} /></b>
                    </Link>
                    <div className="why">
                      {sg && p ? (
                        <>
                          建议归入 <b>{projectName(p)}</b> · 依据：{sg.evidence}
                        </>
                      ) : isNew ? (
                        <>
                          建议新建需求 <b>{sg!.new_title}</b>
                          {sameNew.length > 1 ? `（共 ${sameNew.length} 个任务，确认时一起放进去）` : ''} · 依据：{sg!.evidence}
                        </>
                      ) : isArchive ? (
                        <>建议归档 · 依据：{sg!.evidence}</>
                      ) : (
                        `没有建议 · ${i.repo || '没有仓库'} · ${ago(i.last_at, board?.now ?? 0)}`
                      )}
                    </div>
                  </div>
                  <div className="btnrow" style={{ margin: 0 }}>
                    {sg && p ? (
                      <Button variant="primary" onClick={() => act(() => inboxAccept({ issue_id: i.id, project_id: p.id }), { ok: `已归入 ${projectName(p)}`, optimistic: (b) => withIssue(b, i.id, { project_id: p.id }) })}>
                        确认
                      </Button>
                    ) : isNew ? (
                      <Button
                        variant="primary"
                        onClick={() =>
                          openProject(
                            (pid) => void act(() => Promise.all(sameNew.map((x) => inboxAccept({ issue_id: x.id, project_id: pid }))), { ok: `已放进新需求（${sameNew.length} 个任务）` }),
                            sg!.new_title,
                          )
                        }
                      >
                        确认
                      </Button>
                    ) : isArchive ? (
                      <Button variant="primary" onClick={() => act(() => patchIssue(i.id, { archived: true }), { ok: '已归档', optimistic: (b) => withIssue(b, i.id, { archived: true }) })}>
                        确认
                      </Button>
                    ) : null}
                    <Button onClick={(e: MouseEvent<HTMLElement>) => pk.project(e.currentTarget as HTMLElement, i)}>{sg ? '换一个需求' : '放进需求'}</Button>
                    <Button onClick={() => openProject((pid) => void act(() => patchIssue(i.id, { project_id: pid }), { ok: '已放进新需求' }))}>新建需求</Button>
                    <Button onClick={() => act(() => patchIssue(i.id, { archived: true }), { ok: '已归档', optimistic: (b) => withIssue(b, i.id, { archived: true }) })}>归档</Button>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="empty">
              <h3>没有未归类的任务</h3>每个任务都已经放进需求了
            </div>
          )}
        </div>
        {sel ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
      </div>
    </>
  );
}

/** /prs — every open PR of every workspace with CI and review state (the board's "PR 与 CI" tab). */
export function PrsView() {
  const { data } = useBoard();
  const m3 = useSkin() === 'material3';
  const tone = useToneColor();
  const board = data?.board;
  const space = useUrlState((x) => x.space);
  const prs = (board?.prs ?? [])
    .filter((p) => !space || issueById(board, p.issue_id)?.space === space)
    .sort((a, b) => ciOf(b).fail - ciOf(a).fail || String(b.updated_at).localeCompare(String(a.updated_at)));
  const red = prs.filter((p) => ciOf(p).fail).length;
  return (
    <>
      <div className="head">
        <div className="crumb">{spaceCrumb(board, space)} / PR 与 CI</div>
        <div className="title">
          <h1>PR 与 CI</h1>
          <FixtureTag on={!!data?.fixture} />
          <span className="tag">
            {prs.length} 个打开的 PR{red ? ` · ${red} 个 CI 失败` : ''}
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
                    <Link className="link" href={issueHref(i.id)} style={{ maxWidth: '40%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      <IssueTitle title={i.title} />
                    </Link>
                  ) : null}
                </div>
              );
            })
          ) : (
            <div className="step" style={{ color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' }}>
              没有打开的 PR
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** What the doc frame shows instead of the page (Chinese). */
export function docNote(url: string, frameUrl: string, state: 'probing' | 'ok' | 'down', contentPort: number | undefined): string {
  if (!url) return '这篇文档没有地址';
  if (!contentPort) return '不知道只读内容端口（看板数据里没有 content_port），为了安全不在看板里打开；可以用「新标签页打开」';
  if (!frameUrl) return `这篇文档不在只读内容端口 ${contentPort} 的 /d/ 下，为了安全不在看板里打开；可以用「新标签页打开」`;
  if (state === 'down') return '打不开这篇文档：内容端口没有在跑，或者文档已被删除。';
  return '正在打开…';
}

/** /doc?id= — the draft's doc page (screen 3): the doc framed from the read-only content port, links, actions. */
export function DocView() {
  const { data } = useBoard();
  const board = data?.board;
  const id = useUrlState((s) => s.id);
  const { pick, fixture } = useShell();
  const act = useAction(fixture);
  const fromBoard = board?.issues.flatMap((i) => i.docs).find((d) => d.id === id) ?? board?.projects.flatMap((p) => p.docs ?? []).find((d) => d.id === id);
  const detail = useQuery({ queryKey: ['doc', id], queryFn: () => getDoc(id), enabled: !!id && !fixture, retry: false });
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
  const linkedProjects = board?.projects.filter((p) => (p.docs ?? []).some((d) => d.id === id)) ?? [];
  const crumbProject = linkedProjects[0] ?? projectById(board, linkedIssues[0]?.project_id);
  const link = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: '关联到',
      placeholder: '搜任务或需求',
      groups: [
        { label: '任务', items: (board?.issues ?? []).filter((i) => !i.archived && !linkedIssues.includes(i)).map((i) => ({ value: `issue:${i.id}`, label: titleText(i.title), sub: i.key })) },
        { label: '需求', items: (board?.projects ?? []).filter((p) => !p.archived && !linkedProjects.includes(p)).map((p) => ({ value: `project:${p.id}`, label: projectName(p) })) },
      ],
      onPick: (v) => {
        const [k, x] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
        void act(() => linkDoc(id, k === 'issue' ? { issue_id: x } : { project_id: x }), { ok: '已关联' });
      },
    });
  if (!doc)
    return (
      <>
        <div className="head">
          <div className="crumb">文档</div>
          <div className="title">
            <h1>{detail.isPending && !fixture ? '加载中…' : '找不到这篇文档'}</h1>
          </div>
        </div>
        <div className="note">
          它可能已经被删除。
          <Link className="link" href="/">
            回到看板
          </Link>
        </div>
      </>
    );
  return (
    <div className="docview">
      <div className="docbar">
        <span className="crumb">{crumbProject ? `${crumbProject.key || crumbProject.title} / 文档 /` : '文档 /'}</span>
        <b>
          {doc.title} · {DOC_KIND[doc.kind] ?? doc.kind}
        </b>
        <span className="tag">{doc.kind}</span>
        <FixtureTag on={!!data?.fixture} />
        <span className="grow" />
        <span style={{ fontSize: 13, opacity: 0.8 }}>
          关联：
          {[...linkedProjects.map((p) => p.key || p.title), ...linkedIssues.map((i) => i.key || i.title)].join(' · ') || '无'}
        </span>
        <Button onClick={(e: MouseEvent<HTMLElement>) => link(e.currentTarget as HTMLElement)}>＋ 关联</Button>
        <Button href={url || undefined} target="_blank" disabled={!url}>
          新标签页打开
        </Button>
        <Button disabled title="发布到 claude.ai 的开关还没开（每篇要你点头）">
          发布到 claude.ai（每篇要你点头）
        </Button>
      </div>
      <div className="frame">
        {frameUrl && state === 'ok' ? (
          <iframe title={doc.title} src={frameUrl} sandbox="allow-scripts allow-popups" referrerPolicy="no-referrer" />
        ) : (
          <span className="frame-note">{docNote(url, frameUrl, state, board?.capabilities?.content_port)}</span>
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
          {spaceCrumb(board, s.space)} / {s.mine ? '等我处理' : '时间线'}
        </div>
        <div className="title">
          <h1>时间线</h1>
          <FixtureTag on={!!data?.fixture} />
        </div>
        <BoardTabs active="timeline" />
      </div>
      <FilterBar issues={board?.issues ?? []} board={board} />
      <div className="body">
        <div className="page" data-scroll="timeline">
          <div style={{ height: 12 }} />
          <div className="box">{isPending || !board ? <div className="step">加载中…</div> : <BoardTimeline board={board} list={list} />}</div>
        </div>
        {sel && board ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
        <BoardChat />
      </div>
    </>
  );
}
