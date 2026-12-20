'use client';

import { Button, Dialog, Select, TextArea, TextField, useSkin, useToast } from '@agent-hub/ui';
import type { Board, DocKind } from '@shared/types';
import { useState } from 'react';

import type { DocTarget } from '@/components/shell-context';
import { createDoc, createProject, dispatchIssue } from '@/lib/api';
import { DOC_KIND, issueById, projectById, projectName } from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { titleText } from '@/views/bits';

import { ImageStrip, useImages } from './images';
import { RunFields, useRunFields } from './run-fields';

function Actions({ onClose, label, onOk, busy, disabled, title }: { onClose: () => void; label: string; onOk: () => void; busy: boolean; disabled?: boolean; title?: string }) {
  const m3 = useSkin() === 'material3';
  return (
    <>
      <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
        取消
      </Button>
      <Button variant="primary" onClick={onOk} disabled={busy || disabled} title={title}>
        {label}
      </Button>
    </>
  );
}

/** 新建需求 (sidebar ＋, ⌘K, inbox, "＋ 新建需求…" in pickers). */
export function ProjectDialog({ open, onClose, fixture, then, prefill = '' }: { open: boolean; onClose: () => void; fixture: boolean; then?: (id: string) => void; prefill?: string }) {
  const act = useAction(fixture);
  const toast = useToast();
  const [title, setTitle] = useState(prefill);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = async () => {
    if (!title.trim()) return toast.show('名称不能为空', 'error');
    setBusy(true);
    const r = await act(() => createProject({ title: title.trim(), ...(key.trim() ? { key: key.trim() } : {}) }), { ok: '已建需求' });
    setBusy(false);
    if (r) {
      onClose();
      then?.(r.project_id);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="新建需求" actions={<Actions onClose={onClose} label="创建" onOk={ok} busy={busy} />}>
      <div className="two">
        <TextField label="名称" value={title} onChange={setTitle} placeholder="例如：Catalog 窄屏修复" />
        <TextField label="单号（可选）" value={key} onChange={setKey} placeholder="例如：ACME-2001" />
      </div>
      <div className="hint">手动建的需求默认置顶。{then ? '建好后这个任务会放进去，并记成"手动固定"。' : ''}</div>
    </Dialog>
  );
}

/** ＋ 再派一个: another run for the same issue. */
export function DispatchDialog({ open, onClose, board, issueId, fixture }: { open: boolean; onClose: () => void; board: Board | undefined; issueId: string; fixture: boolean }) {
  const act = useAction(fixture);
  const toast = useToast();
  const caps = board?.capabilities;
  const run = useRunFields(caps, { todo: false });
  const images = useImages(fixture);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const i = issueById(board, issueId);
  const m3 = useSkin() === 'material3';
  const ok = async () => {
    const v = run.value();
    if ('error' in v) return toast.show(v.error, 'error');
    if (images.uploading) return toast.show('图片还在上传', 'error');
    setBusy(true);
    const r = await act(() => dispatchIssue(issueId, { ...v.body, ...(note.trim() ? { note: note.trim() } : {}), ...(images.paths.length ? { images: images.paths } : {}) }), {
      ok: (x) => (x.run.state === 'queued' ? '已派发，在排队等空档' : '已派发'),
    });
    setBusy(false);
    if (r) {
      setNote('');
      images.clear();
      onClose();
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="再派一个"
      className="newtask"
      actions={<Actions onClose={onClose} label="派发" onOk={ok} busy={busy} disabled={!caps?.dispatch} title={caps?.dispatch ? undefined : '本机找不到仓库或运行程序，暂时不能派发'} />}
    >
      <div className="hint" style={{ marginBottom: m3 ? 0 : 12 }}>
        {i ? titleText(i.title) : '这个任务'}
        {i?.repo ? ` · ${i.repo}` : ''}
      </div>
      <div onPaste={images.onPaste} style={{ display: 'contents' }}>
        <RunFields run={run} board={board} />
        <TextArea label="补充说明（可选，接在任务说明后面交给 agent）" value={note} onChange={setNote} rows={3} placeholder="这次要它做什么不一样的" />
        <ImageStrip images={images} />
      </div>
    </Dialog>
  );
}

/** ＋ 关联文档 (issue) / ＋ 添加 (requirement): a local file path or pasted content, copied to the read-only port. */
export function DocDialog({ open, onClose, board, target, fixture }: { open: boolean; onClose: () => void; board: Board | undefined; target: DocTarget; fixture: boolean }) {
  const act = useAction(fixture);
  const toast = useToast();
  const [title, setTitle] = useState(target.title ?? '');
  const [kind, setKind] = useState<DocKind>('design');
  const [path, setPath] = useState('');
  const [content, setContent] = useState('');
  const [format, setFormat] = useState<'html' | 'md'>('md');
  const [busy, setBusy] = useState(false);
  const owner = target.issue_id ? issueById(board, target.issue_id)?.title : target.project_id ? projectName(projectById(board, target.project_id)) : '';
  const port = board?.capabilities?.content_port ?? 18801;
  const ok = async () => {
    if (!title.trim()) return toast.show('标题不能为空', 'error');
    if (!path.trim() && !content.trim()) return toast.show('要给本机文件路径，或者贴上内容', 'error');
    setBusy(true);
    const body = {
      title: title.trim(),
      kind,
      ...(target.issue_id ? { issue_id: target.issue_id } : {}),
      ...(target.project_id ? { project_id: target.project_id } : {}),
      ...(path.trim() ? { path: path.trim() } : { content, format }),
    };
    const r = await act(() => createDoc(body), { ok: '已关联文档' });
    setBusy(false);
    if (r) onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} title={target.issue_id ? '关联文档到任务' : '给需求添加文档'} actions={<Actions onClose={onClose} label="关联" onOk={ok} busy={busy} />}>
      {owner ? <div className="hint">{owner}</div> : null}
      <TextField label="标题" value={title} onChange={setTitle} placeholder="例如：Catalog 卡片窄屏两行" />
      <div className="two">
        <Select label="类型" value={kind} onChange={(v) => setKind(v as DocKind)} options={(['design', 'spec', 'report', 'note'] as const).map((k) => ({ value: k, label: DOC_KIND[k]! }))} />
        <TextField label="本机文件（绝对路径，.html 或 .md）" value={path} onChange={setPath} placeholder="/Users/你/…/index.html" />
      </div>
      <TextArea label="或者直接贴内容" value={content} onChange={setContent} rows={4} placeholder="Markdown 或 HTML" />
      <Select label="内容格式" value={format} onChange={(v) => setFormat(v as 'html' | 'md')} options={[{ value: 'md', label: 'Markdown' }, { value: 'html', label: 'HTML' }]} disabled={!!path.trim()} />
      <div className="hint">文件会复制一份到 Agent Hub，用只读端口 {port} 显示；.md 会转成网页。原文件之后再改，要重新关联一次。</div>
    </Dialog>
  );
}
