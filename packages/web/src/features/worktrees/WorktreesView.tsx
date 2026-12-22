'use client';

import '../workspace-tabs/styles';
import './worktrees.css';

import { Button, Chip, ChipSet, Menu, useToast } from '@agent-hub/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { StatStrip } from '@/components/StatStrip';
import { t, tn } from '@/i18n';

import { Note } from '../workspace-tabs/bits';
import { enc, errMsg, getJson, post } from '../workspace-tabs/http';
import { CleanupDialog } from './CleanupDialog';
import { IdleCard } from './IdleCard';
import type { CleanupReply, WorktreeList, WorktreeRow } from './types';
import {
  type Age,
  byAge,
  cleanupResult,
  type Filter,
  filterLabel,
  FILTERS,
  inBatches,
  OPEN_APPS,
  rowSize,
  shown,
  type Sort,
  splitPath,
  STATE_TONE,
  stateHint,
  stateLabel,
  summary,
  totalSize,
  usedText,
  whoText,
} from './worktrees';

const KEY = ['worktrees'];
const POLL_MS = 1500;

/**
 * /worktrees: every linked git worktree of the repos the hub knows, whoever made it, with its maker, task, size and
 * state. Clean-up is always a dry run first; nothing is removed before the confirm (docs/api-v3.md § I).
 */
export function WorktreesView() {
  const toast = useToast();
  const qc = useQueryClient();
  const router = useRouter();
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => getJson<WorktreeList>('/api/v2/worktrees'),
    retry: false,
    // a scan or the size workers are still going: ask again until they are done
    refetchInterval: (query) =>
      query.state.data?.scanning || query.state.data?.sizes_pending ? POLL_MS : false,
  });
  const rows = q.data?.worktrees ?? [];
  const sum = summary(rows);
  const [filter, setFilter] = useState<Filter>('all');
  const [age, setAge] = useState<Age | null>(null);
  const [sort, setSort] = useState<Sort>('state');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [dry, setDry] = useState<CleanupReply | null>(null);
  /** How far a clean-up (dry or real) is, for more than one batch. */
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const fail = (e: unknown) => toast.show(errMsg(e), 'error');
  const selected = rows.filter((w) => picked.has(w.path)).map((w) => w.path);

  const refresh = useMutation({
    mutationFn: () => getJson<WorktreeList>('/api/v2/worktrees?refresh=1'),
    onSuccess: (r) => qc.setQueryData(KEY, r),
    onError: fail,
  });
  const send = (paths: string[], how: { dry_run: boolean; confirm?: boolean }) => {
    setProgress({ done: 0, of: paths.length });
    return inBatches(
      paths,
      (some) => post<CleanupReply>('/api/v2/worktrees/cleanup', { paths: some, ...how }),
      (done) => setProgress({ done, of: paths.length }),
    );
  };
  const preview = useMutation({
    mutationFn: (paths: string[]) =>
      send(paths, { dry_run: true }),
    onSuccess: setDry,
    onSettled: () => setProgress(null),
    onError: fail,
  });
  const clean = useMutation({
    mutationFn: (paths: string[]) =>
      send(paths, { dry_run: false, confirm: true }),
    onSuccess: (r) => {
      setDry(null);
      setPicked(new Set());
      toast.show(cleanupResult(r), r.skipped.length ? 'info' : 'ok');
    },
    // also after a failure half-way: the batches before it are gone
    onSettled: () => {
      setProgress(null);
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: fail,
  });
  const open = useMutation({
    mutationFn: (v: { path: string; app: string }) =>
      post<{ opened: string; dir: string }>('/api/v2/worktrees/open', v),
    onSuccess: (r) => toast.show(t('Opened {dir}', { dir: r.dir }), 'ok'),
    onError: fail,
  });
  const toggle = (path: string) =>
    setPicked((old) => {
      const next = new Set(old);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const scanning = !!q.data?.scanning || refresh.isPending;
  const list = shown(rows, filter, age, sort);
  const able = list.filter((w) => w.state === 'cleanable').map((w) => w.path);
  const all = able.length > 0 && able.every((p) => picked.has(p));
  const some = able.some((p) => picked.has(p));

  return (
    <div className="wt">
      <div className="wt-head">
        <h1>Worktree</h1>
        {scanning ? (
          <span className="wt-sum" role="status">
            {t('Scanning…')}
          </span>
        ) : null}
        {preview.isPending ? (
          <span className="wt-sum" role="status">
            {t('Checking…')} {progress ? `${progress.done}/${progress.of}` : ''}
          </span>
        ) : null}
        <span className="wt-grow" />
        <Button icon="refresh" onClick={() => refresh.mutate()} disabled={scanning}>
          {t('Refresh')}
        </Button>
        <Button
          variant="primary"
          onClick={() => preview.mutate(selected)}
          disabled={!selected.length || preview.isPending}
          title={t('Shows a dry run first')}
        >
          {t('Clean up selected…')}
        </Button>
      </div>
      {q.data ? (
        <StatStrip
          items={[
            {
              label: t('Can clean up'),
              value: totalSize(sum.cleanableKb, sum.partial),
              tone: 'good',
              sub: tn(sum.filters.cleanable, '{n} worktree', '{n} worktrees'),
            },
            {
              label: t('Unused for 30 days'),
              value: totalSize(sum.idleKb, sum.partial),
              sub: tn(sum.filters.idle, '{n} worktree', '{n} worktrees'),
            },
            {
              label: t('Total'),
              value: totalSize(sum.kb, sum.partial),
              sub: tn(sum.count, '{n} worktree', '{n} worktrees'),
            },
            {
              label: t('Has uncommitted changes'),
              value: String(sum.filters.dirty),
              sub: t('Never cleaned up'),
            },
          ]}
        />
      ) : null}
      {rows.length ? (
        <IdleCard
          rows={byAge(rows)}
          age={age}
          busy={preview.isPending}
          partial={sum.partial}
          onAge={setAge}
          onClean={(paths) => preview.mutate(paths)}
        />
      ) : null}
      <div className="wt-chips" role="group" aria-label={t('Filter')}>
        <ChipSet label={t('Filter')}>
          {FILTERS.map((f) => (
            <Chip
              key={f}
              label={`${filterLabel(f)} ${sum.filters[f]}`}
              selected={filter === f}
              onClick={() => setFilter(f)}
            />
          ))}
        </ChipSet>
      </div>
      {q.error ? (
        <Note error>
          {t("Couldn't load worktrees: ")}
          {errMsg(q.error)}
        </Note>
      ) : null}
      {q.data?.error ? (
        <Note error>
          {t('Scan problem: ')}
          {q.data.error}
        </Note>
      ) : null}
      {q.isLoading || (scanning && !rows.length) ? <Note>{t('Scanning worktrees…')}</Note> : null}
      {q.data && !scanning && !rows.length ? <Note>{t('No worktrees yet')}</Note> : null}
      {rows.length && !list.length ? <Note>{t('Nothing here')}</Note> : null}
      {list.length ? (
        <div className="wt-table" role="table" aria-label="Worktree">
          <div className="wt-row hd" role="row">
            <span className="wt-pick" role="columnheader">
              <input
                type="checkbox"
                checked={all}
                ref={(el) => {
                  if (el) el.indeterminate = some && !all;
                }}
                disabled={!able.length}
                onChange={() =>
                  setPicked((old) => {
                    const next = new Set(old);
                    for (const p of able) if (all) next.delete(p);
                      else next.add(p);
                    return next;
                  })
                }
                aria-label={t('Select all that can be cleaned up ({n})', { n: able.length })}
                title={t('Select all that can be cleaned up ({n})', { n: able.length })}
              />
            </span>
            <span role="columnheader">{t('Path')}</span>
            <span role="columnheader">{t('Made by · Task')}</span>
            {(['used', 'size'] as const).map((k) => (
              <span role="columnheader" aria-sort={sort === k ? 'descending' : 'none'} key={k}>
                <button
                  type="button"
                  className={sort === k ? 'wt-sort on' : 'wt-sort'}
                  onClick={() => setSort(sort === k ? 'state' : k)}
                >
                  {k === 'used' ? t('Last used') : t('Size')} {sort === k ? '↓' : ''}
                </button>
              </span>
            ))}
            <span role="columnheader">{t('Status')}</span>
            <span role="columnheader" />
          </div>
          {list.map((w, n) => (
            <Row
              key={w.path}
              w={w}
              anchor={`wt-open-${n}`}
              picked={picked.has(w.path)}
              onPick={() => toggle(w.path)}
              menuOpen={menuFor === w.path}
              onMenu={(on) => setMenuFor(on ? w.path : null)}
              onOpen={(app) => open.mutate({ path: w.path, app })}
              onWorkspace={() => router.push(`/worktrees/view?wid=${enc(w.wid ?? '')}`)}
              onClean={() => preview.mutate([w.path])}
              busy={preview.isPending}
            />
          ))}
        </div>
      ) : null}
      <CleanupDialog
        dry={dry}
        busy={clean.isPending}
        progress={clean.isPending ? progress : null}
        onClose={() => setDry(null)}
        onConfirm={(paths) => clean.mutate(paths)}
      />
    </div>
  );
}

function Row({
  w,
  anchor,
  picked,
  onPick,
  menuOpen,
  onMenu,
  onOpen,
  onWorkspace,
  onClean,
  busy,
}: {
  w: WorktreeRow;
  anchor: string;
  picked: boolean;
  onPick: () => void;
  menuOpen: boolean;
  onMenu: (on: boolean) => void;
  onOpen: (app: string) => void;
  onWorkspace: () => void;
  onClean: () => void;
  busy: boolean;
}) {
  const [head, tail] = splitPath(w.short);
  const items = [
    ...(w.wid
      ? [{ id: 'workspace', label: t('Workspace'), icon: 'web_asset', onSelect: onWorkspace }]
      : []),
    ...OPEN_APPS.map((a) => ({
      id: a.app,
      label: a.label,
      icon: a.icon,
      onSelect: () => onOpen(a.app),
    })),
  ];
  return (
    <div className={picked ? 'wt-row on' : 'wt-row'} role="row">
      <span className="wt-pick" role="cell">
        <input
          type="checkbox"
          checked={picked}
          onChange={onPick}
          aria-label={t('Select {path}', { path: w.short })}
        />
      </span>
      <span
        className="wt-path mono"
        role="cell"
        title={w.branch ? `${w.path}\n${w.branch}` : w.path}
      >
        <span className="h">{head}</span>
        <span className="t">{tail}</span>
      </span>
      <span className="wt-who" role="cell" title={w.task_title || undefined}>
        {whoText(w)}
      </span>
      <span className="wt-used" role="cell">
        {usedText(w)}
      </span>
      <b className="wt-size" role="cell">
        {rowSize(w)}
      </b>
      <span className={`wt-state ${STATE_TONE[w.state]}`} role="cell" title={stateHint(w)}>
        {stateLabel(w)}
      </span>
      <span className="wt-ops" role="cell">
        <span id={anchor} className="wt-open">
          <Button variant="text" onClick={() => onMenu(!menuOpen)}>
            {t('Open')}
          </Button>
          <Menu
            open={menuOpen}
            anchorId={anchor}
            items={items}
            onClose={() => onMenu(false)}
            label={t('Open {path}', { path: w.short })}
          />
        </span>
        {w.state === 'cleanable' ? (
          <>
            <i aria-hidden="true">·</i>
            <Button
              variant="text"
              onClick={onClean}
              disabled={busy}
              title={t('Shows a dry run first')}
            >
              {t('Clean up')}
            </Button>
          </>
        ) : null}
      </span>
    </div>
  );
}
