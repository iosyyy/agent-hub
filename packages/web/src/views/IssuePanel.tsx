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
import { LinkAction, PanelRows, TreeAndRelations, WorkspaceExtras } from '@/features/panel/PanelParts';
import { patchIssue, stopRun } from '@/lib/api';
import { ago, ciOf, issueById, issuePrs, prLabel, projectById, projectName, prStatusText, STATE_SOURCE_LABEL, stepTone, taskId, withIssue, WS_KIND } from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { issuePageHref, useUrlState } from '@/lib/url-state';
import { safeUrl } from '@/lib/urls';

import { Avatar, CtxBar, ctxSuffix, IssueTitle, titleText, TypeIcon, useToneColor } from './bits';

export { safeUrl } from '@/lib/urls';

const isLiveRun = (w: Workspace) => !!w.run && (w.run.state === 'running' || w.run.state === 'queued');

function WorkspaceBlock({ board, w, issue, first, onMessage }: { board: Board | undefined; w: Workspace; issue: Issue; first: boolean; onMessage: (w: Workspace) => void }) {
  const m3 = useSkin() === 'material3';
  const tone = useToneColor();
  const kind = WS_KIND[w.source] ?? w.source;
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
        <div className="step" style={{ color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--sec)' }}>
          {w.report}
        </div>
      ) : null}
      {purl ? (
        <a className="link" href={purl} target="_blank" rel="noopener noreferrer">
          打开完整进度页（截图对比、实时页面、报告）→
        </a>
      ) : null}
    </>
  );
  return (
    <div className="ws">
      <div className="h">
        <Avatar model={w.model} />
        <b>
          {w.model || '未知模型'} · {kind}
        </b>
        {w.live ? (
          <span className="live">
            <i />
            在跑
          </span>
        ) : null}
        {w.state_source === 'hook' || w.state_source === 'agent' ? (
          <span className="tag">{STATE_SOURCE_LABEL[w.state_source]}</span>
        ) : issue.state_guessed && !w.run ? (
          <span className="tag guess">状态为推断</span>
        ) : null}
      </div>
      {where ? (
        <div className="mono" style={{ fontSize: 12, color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' }}>
          {where}
        </div>
      ) : null}
      <WorkspaceExtras board={board} issue={issue} w={w} overview={overview} onMessage={onMessage} />
    </div>
  );
}

/** The issue panel: the draft's `.panel` with every action of design/*-board-actions.html screens 4–6. */
export function IssuePanel({ board, issue: i, onClose }: { board: Board | undefined; issue: Issue; onClose: () => void }) {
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
  // "发消息给 agent" goes to the newest hub run, else (Desktop / CLI / Codex) to the clipboard.
  const target = i.workspaces.find((w) => w.id === composeFor) ?? null;
  const msgDefault = runs.slice().reverse().find((w) => !isLiveRun(w)) ?? runs.at(-1) ?? i.workspaces[0] ?? null;
  const stopAll = () => {
    if (!liveRuns.length) return;
    void act(() => Promise.all(liveRuns.map((w) => stopRun(w.run!.id))), { ok: liveRuns.length > 1 ? `已停止 ${liveRuns.length} 个执行` : '已停止' });
  };
  const archive = () =>
    act(() => patchIssue(i.id, { archived: !i.archived }), {
      ok: i.archived ? '已取消归档' : '已归档',
      optimistic: (b) => withIssue(b, i.id, { archived: !i.archived }),
      then: () => (i.archived ? undefined : onClose()),
    });
  return (
    <aside className="panel" aria-label="任务详情">
      <div className="k">
        <TypeIcon type={i.type} />
        <PanelCrumb board={board} issue={i} />
        <span className="grow" />
        <IconButton icon="open_in_full" glyph="⤢" label="在新页面打开" onClick={() => router.push(issuePageHref(i.id, urlKeep))} />
        <IconButton icon="close" glyph="✕" label="关闭 Esc" onClick={onClose} />
      </div>
      <h2><IssueTitle title={i.title} /></h2>
      <ApprovalBox board={board} issue={i} />
      <RunRequestBox board={board} issue={i} />
      <PanelRows board={board} issue={i} />
      <div className="row">
        <span>仓库</span>
        <span>{i.repo || '—'}</span>
      </div>
      {i.derived_from ? (
        <div className="row">
          <span>派生自</span>
          <span>{i.derived_from}（没有同分支 / PR / 单号，所以单独成任务）</span>
        </div>
      ) : null}
      {i.collapsed ? (
        <div className="row">
          <span>折叠</span>
          <span>
            {i.collapsed.count} 个没有分支的 Codex 一次性运行，下面列最近的 {i.workspaces.length} 个
          </span>
        </div>
      ) : null}
      <TreeAndRelations board={board} issue={i} />
      <div className="box">
        <h3>
          执行（Workspace）
          <LinkAction onClick={() => openDispatch(i.id)} disabled={!board?.capabilities?.dispatch} title={board?.capabilities?.dispatch ? undefined : '本机找不到仓库或运行程序，暂时不能派发'}>
            ＋ 再派一个
          </LinkAction>
        </h3>
        {i.workspaces.length ? (
          i.workspaces.map((w, n) => <WorkspaceBlock key={w.id} board={board} w={w} issue={i} first={n === 0} onMessage={(x) => setComposeFor(x.id)} />)
        ) : (
          <div className="ws">
            <div className="h">
              <Avatar model="" />
              <b>还没派发</b>
            </div>
          </div>
        )}
      </div>
      {composeFor !== null ? <Composer key={composeFor} target={target} onClose={() => setComposeFor(null)} /> : null}
      <div className="box">
        <h3>PR</h3>
        {prs.length ? (
          prs.map((x) => (
            <div className="step" key={x.url}>
              <span className="dot" style={{ background: x.state === 'MERGED' ? tone('purple') : tone(ciOf(x).tone) }} />
              <a className="plain" href={safeUrl(x.url)} target="_blank" rel="noopener noreferrer">
                {prLabel(x)}
              </a>
              {' · '}
              {prStatusText(x)}
            </div>
          ))
        ) : (
          <div className="step" style={muted}>
            还没有 PR
          </div>
        )}
      </div>
      <div className="box">
        <h3>
          文档与设计稿
          <LinkAction onClick={() => openDoc({ issue_id: i.id })}>＋ 关联</LinkAction>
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
            还没有文档
          </div>
        )}
      </div>
      <div className="box">
        <h3>活动</h3>
        <div className="rlist plainlist">
          <ActivityList board={board} list={[i]} limit={12} />
        </div>
      </div>
      <div className="btnrow">
        <Button variant="primary" href={openUrl || undefined} disabled={!openUrl} title={openUrl ? undefined : '这个执行没有 Claude 链接'}>
          在 Claude 里打开
        </Button>
        <Button onClick={() => setComposeFor(composeFor === null ? (msgDefault?.id ?? '') : null)} disabled={!i.workspaces.length} title={i.workspaces.length ? undefined : '还没派发，没有可发的对象'}>
          发消息给 agent
        </Button>
        <Button onClick={stopAll} disabled={!liveRuns.length} title={liveRuns.length ? undefined : '没有在跑的 Agent Hub 执行'}>
          停止
        </Button>
        <Button onClick={() => void archive()}>{i.archived ? '取消归档' : '归档'}</Button>
      </div>
      <div className="hint" style={{ marginTop: m3 ? 12 : 10 }}>
        &quot;发消息给 agent&quot;只对 Agent Hub 自己派发的执行有效；Desktop 对话只能复制到剪贴板。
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
  if (space) parts.push({ href: `/?space=${encodeURIComponent(space.key)}`, text: space.name, title: `项目 ${space.name}` });
  if (p) parts.push({ href: `/project?id=${encodeURIComponent(p.id)}`, text: projectName(p), title: '需求' });
  else parts.push({ href: '/inbox', text: '未归类', title: '还没挂到需求' });
  if (parent) parts.push({ href: `/?issue=${encodeURIComponent(parent.id)}`, text: taskId(parent) || titleText(parent.title), title: `父任务：${titleText(parent.title)}` });
  if (id) parts.push({ href: issuePageHref(i.id, urlKeep), text: id, title: `${id}（⌘ / Ctrl 点击在新页面打开，可复制链接）`, self: true });
  return (
    <nav className="pcrumb" aria-label="位置">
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
