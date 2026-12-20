'use client';

import '../workspace-tabs/styles';

import { Button, Dialog, IconButton, Switch, useSkin, useToast } from '@agent-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { issueById } from '@/lib/board';
import { useBoard } from '@/lib/queries';

import { Note, StateBadge } from '../workspace-tabs/bits';
import { del, enc, errMsg, getJson, post } from '../workspace-tabs/http';
import type { CleanupReply, WorktreeRow } from '../workspace-tabs/types';
import { sizeText } from '../workspace-tabs/workspace';
import { cleanupResult, OPEN_APPS, shortPath, summary, widOf } from './worktrees';

const NO_RUN = '没有对应的执行，不能从看板打开';

/** /worktrees: hub worktrees with size and run, open in editor / terminal / Finder, delete, orphan clean-up (§ I). */
export function WorktreesView() {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const { data } = useBoard();
  const board = data?.board;
  const q = useQuery({
    queryKey: ['worktrees'],
    queryFn: async () =>
      (await getJson<{ worktrees: WorktreeRow[] }>('/api/v2/worktrees')).worktrees,
    retry: false,
  });
  const rows = q.data ?? [];
  const sum = summary(rows);
  const [dry, setDry] = useState<CleanupReply | null>(null);
  const [deleting, setDeleting] = useState<WorktreeRow | null>(null);
  const [force, setForce] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['worktrees'] });
  const fail = (e: unknown) => toast.show(errMsg(e), 'error');

  const preview = useMutation({
    mutationFn: () => post<CleanupReply>('/api/v2/worktrees/cleanup', { dry_run: true }),
    onSuccess: (r) =>
      r.would_remove.length ? setDry(r) : toast.show('没有孤儿 worktree，不用清理', 'ok'),
    onError: fail,
  });
  const clean = useMutation({
    mutationFn: () => post<CleanupReply>('/api/v2/worktrees/cleanup', { dry_run: false }),
    onSuccess: (r) => {
      setDry(null);
      toast.show(cleanupResult(r), r.kept.length ? 'info' : 'ok');
      refresh();
    },
    onError: fail,
  });
  const open = useMutation({
    mutationFn: (v: { wid: string; app: string }) =>
      post<{ opened: string; dir: string }>(`/api/v2/workspaces/${enc(v.wid)}/open`, {
        app: v.app,
      }),
    onSuccess: (r) => toast.show(`已打开 ${r.dir}`, 'ok'),
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (v: { wid: string; force: boolean }) =>
      del(
        `/api/v2/workspaces/${enc(v.wid)}?confirm=1${v.force ? '&force=1' : ''}`,
        v.force ? { confirm: 1, force: 1 } : { confirm: 1 },
      ),
    onSuccess: () => {
      toast.show('工作区已删除', 'ok');
      setDeleting(null);
      setForce(false);
      refresh();
      qc.invalidateQueries({ queryKey: ['board'] });
    },
    onError: fail,
  });

  return (
    <>
      <div className="head">
        <div className="crumb">设置 / Worktree</div>
        <div className="title">
          <h1>Worktree</h1>
          {q.data ? (
            <span className="tag">
              {sum.count} 个 · 共 {sum.size}
            </span>
          ) : null}
          {sum.orphans ? <span className="tag guess">{sum.orphans} 个孤儿</span> : null}
        </div>
      </div>
      <div className="bar">
        <span className="why">
          Agent Hub 派发时建的 worktree。孤儿 = 没有执行在用（执行被删了或从没记上）。
        </span>
        <span className="grow" />
        <Button icon="refresh" onClick={refresh}>
          刷新
        </Button>
        <Button
          variant="primary"
          icon="cleaning_services"
          onClick={() => preview.mutate()}
          disabled={preview.isPending || !sum.orphans}
          title={sum.orphans ? '先预演，列出会删的，再由你确认' : '没有孤儿'}
        >
          清理孤儿…
        </Button>
      </div>
      <div className="page">
        {q.isLoading ? <Note>正在读 worktree（要算大小，可能慢一点）…</Note> : null}
        {q.error ? <Note error>读不到 worktree：{errMsg(q.error)}</Note> : null}
        {q.data && !rows.length ? <Note>还没有 Agent Hub 建的 worktree。</Note> : null}
        {rows.length ? (
          <div className="wtl">
            <div className="wtr hd">
              <span>路径</span>
              <span>大小</span>
              <span className="rs">执行</span>
              <span />
            </div>
            {rows.map((w) => {
              const wid = widOf(board, w);
              const key = issueById(board, w.issue_id)?.key;
              return (
                <div className={w.orphaned ? 'wtr orph' : 'wtr'} key={w.path}>
                  <div className="p">
                    <span className="mono" title={w.path}>
                      {shortPath(w)}
                    </span>
                    <span>
                      {w.repo} · {w.branch || '（没有分支）'}
                      {w.orphaned ? (
                        <>
                          {' · '}
                          <b
                            style={{ color: m3 ? 'var(--md-sys-color-warning)' : 'var(--yellow)' }}
                          >
                            孤儿
                          </b>
                        </>
                      ) : null}
                    </span>
                  </div>
                  <span className="sz">{sizeText(w.size_kb)}</span>
                  <span className="rs">
                    {w.orphaned || !w.run_state ? (
                      <span className="why">没有执行</span>
                    ) : (
                      <>
                        <StateBadge state={w.run_state} />
                        {key && key !== '—' ? ` · ${key}` : ''}
                      </>
                    )}
                  </span>
                  <div className="ops">
                    {wid && !w.orphaned ? (
                      <Button
                        variant={m3 ? 'text' : 'secondary'}
                        className="sm"
                        href={`/worktrees/view?wid=${enc(wid)}`}
                      >
                        打开
                      </Button>
                    ) : null}
                    {OPEN_APPS.map((a) =>
                      m3 ? (
                        <IconButton
                          key={a.app}
                          icon={a.icon}
                          label={wid && !w.orphaned ? a.title : NO_RUN}
                          disabled={!wid || w.orphaned || open.isPending}
                          onClick={() => open.mutate({ wid, app: a.app })}
                        />
                      ) : (
                        <Button
                          key={a.app}
                          className="sm"
                          disabled={!wid || w.orphaned || open.isPending}
                          title={wid && !w.orphaned ? a.title : NO_RUN}
                          onClick={() => open.mutate({ wid, app: a.app })}
                        >
                          {a.label}
                        </Button>
                      ),
                    )}
                    {wid && !w.orphaned ? (
                      m3 ? (
                        <IconButton icon="delete" label="删除" onClick={() => setDeleting(w)} />
                      ) : (
                        <Button variant="danger" className="sm" onClick={() => setDeleting(w)}>
                          删除
                        </Button>
                      )
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
      <Dialog
        open={!!dry}
        onClose={() => setDry(null)}
        title="清理孤儿 worktree · 预演"
        actions={
          <>
            <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setDry(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={() => clean.mutate()} disabled={clean.isPending}>
              确认删除 {dry?.would_remove.length ?? 0} 个
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          预演结果：下面 {dry?.would_remove.length ?? 0} 个会被删除（git worktree remove，不加
          --force，有没提交改动的会保留）。分支都保留。
        </div>
        <div className="dry">
          {(dry?.would_remove ?? []).map((w) => (
            <div className="it" key={w.path}>
              <span className="mono" title={w.path}>
                {shortPath(w)}
              </span>
              <span>{sizeText(w.size_kb)}</span>
            </div>
          ))}
        </div>
      </Dialog>
      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="删除这个工作区？"
        actions={
          <>
            <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              onClick={() => deleting && remove.mutate({ wid: widOf(board, deleting), force })}
              disabled={remove.isPending}
            >
              删除
            </Button>
          </>
        }
      >
        <div
          className="mono"
          style={{ fontSize: m3 ? 13 : 12.5, marginBottom: m3 ? undefined : 10 }}
        >
          {deleting ? shortPath(deleting) : ''}
        </div>
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          会先停掉 agent、等清理脚本跑完，再 git worktree
          remove。分支只在已合并时删除。删了就找不回来。
        </div>
        <label
          className="chk"
          style={
            m3
              ? undefined
              : { display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginBottom: 6 }
          }
        >
          <Switch checked={force} onChange={setForce} label="分支没合并也删（force）" />
          分支没合并也删（force）
        </label>
      </Dialog>
    </>
  );
}
