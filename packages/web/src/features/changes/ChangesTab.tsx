'use client';

import { Button, Dialog, Icon, TextArea, useSkin, useToast } from '@agent-hub/ui';
import { Segmented } from '@agent-hub/ui/components/Segmented';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, type KeyboardEvent, useMemo, useState } from 'react';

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
    <nav className="ftree" aria-label="改动的文件">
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
                  <span className="ft-c" title={`${n} 条评审意见`}>
                    {m3 ? <Icon name="chat_bubble" /> : '💬'}
                    {n}
                  </span>
                ) : null}
                {f.binary ? (
                  <span className="ct">二进制</span>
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
        你 · 第 {c.line} 行{c.side === 'old' ? '（旧版本）' : ''} · {c.sent ? '已发送' : '未发送'}
        <span className="grow" />
        {c.sent ? null : (
          <Button variant="text" onClick={onDelete} disabled={busy}>
            删除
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
  const where = `第 ${anchor.line} 行${anchor.side === 'old' ? '（旧版本）' : ''}`;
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
          label={`对${where}的意见`}
          placeholder="发给 agent 时会带上这一行"
        />
      ) : (
        <TextArea
          value={text}
          onChange={setText}
          ariaLabel="评审意见"
          placeholder={`对${where}的意见（发给 agent 时会带上这一行）`}
        />
      )}
      <div className="btnrow">
        <Button variant={m3 ? 'text' : 'secondary'} onClick={onCancel}>
          取消
        </Button>
        <Button variant="primary" onClick={() => onSave(text)} disabled={saving || !text.trim()}>
          保存评论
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
  const label = `在${a.side === 'old' ? '旧版本' : ''}第 ${a.line} 行写评审意见`;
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

/** Lines drawn at most before the rest of a file's diff is folded behind 仍要显示. */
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
  if (diff.isLoading) body = <Note>正在读取这个文件的改动…</Note>;
  else if (diff.error) body = <Note error>读不到这个文件的改动：{errMsg(diff.error)}</Note>;
  else if (diff.data?.binary) body = <Note>二进制文件，不显示内容。</Note>;
  else if (diff.data?.too_large)
    body = <Note>文件太大（超过 2 MB 或 2 万行），不在这里显示。</Note>;
  else if (diff.data && !diff.data.hunks.length)
    body = <Note>这个文件没有文字改动（可能只改了权限或是空文件）。</Note>;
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
            还有 {fold.hidden} 行没显示（一次画太多会卡）。{' '}
            <Button variant="text" onClick={() => setShowAll(true)}>
              仍要显示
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

/** 改动: the workspace's diff against its target branch, line comments, and "发送评审" (docs/api-v3.md § G). */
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
  const t = totals(list);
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
        if (r.via === 'run') toast.show(`已发给 agent（${r.sent} 条意见）`, 'ok');
        else setCopy(r.text);
      },
      onError: (e) => toast.show(errMsg(e), 'error'),
    });

  if (files.isLoading) return <Note>正在读取改动…</Note>;
  if (files.error) return <Note error>读不到改动：{errMsg(files.error)}</Note>;
  const base = files.data?.base_ref || files.data?.base || '目标分支';
  return (
    <div className="chg">
      <div className="tbar">
        <span className="m">
          对比 <b className="mono">{base}</b> · {list.length} 个文件{' '}
          <span className="n-add">+{t.adds}</span> <span className="n-del">−{t.dels}</span> ·
          点行号写评审意见
        </span>
        <span className="grow" />
        <Segmented
          label="显示方式"
          small
          value={split ? 's' : 'u'}
          onChange={(v) => setSplit(v === 's')}
          items={[
            { id: 'u', label: '统一' },
            { id: 's', label: '并排' },
          ]}
        />
        <Button icon="refresh" onClick={refresh}>
          刷新
        </Button>
        <Button
          variant="primary"
          icon="send"
          disabled={!pendingCount}
          title={pendingCount ? undefined : '还没有没发出的评审意见'}
          onClick={() => setSendOpen(true)}
        >
          {pendingCount ? `发送评审（${pendingCount} 条）` : '发送评审'}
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
        <Note>和 {base} 相比没有改动。</Note>
      )}
      <Dialog
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        title="发送评审意见"
        actions={
          <>
            <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setSendOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={doSend} disabled={send.isPending}>
              {isRun ? '发给 agent' : '生成文字'}
            </Button>
          </>
        }
      >
        <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
          {pendingCount} 条还没发的意见会合成一条“代码评审意见”（文件:行号 + 引用那一行 + 意见），
          {isRun
            ? '发给这次运行的 agent，它在同一个 worktree 里接着改。'
            : '这不是 Agent Hub 派发的执行，会生成文字让你复制给 Claude。'}
        </div>
        <TextArea
          value={extra}
          onChange={setExtra}
          label="补充说明（可不填）"
          placeholder="比如：改完跑一遍 tests/test_writes.py"
        />
      </Dialog>
      <CopyDialog
        open={!!copy}
        onClose={() => setCopy('')}
        title="复制给 Claude"
        hint="这不是 Agent Hub 派发的执行，看板不能替你发消息。复制下面的文字，粘贴到 Claude 里。意见已标为“已发送”。"
        text={copy}
      />
    </div>
  );
}
