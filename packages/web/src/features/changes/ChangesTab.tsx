'use client';

import { Button, Dialog, Icon, TextArea, useSkin, useToast } from '@agent-hub/ui';
import { Segmented } from '@agent-hub/ui/components/Segmented';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, type KeyboardEvent, useMemo, useState } from 'react';

import { t } from '@/i18n';

import { CopyDialog, Note } from '../workspace-tabs/bits';
import { errMsg } from '../workspace-tabs/http';
import type { WorkspaceTabProps } from '../workspace-tabs/registry';
import type { DiffFile, DiffLine, FileDiff, ReviewComment } from '../workspace-tabs/types';
import { useWorkspace } from '../workspace-tabs/workspace';
import {
  type Anchor,
  anchorKey,
  anchorOf,
  baseName,
  buildTree,
  commentsByAnchor,
  initialFile,
  splitRows,
  totals,
  unsent,
} from './diff';
import { useCommentActions, useComments, useDiffFiles, useFileDiff, wsKey } from './queries';

const SPLIT_KEY = 'agent-hub.diff-split';

function readSplit(): boolean {
  try {
    return localStorage.getItem(SPLIT_KEY) === '1';
  } catch {
    return false;
  }
}

function StatusBox({ status }: { status: string }) {
  return <span className={`ft-st ${status}`}>{status}</span>;
}

function Counts({ adds, dels }: { adds: number | null; dels: number }) {
  return (
    <span className="ct">
      <span className="n-add">+{adds ?? '?'}</span> <span className="n-del">−{dels}</span>
    </span>
  );
}

function FileTree({
  files,
  selected,
  onSelect,
  pending,
}: {
  files: DiffFile[];
  selected: string;
  onSelect: (p: string) => void;
  pending: Map<string, number>;
}) {
  const m3 = useSkin() === 'material3';
  return (
    <nav className="ftree" aria-label={t('Changed files')}>
      {buildTree(files).map((g) => (
        <Fragment key={g.dir || '.'}>
          {g.dir ? (
            <div className="ft-dir">
              {m3 ? <Icon name="folder_open" /> : '▾ '}
              {g.dir}
            </div>
          ) : null}
          {g.files.map((f) => {
            const n = pending.get(f.path) ?? 0;
            return (
              <button
                key={f.path}
                type="button"
                className={f.path === selected ? 'ft-file on' : 'ft-file'}
                aria-current={f.path === selected ? 'true' : undefined}
                title={f.old_path ? `${f.old_path} → ${f.path}` : f.path}
                onClick={() => onSelect(f.path)}
              >
                <StatusBox status={f.status} />
                <span className="nm">{baseName(f.path)}</span>
                {n ? (
                  <span className="ft-c" title={t('{n} review comments', { n })}>
                    {m3 ? <Icon name="chat_bubble" /> : '💬'}
                    {n}
                  </span>
                ) : null}
                {f.binary ? (
                  <span className="ct">{t('binary')}</span>
                ) : (
                  <Counts adds={f.adds} dels={f.dels} />
                )}
                {m3 ? <md-ripple /> : null}
              </button>
            );
          })}
        </Fragment>
      ))}
    </nav>
  );
}

function CommentView({
  c,
  onDelete,
  busy,
}: {
  c: ReviewComment;
  onDelete: () => void;
  busy: boolean;
}) {
  return (
    <div className={c.sent ? 'cmt sent' : 'cmt'}>
      <div className="who">
        {t('You · line {line}', { line: c.line })}
        {c.side === 'old' ? t(' (old version)') : ''} · {c.sent ? t('sent') : t('not sent')}
        <span className="grow" />
        {c.sent ? null : (
          <Button variant="text" onClick={onDelete} disabled={busy}>
            {t('Delete')}
          </Button>
        )}
      </div>
      <div>{c.text}</div>
    </div>
  );
}

function CommentBox({
  anchor,
  onCancel,
  onSave,
  saving,
}: {
  anchor: Anchor;
  onCancel: () => void;
  onSave: (text: string) => void;
  saving: boolean;
}) {
  const m3 = useSkin() === 'material3';
  const [text, setText] = useState('');
  const where = t('Line {line}{v1}', {
    line: anchor.line,
    v1: anchor.side === 'old' ? t(' (old version)') : '',
  });
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onCancel();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) {
      e.preventDefault();
      onSave(text);
    }
  };
  return (
    <div className="cbox" onKeyDown={onKey}>
      {m3 ? (
        <TextArea
          value={text}
          onChange={setText}
          rows={3}
          label={t('Comment on {where}', { where })}
          placeholder={t('This line is included when it is sent to the agent')}
        />
      ) : (
        <TextArea
          value={text}
          onChange={setText}
          ariaLabel={t('Review comment')}
          placeholder={t(
            'Comment on {where} (this line is included when it is sent to the agent)',
            { where },
          )}
        />
      )}
      <div className="btnrow">
        <Button variant={m3 ? 'text' : 'secondary'} onClick={onCancel}>
          {t('Cancel')}
        </Button>
        <Button variant="primary" onClick={() => onSave(text)} disabled={saving || !text.trim()}>
          {t('Save comment')}
        </Button>
      </div>
    </div>
  );
}

type RowsProps = {
  diff: FileDiff;
  split: boolean;
  open: Anchor | null;
  onOpen: (a: Anchor) => void;
  thread: (a: Anchor) => React.ReactNode;
};

/** Props for the one clickable line number of a row: opens the comment box for that line. */
function lnProps(l: DiffLine | null, onOpen: (a: Anchor) => void) {
  const a = l ? anchorOf(l) : null;
  if (!a) return {};
  const label = t('Write a review comment on {v0}line {line}', {
    v0: a.side === 'old' ? t('old version ') : '',
    line: a.line,
  });
  return {
    role: 'button',
    tabIndex: 0,
    title: label,
    'aria-label': label,
    onClick: () => onOpen(a),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onOpen(a);
      }
    },
  };
}

/** Lines drawn at most before the rest of a file's diff is folded behind Show anyway. */
export const FOLD_LINES = 2000;

/** The first `limit` lines of the hunks (cut inside a hunk when needed) and how many were left out. */
export function foldHunks(
  hunks: FileDiff['hunks'],
  limit: number,
): { hunks: FileDiff['hunks']; hidden: number } {
  let left = limit;
  let hidden = 0;
  const out: FileDiff['hunks'] = [];
  for (const h of hunks) {
    if (left <= 0) {
      hidden += h.lines.length;
      continue;
    }
    if (h.lines.length <= left) {
      out.push(h);
      left -= h.lines.length;
    } else {
      out.push({ ...h, lines: h.lines.slice(0, left) });
      hidden += h.lines.length - left;
      left = 0;
    }
  }
  return { hunks: out, hidden };
}

function UnifiedRows({ diff, open, onOpen, thread }: RowsProps) {
  return (
    <table className="dtab">
      <tbody>
        {diff.hunks.map((h, hi) => (
          <Fragment key={hi}>
            <tr className="hunk">
              <td colSpan={4}>{h.header}</td>
            </tr>
            {h.lines.map((l, li) => {
              const a = anchorOf(l);
              const sel = !!a && !!open && anchorKey(a) === anchorKey(open);
              const cls = (l.t === '+' ? 'add' : l.t === '-' ? 'del' : 'eq') + (sel ? ' sel' : '');
              return (
                <Fragment key={li}>
                  <tr className={cls}>
                    <td className="ln" {...(l.b === null ? lnProps(l, onOpen) : {})}>
                      {l.a ?? ''}
                    </td>
                    <td className="ln" {...(l.b !== null ? lnProps(l, onOpen) : {})}>
                      {l.b ?? ''}
                    </td>
                    <td className="mk">{l.t === ' ' ? '' : l.t}</td>
                    <td className="code">{l.text}</td>
                  </tr>
                  {a ? thread(a) : null}
                </Fragment>
              );
            })}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

function SplitRowsTable({ diff, open, onOpen, thread }: RowsProps) {
  return (
    <table className="dtab split">
      <tbody>
        {diff.hunks.map((h, hi) => (
          <Fragment key={hi}>
            <tr className="hunk">
              <td colSpan={4}>{h.header}</td>
            </tr>
            {splitRows(h).map((r, ri) => {
              const ra = r.right ? anchorOf(r.right) : null;
              const la = r.left ? anchorOf(r.left) : null;
              const sel =
                !!open &&
                ((ra && anchorKey(ra) === anchorKey(open)) ||
                  (la && anchorKey(la) === anchorKey(open)));
              const lc = r.left ? (r.left.t === '-' ? 'del' : '') : 'e';
              const rc = r.right ? (r.right.t === '+' ? 'add' : '') : 'e';
              // a context line is one row with the same anchor on both sides: show its thread once
              const anchors = [ra, la && r.left !== r.right ? la : null].filter(
                (x): x is Anchor => !!x,
              );
              return (
                <Fragment key={ri}>
                  <tr className={sel ? 'sel' : undefined}>
                    <td
                      className={lc === 'e' ? 'ln e' : 'ln'}
                      {...(r.left?.t === '-' ? lnProps(r.left, onOpen) : {})}
                    >
                      {r.left?.a ?? ''}
                    </td>
                    <td className={`code ${lc}`.trim()}>{r.left?.text ?? ''}</td>
                    <td className={rc === 'e' ? 'ln e' : 'ln'} {...lnProps(r.right, onOpen)}>
                      {r.right?.b ?? ''}
                    </td>
                    <td className={`code ${rc}`.trim()}>{r.right?.text ?? ''}</td>
                  </tr>
                  {anchors.map((a) => (
                    <Fragment key={anchorKey(a)}>{thread(a)}</Fragment>
                  ))}
                </Fragment>
              );
            })}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

function FileView({
  wid,
  file,
  split,
  comments,
}: {
  wid: string;
  file: DiffFile;
  split: boolean;
  comments: ReviewComment[];
}) {
  const toast = useToast();
  const diff = useFileDiff(wid, file.path);
  const { add, remove } = useCommentActions(wid);
  const [open, setOpen] = useState<Anchor | null>(null);
  const [showAll, setShowAll] = useState(false);
  const byAnchor = useMemo(() => commentsByAnchor(comments, file.path), [comments, file.path]);
  const thread = (a: Anchor) => {
    const list = byAnchor.get(anchorKey(a)) ?? [];
    const editing = !!open && anchorKey(open) === anchorKey(a);
    if (!list.length && !editing) return null;
    return (
      <tr className="dcom">
        <td colSpan={4}>
          {list.map((c) => (
            <CommentView
              key={c.id}
              c={c}
              busy={remove.isPending}
              onDelete={() =>
                remove.mutate(c.id, { onError: (e) => toast.show(errMsg(e), 'error') })
              }
            />
          ))}
          {editing ? (
            <CommentBox
              key={anchorKey(a)}
              anchor={a}
              saving={add.isPending}
              onCancel={() => setOpen(null)}
              onSave={(text) =>
                add.mutate(
                  { path: file.path, line: a.line, side: a.side, text },
                  {
                    onSuccess: () => setOpen(null),
                    onError: (e) => toast.show(errMsg(e), 'error'),
                  },
                )
              }
            />
          ) : null}
        </td>
      </tr>
    );
  };
  let body: React.ReactNode;
  if (diff.isLoading) body = <Note>{t("Reading this file's changes…")}</Note>;
  else if (diff.error)
    body = (
      <Note error>
        {t("Cannot read this file's changes: ")}
        {errMsg(diff.error)}
      </Note>
    );
  else if (diff.data?.binary) body = <Note>{t('Binary file; content not shown.')}</Note>;
  else if (diff.data?.too_large)
    body = <Note>{t('File too large (over 2 MB or 20,000 lines); not shown here.')}</Note>;
  else if (diff.data && !diff.data.hunks.length)
    body = (
      <Note>
        {t('This file has no text changes (maybe only permissions changed, or it is empty).')}
      </Note>
    );
  else if (diff.data) {
    const fold = showAll
      ? { hunks: diff.data.hunks, hidden: 0 }
      : foldHunks(diff.data.hunks, FOLD_LINES);
    const props = {
      diff: { ...diff.data, hunks: fold.hunks },
      split,
      open,
      onOpen: setOpen,
      thread,
    };
    body = (
      <>
        <div className="dscroll">
          {split ? <SplitRowsTable {...props} /> : <UnifiedRows {...props} />}
        </div>
        {fold.hidden ? (
          <Note>
            {t('{n} more lines not shown (drawing too many at once is slow).', { n: fold.hidden })}{' '}
            <Button variant="text" onClick={() => setShowAll(true)}>
              {t('Show anyway')}
            </Button>
          </Note>
        ) : null}
      </>
    );
  }
  return (
    <div className="dfile">
      <div className="dfile-h">
        <StatusBox status={file.status} />
        <span className="p" title={file.path}>
          {file.old_path ? `${file.old_path} → ` : ''}
          {file.path}
        </span>
        {file.binary ? null : (
          <>
            <span className="n-add">+{file.adds ?? '?'}</span>
            <span className="n-del">−{file.dels}</span>
          </>
        )}
      </div>
      {body}
    </div>
  );
}

/** Changes: the workspace's diff against its target branch, line comments, and "Send review" (docs/api-v3.md § G). */
export function ChangesTab({ workspaceId: wid }: WorkspaceTabProps) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const { workspace } = useWorkspace(wid);
  const files = useDiffFiles(wid);
  const comments = useComments(wid);
  const { send } = useCommentActions(wid);
  const [split, setSplitState] = useState(readSplit);
  const [picked, setPicked] = useState('');
  const [sendOpen, setSendOpen] = useState(false);
  const [extra, setExtra] = useState('');
  const [copy, setCopy] = useState('');
  const list = files.data?.files ?? [];
  const all = useMemo(() => comments.data ?? [], [comments.data]);
  const pendingCount = unsent(all).length;
  const pendingByFile = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of unsent(all)) m.set(c.path, (m.get(c.path) ?? 0) + 1);
    return m;
  }, [all]);
  // the first file is chosen once (the first with unsent comments); sending them must not make the view jump
  if (!picked && list.length && comments.data) setPicked(initialFile(list, all));
  const selected = list.some((f) => f.path === picked) ? picked : initialFile(list, all);
  const file = list.find((f) => f.path === selected);
  const tv = totals(list);
  const setSplit = (v: boolean) => {
    setSplitState(v);
    try {
      localStorage.setItem(SPLIT_KEY, v ? '1' : '0');
    } catch {
      /* private mode */
    }
  };
  const refresh = () => qc.invalidateQueries({ queryKey: wsKey(wid) });
  const isRun = !!workspace?.run;
  const doSend = () =>
    send.mutate(extra, {
      onSuccess: (r) => {
        setSendOpen(false);
        setExtra('');
        if (r.via === 'run')
          toast.show(t('Sent to the agent ({sent} comments)', { sent: r.sent }), 'ok');
        else setCopy(r.text);
      },
      onError: (e) => toast.show(errMsg(e), 'error'),
    });

  if (files.isLoading) return <Note>{t('Reading the changes…')}</Note>;
  if (files.error)
    return (
      <Note error>
        {t('Cannot read the changes: ')}
        {errMsg(files.error)}
      </Note>
    );
  const base = files.data?.base_ref || files.data?.base || t('Target branch');
  return (
    <div className="chg">
      <div className="tbar">
        <span className="m">
          {t('Compared with')} <b className="mono">{base}</b> · {list.length} {t('files')}{' '}
          <span className="n-add">+{tv.adds}</span> <span className="n-del">−{tv.dels}</span>{' '}
          {t('· click a line number to comment')}
        </span>
        <span className="grow" />
        <Segmented
          label={t('Display')}
          small
          value={split ? 's' : 'u'}
          onChange={(v) => setSplit(v === 's')}
          items={[
            { id: 'u', label: t('Unified') },
            { id: 's', label: t('Split') },
          ]}
        />
        <Button icon="refresh" onClick={refresh}>
          {t('Refresh')}
        </Button>
        <Button
          variant="primary"
          icon="send"
          disabled={!pendingCount}
          title={pendingCount ? undefined : t('No unsent review comments yet')}
          onClick={() => setSendOpen(true)}
        >
          {pendingCount ? t('Send review ({pendingCount})', { pendingCount }) : t('Send review')}
        </Button>
      </div>
      {list.length ? (
        <div className="chg-main">
          <FileTree files={list} selected={selected} onSelect={setPicked} pending={pendingByFile} />
          <div>
            {file ? (
              <FileView key={file.path} wid={wid} file={file} split={split} comments={all} />
            ) : null}
          </div>
        </div>
      ) : (
        <Note>
          {t('Against')} {base}
          {t(': no changes.')}
        </Note>
      )}
      <Dialog
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        title={t('Send review comments')}
        actions={
          <>
            <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setSendOpen(false)}>
              {t('Cancel')}
            </Button>
            <Button variant="primary" onClick={doSend} disabled={send.isPending}>
              {isRun ? t('Send to the agent') : t('Make text')}
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          {pendingCount}{' '}
          {t(
            ' unsent comments are combined into one "code review" message (file:line + the quoted line + the comment), ',
          )}
          {isRun
            ? t("sent to this run's agent, which continues in the same worktree.")
            : t('This was not dispatched by Agent Hub; text is made for you to copy to Claude.')}
        </div>
        <TextArea
          value={extra}
          onChange={setExtra}
          label={t('More details (optional)')}
          placeholder={t('e.g. run tests/test_writes.py after the change')}
        />
      </Dialog>
      <CopyDialog
        open={!!copy}
        onClose={() => setCopy('')}
        title={t('Copy to Claude')}
        hint={t(
          'This was not dispatched by Agent Hub, so the board cannot send the message for you. Copy the text below and paste it into Claude. The comments are marked as sent.',
        )}
        text={copy}
      />
    </div>
  );
}
