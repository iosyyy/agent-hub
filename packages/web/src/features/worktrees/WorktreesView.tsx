'use client';

import '../workspace-tabs/styles';

import { Button, Dialog, IconButton, Switch, useSkin, useToast } from '@agent-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { t, tn } from '@/i18n';
import { issueById } from '@/lib/board';
import { useBoard } from '@/lib/queries';

import { Note, StateBadge } from '../workspace-tabs/bits';
import { del, enc, errMsg, getJson, post } from '../workspace-tabs/http';
import type { CleanupReply, WorktreeRow } from '../workspace-tabs/types';
import { sizeText } from '../workspace-tabs/workspace';
import { cleanupResult, OPEN_APPS, shortPath, summary, widOf } from './worktrees';

const NO_RUN = (): string => t('No run belongs to it, so it cannot be opened from the board');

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
      r.would_remove.length
        ? setDry(r)
        : toast.show(t('No orphan worktrees; nothing to clean'), 'ok'),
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
    onSuccess: (r) => toast.show(t('Opened {dir}', { dir: r.dir }), 'ok'),
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (v: { wid: string; force: boolean }) =>
      del(
        `/api/v2/workspaces/${enc(v.wid)}?confirm=1${v.force ? '&force=1' : ''}`,
        v.force ? { confirm: 1, force: 1 } : { confirm: 1 },
      ),
    onSuccess: () => {
      toast.show(t('Workspace deleted'), 'ok');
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
        <div className="crumb">{t('Settings / Worktrees')}</div>
        <div className="title">
          <h1>Worktree</h1>
          {q.data ? (
            <span className="tag">
              {sum.count} {t(' · total')} {sum.size}
            </span>
          ) : null}
          {sum.orphans ? (
            <span className="tag guess">
              {tn(sum.orphans, '{n} orphan', '{n} orphans')}
            </span>
          ) : null}
        </div>
      </div>
      <div className="bar">
        <span className="why">
          {t(
            'Worktrees created by Agent Hub dispatches. Orphan = no run uses it (the run was deleted or never recorded).',
          )}
        </span>
        <span className="grow" />
        <Button icon="refresh" onClick={refresh}>
          {t('Refresh')}
        </Button>
        <Button
          variant="primary"
          icon="cleaning_services"
          onClick={() => preview.mutate()}
          disabled={preview.isPending || !sum.orphans}
          title={
            sum.orphans
              ? t('A dry run first lists what would be deleted; then you confirm')
              : t('No orphans')
          }
        >
          {t('Clean up orphans…')}
        </Button>
      </div>
      <div className="page">
        {q.isLoading ? (
          <Note>{t('Reading worktrees (sizes are computed, so this can be slow)…')}</Note>
        ) : null}
        {q.error ? (
          <Note error>
            {t('Cannot read worktrees: ')}
            {errMsg(q.error)}
          </Note>
        ) : null}
        {q.data && !rows.length ? <Note>{t('No worktrees created by Agent Hub yet.')}</Note> : null}
        {rows.length ? (
          <div className="wtl">
            <div className="wtr hd">
              <span>{t('Path')}</span>
              <span>{t('Size')}</span>
              <span className="rs">{t('Run')}</span>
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
                      {w.repo} · {w.branch || t('(no branch)')}
                      {w.orphaned ? (
                        <>
                          {' · '}
                          <b
                            style={{ color: m3 ? 'var(--md-sys-color-warning)' : 'var(--yellow)' }}
                          >
                            {t('orphan')}
                          </b>
                        </>
                      ) : null}
                    </span>
                  </div>
                  <span className="sz">{sizeText(w.size_kb)}</span>
                  <span className="rs">
                    {w.orphaned || !w.run_state ? (
                      <span className="why">{t('no run')}</span>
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
                        {t('Open')}
                      </Button>
                    ) : null}
                    {OPEN_APPS.map((a) =>
                      m3 ? (
                        <IconButton
                          key={a.app}
                          icon={a.icon}
                          label={wid && !w.orphaned ? a.title : NO_RUN()}
                          disabled={!wid || w.orphaned || open.isPending}
                          onClick={() => open.mutate({ wid, app: a.app })}
                        />
                      ) : (
                        <Button
                          key={a.app}
                          className="sm"
                          disabled={!wid || w.orphaned || open.isPending}
                          title={wid && !w.orphaned ? a.title : NO_RUN()}
                          onClick={() => open.mutate({ wid, app: a.app })}
                        >
                          {a.label}
                        </Button>
                      ),
                    )}
                    {wid && !w.orphaned ? (
                      m3 ? (
                        <IconButton
                          icon="delete"
                          label={t('Delete')}
                          onClick={() => setDeleting(w)}
                        />
                      ) : (
                        <Button variant="danger" className="sm" onClick={() => setDeleting(w)}>
                          {t('Delete')}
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
        title={t('Clean up orphan worktrees · dry run')}
        actions={
          <>
            <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setDry(null)}>
              {t('Cancel')}
            </Button>
            <Button variant="danger" onClick={() => clean.mutate()} disabled={clean.isPending}>
              {t('Confirm deleting {n}', { n: dry?.would_remove.length ?? 0 })}
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          {t('Dry run: these')} {dry?.would_remove.length ?? 0}{' '}
          {t(
            'will be deleted (git worktree remove without --force; ones with uncommitted changes are kept). Branches are all kept.',
          )}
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
        title={t('Delete this workspace?')}
        actions={
          <>
            <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setDeleting(null)}>
              {t('Cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => deleting && remove.mutate({ wid: widOf(board, deleting), force })}
              disabled={remove.isPending}
            >
              {t('Delete')}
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
          {t(
            'The agent is stopped first and the cleanup script runs, then git worktree remove. The branch is deleted only when merged. Deleted means gone.',
          )}
        </div>
        <label
          className="chk"
          style={
            m3
              ? undefined
              : { display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginBottom: 6 }
          }
        >
          <Switch
            checked={force}
            onChange={setForce}
            label={t('Delete even if the branch is not merged (force)')}
          />
          {t('Delete even if the branch is not merged (force)')}
        </label>
      </Dialog>
    </>
  );
}
