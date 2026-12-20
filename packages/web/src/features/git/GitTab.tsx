'use client';

import { Button, Dialog, Icon, TextArea, TextField, useSkin, useToast } from '@agent-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { wsKey } from '../changes/queries';
import { CopyDialog, Note } from '../workspace-tabs/bits';
import { enc, errMsg, getJson, post, safeUrl } from '../workspace-tabs/http';
import type { WorkspaceTabProps } from '../workspace-tabs/registry';
import type { GitStatus, PrComment, RebaseReply } from '../workspace-tabs/types';
import { shortTime, toneVar } from '../workspace-tabs/workspace';
import { disabledWhy, stateLines, trackedDirty } from './git';

const gitUrl = (wid: string, rest = '') => `/api/v2/workspaces/${enc(wid)}/git${rest}`;

export function useGitStatus(wid: string, enabled = true) {
  return useQuery({
    queryKey: wsKey(wid, 'git'),
    queryFn: () => getJson<GitStatus>(gitUrl(wid)),
    enabled: enabled && !!wid,
    retry: false,
    refetchInterval: 15_000,
  });
}

type Act = 'commit' | 'push' | 'rebase' | 'abort' | 'agent' | 'target' | 'pr' | 'update';
type Dlg = null | 'commit' | 'pr' | 'target';

function PrComments({ wid, url, number }: { wid: string; url: string; number: number }) {
  const m3 = useSkin() === 'material3';
  const q = useQuery({
    queryKey: wsKey(wid, 'git', 'pr-comments'),
    queryFn: () => getJson<{ comments: PrComment[] }>(gitUrl(wid, '/pr/comments')),
    retry: false,
    staleTime: 30_000,
  });
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  return (
    <div className="box">
      <h3>
        PR 评论
        <Button variant="text" href={safeUrl(url) || undefined} target="_blank">
          在 GitHub 打开 #{number}
        </Button>
      </h3>
      {q.isLoading ? (
        <div className="step" style={muted}>
          正在读 PR 评论…
        </div>
      ) : null}
      {q.error ? (
        <div className="step" style={muted}>
          读不到 PR 评论：{errMsg(q.error)}
        </div>
      ) : null}
      {q.data && !q.data.comments.length ? (
        <div className="step" style={muted}>
          PR 上还没有评论。
        </div>
      ) : null}
      {(q.data?.comments ?? []).map((c, n) => (
        <div className="prc" key={c.url || n}>
          <div className="m">
            <b>{c.author || '—'}</b>
            {c.path ? (
              <span className="mono">{`${c.path}${c.line ? `:${c.line}` : ''}`}</span>
            ) : null}
            <span>{shortTime(c.created_at)}</span>
          </div>
          <div>{c.body}</div>
        </div>
      ))}
    </div>
  );
}

/** Git: status, ahead / behind, commit, rebase, push, draft PR and its comments; merge stays off (docs/api-v3.md § G). */
export function GitTab({ workspaceId: wid }: WorkspaceTabProps) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const st = useGitStatus(wid);
  const [dlg, setDlg] = useState<Dlg>(null);
  const [msg, setMsg] = useState('');
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [target, setTarget] = useState('');
  const [copy, setCopy] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: wsKey(wid) });
  const act = useMutation({
    mutationFn: async (a: Act): Promise<string> => {
      if (a === 'commit') {
        const r = await post<{ commit: string; summary: string }>(gitUrl(wid, '/commit'), {
          message: msg,
        });
        return `已提交 ${r.commit.slice(0, 7)}：${r.summary}`;
      }
      if (a === 'push') {
        const r = await post<{ branch: string }>(gitUrl(wid, '/push'));
        return `已推到 origin/${r.branch}`;
      }
      if (a === 'rebase') {
        const r = await post<RebaseReply>(gitUrl(wid, '/rebase'));
        if (!r.ok) throw new Error(r.error || 'rebase 有冲突，停在中间');
        return `已 rebase 到 ${r.onto}${r.note ? `（${r.note}）` : ''}`;
      }
      if (a === 'abort') {
        await post(gitUrl(wid, '/rebase/abort'));
        return '已放弃 rebase';
      }
      if (a === 'agent') {
        const r = await post<{ via: 'run' | 'copy'; text: string }>(
          gitUrl(wid, '/resolve-with-agent'),
        );
        if (r.via === 'copy') {
          setCopy(r.text);
          return '';
        }
        return '已让 agent 解决冲突';
      }
      if (a === 'target') {
        const r = await post<{ base: string }>(gitUrl(wid, '/target'), { base: target.trim() });
        return `目标分支改成 ${r.base}`;
      }
      if (a === 'pr') {
        const body: Record<string, unknown> = { draft: true };
        if (prTitle.trim()) body.title = prTitle.trim();
        if (prBody.trim()) body.body = prBody.trim();
        const r = await post<{ pr: { number: number; url: string } }>(gitUrl(wid, '/pr'), body);
        return `已建草稿 PR #${r.pr.number}`;
      }
      const r = await post<{ pr: { number: number } }>(gitUrl(wid, '/pr/update'), {});
      return `已推送并更新 PR #${r.pr.number}`;
    },
    onSuccess: (text) => {
      setDlg(null);
      if (text) toast.show(text, 'ok');
      refresh();
    },
    onError: (e) => {
      toast.show(errMsg(e), 'error');
      refresh();
    },
  });

  if (st.isLoading) return <Note>正在读 git 状态…</Note>;
  if (st.error || !st.data) return <Note error>读不到 git 状态：{errMsg(st.error)}</Note>;
  const s = st.data;
  const why = disabledWhy(s);
  const busy = act.isPending;
  const dirty = trackedDirty(s);
  const prOpen = s.pr?.state === 'OPEN';
  const base = s.base || '目标分支';
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  const cancel = (
    <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setDlg(null)}>
      取消
    </Button>
  );
  return (
    <div className="gitc">
      <div className="box">
        <h3>分支</h3>
        <div className="brline">
          <span className="mono">{s.branch || '（不在分支上）'}</span>
          {m3 ? <Icon name="arrow_forward" /> : '→'}
          <span className="mono">{s.base_ref || s.base || '—'}</span>
          <Button
            variant="text"
            onClick={() => {
              setTarget(s.base || '');
              setDlg('target');
            }}
          >
            改目标分支
          </Button>
          <span className="grow" />
          <span className="ab">
            领先 <b>{s.ahead}</b>
          </span>
          <span className="ab">
            落后 <b>{s.behind}</b>
          </span>
          <span className="ab">
            未提交 <b>{s.dirty.length}</b>
          </span>
        </div>
        {s.rebase_in_progress ? (
          <div className="conflict" style={m3 ? undefined : { marginTop: 10 }}>
            <b>rebase 停在中间：{s.conflicts.length} 个文件有冲突</b>
            {s.conflicts.length ? (
              <ul>
                {s.conflicts.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            ) : null}
            <div className="btnrow" style={{ margin: 0 }}>
              <Button variant="primary" onClick={() => act.mutate('agent')} disabled={busy}>
                让 agent 解决
              </Button>
              <Button onClick={() => act.mutate('abort')} disabled={busy}>
                放弃 rebase
              </Button>
            </div>
          </div>
        ) : null}
        <div className="gstate">
          {stateLines(s).map((l, n) => (
            <div className="step" key={n}>
              <span className="dot" style={{ background: toneVar(l.tone, m3) }} />
              <span>
                {l.href ? (
                  <a
                    className="plain"
                    href={safeUrl(l.href)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {l.text}
                  </a>
                ) : (
                  l.text
                )}
                {l.after ?? ''}
              </span>
            </div>
          ))}
        </div>
        <div className="gact">
          <Button
            onClick={() => setDlg('commit')}
            disabled={busy || !s.dirty.length}
            title={s.dirty.length ? undefined : '没有要提交的改动'}
          >
            提交改动…
          </Button>
          <Button
            onClick={() => act.mutate('rebase')}
            disabled={busy || !!why.rebase}
            title={why.rebase}
          >
            Rebase 到 {base}
          </Button>
          <Button
            icon="upload"
            onClick={() => act.mutate('push')}
            disabled={busy || !!why.push}
            title={why.push}
          >
            推送
          </Button>
          {prOpen ? (
            <Button
              variant="primary"
              icon="sync"
              onClick={() => act.mutate('update')}
              disabled={busy || !!why.prUpdate}
              title={why.prUpdate}
            >
              更新 PR
            </Button>
          ) : (
            <Button
              variant="primary"
              icon="add"
              onClick={() => setDlg('pr')}
              disabled={busy || !!why.prCreate}
              title={why.prCreate}
            >
              建草稿 PR
            </Button>
          )}
          <Button icon="block" disabled title={why.merge}>
            合并
          </Button>
          <span className="why">
            合并：{why.merge}。推送、建 PR、rebase 都只在你点按钮时做；PR 一律是草稿。
          </span>
        </div>
      </div>
      <div className="box">
        <h3>未提交的改动</h3>
        {s.dirty.length ? (
          s.dirty.map((d) => (
            <div className="dirty" key={d.path}>
              <b>{d.status}</b>
              {d.path}
            </div>
          ))
        ) : (
          <div className="step" style={muted}>
            工作区是干净的。
          </div>
        )}
      </div>
      {s.pr ? (
        <PrComments wid={wid} url={s.pr.url} number={s.pr.number} />
      ) : (
        <div className="box">
          <h3>PR 评论</h3>
          <div className="step" style={muted}>
            还没有 PR。建草稿 PR 后这里显示 GitHub 上的评论。
          </div>
        </div>
      )}
      <Dialog
        open={dlg === 'commit'}
        onClose={() => setDlg(null)}
        title="提交改动"
        actions={
          <>
            {cancel}
            <Button
              variant="primary"
              onClick={() => act.mutate('commit')}
              disabled={busy || !msg.trim()}
            >
              提交
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          会提交这个工作区里的全部改动（{s.dirty.length} 个文件
          {dirty.length < s.dirty.length ? `，含 ${s.dirty.length - dirty.length} 个新文件` : ''}
          ）。不会推送。
        </div>
        <TextArea
          value={msg}
          onChange={setMsg}
          label="提交说明"
          placeholder="比如：feat(panel): 停止按钮接上写接口"
        />
      </Dialog>
      <Dialog
        open={dlg === 'pr'}
        onClose={() => setDlg(null)}
        title="建草稿 PR"
        actions={
          <>
            {cancel}
            <Button variant="primary" onClick={() => act.mutate('pr')} disabled={busy}>
              推送并建草稿 PR
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          先推送 {s.branch}，再用 gh 建草稿 PR 到 {base}
          。不填的部分自动写：标题用任务标题，说明写任务、最近一次汇报和提交列表。看板不会合并它。
        </div>
        <TextField value={prTitle} onChange={setPrTitle} label="标题（可不填）" />
        <TextArea value={prBody} onChange={setPrBody} label="说明（可不填）" rows={5} />
      </Dialog>
      <Dialog
        open={dlg === 'target'}
        onClose={() => setDlg(null)}
        title="改目标分支"
        actions={
          <>
            {cancel}
            <Button
              variant="primary"
              onClick={() => act.mutate('target')}
              disabled={busy || !target.trim()}
            >
              保存
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          改动、领先落后、rebase 和 PR 都以它为准。只记在这个工作区上。
        </div>
        <TextField value={target} onChange={setTarget} label="目标分支" placeholder="main" />
      </Dialog>
      <CopyDialog
        open={!!copy}
        onClose={() => setCopy('')}
        title="复制给 Claude"
        hint="这不是 Agent Hub 派发的执行，看板不能替你发消息。复制下面的文字，粘贴到 Claude 里。"
        text={copy}
      />
    </div>
  );
}
