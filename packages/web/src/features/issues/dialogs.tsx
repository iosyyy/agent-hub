'use client';

import { Button, Dialog, Select, TextArea, TextField, useSkin, useToast } from '@agent-hub/ui';
import type { Board, DocKind } from '@shared/types';
import { useState } from 'react';

import type { DocTarget } from '@/components/shell-context';
import { t } from '@/i18n';
import { createDoc, createProject, dispatchIssue } from '@/lib/api';
import { DOC_KIND, issueById, projectById, projectName } from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { titleText } from '@/views/bits';

import { ImageStrip, useImages } from './images';
import { RunFields, useRunFields } from './run-fields';

function Actions({
  onClose,
  label,
  onOk,
  busy,
  disabled,
  title,
}: {
  onClose: () => void;
  label: string;
  onOk: () => void;
  busy: boolean;
  disabled?: boolean;
  title?: string;
}) {
  const m3 = useSkin() === 'material3';
  return (
    <>
      <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
        {t('Cancel')}
      </Button>
      <Button variant="primary" onClick={onOk} disabled={busy || disabled} title={title}>
        {label}
      </Button>
    </>
  );
}

/** New requirement (sidebar +, ⌘K, inbox, "+ New requirement…" in pickers). */
export function ProjectDialog({
  open,
  onClose,
  fixture,
  then,
  prefill = '',
}: {
  open: boolean;
  onClose: () => void;
  fixture: boolean;
  then?: (id: string) => void;
  prefill?: string;
}) {
  const act = useAction(fixture);
  const toast = useToast();
  const [title, setTitle] = useState(prefill);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = async () => {
    if (!title.trim()) return toast.show(t('The name cannot be empty'), 'error');
    setBusy(true);
    const r = await act(
      () => createProject({ title: title.trim(), ...(key.trim() ? { key: key.trim() } : {}) }),
      { ok: t('Requirement created') },
    );
    setBusy(false);
    if (r) {
      onClose();
      then?.(r.project_id);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('New requirement')}
      actions={<Actions onClose={onClose} label={t('Create')} onOk={ok} busy={busy} />}
    >
      <div className="two">
        <TextField
          label={t('Name')}
          value={title}
          onChange={setTitle}
          placeholder={t('e.g. Catalog narrow-screen fix')}
        />
        <TextField
          label={t('Ticket key (optional)')}
          value={key}
          onChange={setKey}
          placeholder={t('e.g. ACME-2001')}
        />
      </div>
      <div className="hint">
        {t('Requirements you create are pinned by default.')}
        {then ? t('Once created, this task goes into it and is recorded as "pinned by hand".') : ''}
      </div>
    </Dialog>
  );
}

/** + Dispatch another: another run for the same issue. */
export function DispatchDialog({
  open,
  onClose,
  board,
  issueId,
  fixture,
}: {
  open: boolean;
  onClose: () => void;
  board: Board | undefined;
  issueId: string;
  fixture: boolean;
}) {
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
    if (images.uploading) return toast.show(t('Images are still uploading'), 'error');
    setBusy(true);
    const r = await act(
      () =>
        dispatchIssue(issueId, {
          ...v.body,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(images.paths.length ? { images: images.paths } : {}),
        }),
      {
        ok: (x) =>
          x.run.state === 'queued' ? t('Dispatched; queued for a free slot') : t('Dispatched'),
      },
    );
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
      title={t('Dispatch another')}
      className="newtask"
      actions={
        <Actions
          onClose={onClose}
          label={t('Dispatch')}
          onOk={ok}
          busy={busy}
          disabled={!caps?.dispatch}
          title={
            caps?.dispatch
              ? undefined
              : t('No repo or runner found on this machine; dispatching is not possible for now')
          }
        />
      }
    >
      <div className="hint" style={{ marginBottom: m3 ? 0 : 12 }}>
        {i ? titleText(i.title) : t('this task')}
        {i?.repo ? ` · ${i.repo}` : ''}
      </div>
      <div onPaste={images.onPaste} style={{ display: 'contents' }}>
        <RunFields run={run} board={board} />
        <TextArea
          label={t('More details (optional, added after the task description for the agent)')}
          value={note}
          onChange={setNote}
          rows={3}
          placeholder={t('What should it do differently this time')}
        />
        <ImageStrip images={images} />
      </div>
    </Dialog>
  );
}

/** + Link a doc (issue) / + Add (requirement): a local file path or pasted content, copied to the read-only port. */
export function DocDialog({
  open,
  onClose,
  board,
  target,
  fixture,
}: {
  open: boolean;
  onClose: () => void;
  board: Board | undefined;
  target: DocTarget;
  fixture: boolean;
}) {
  const act = useAction(fixture);
  const toast = useToast();
  const [title, setTitle] = useState(target.title ?? '');
  const [kind, setKind] = useState<DocKind>('design');
  const [path, setPath] = useState('');
  const [content, setContent] = useState('');
  const [format, setFormat] = useState<'html' | 'md'>('md');
  const [busy, setBusy] = useState(false);
  const owner = target.issue_id
    ? issueById(board, target.issue_id)?.title
    : target.project_id
      ? projectName(projectById(board, target.project_id))
      : '';
  const port = board?.capabilities?.content_port ?? 18801;
  const ok = async () => {
    if (!title.trim()) return toast.show(t('The title cannot be empty'), 'error');
    if (!path.trim() && !content.trim())
      return toast.show(t('Give a local file path, or paste the content'), 'error');
    setBusy(true);
    const body = {
      title: title.trim(),
      kind,
      ...(target.issue_id ? { issue_id: target.issue_id } : {}),
      ...(target.project_id ? { project_id: target.project_id } : {}),
      ...(path.trim() ? { path: path.trim() } : { content, format }),
    };
    const r = await act(() => createDoc(body), { ok: t('Doc linked') });
    setBusy(false);
    if (r) onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={target.issue_id ? t('Link a doc to the task') : t('Add a doc to the requirement')}
      actions={<Actions onClose={onClose} label={t('Link')} onOk={ok} busy={busy} />}
    >
      {owner ? <div className="hint">{owner}</div> : null}
      <TextField
        label={t('Title')}
        value={title}
        onChange={setTitle}
        placeholder={t('e.g. Catalog card on two lines at narrow width')}
      />
      <div className="two">
        <Select
          label={t('Type')}
          value={kind}
          onChange={(v) => setKind(v as DocKind)}
          options={(['design', 'spec', 'report', 'note'] as const).map((k) => ({
            value: k,
            label: DOC_KIND[k]!,
          }))}
        />
        <TextField
          label={t('Local file (absolute path, .html or .md)')}
          value={path}
          onChange={setPath}
          placeholder={t('/Users/you/…/index.html')}
        />
      </div>
      <TextArea
        label={t('Or paste the content')}
        value={content}
        onChange={setContent}
        rows={4}
        placeholder={t('Markdown or HTML')}
      />
      <Select
        label={t('Content format')}
        value={format}
        onChange={(v) => setFormat(v as 'html' | 'md')}
        options={[
          { value: 'md', label: 'Markdown' },
          { value: 'html', label: 'HTML' },
        ]}
        disabled={!!path.trim()}
      />
      <div className="hint">
        {t('The file is copied into Agent Hub and shown through the read-only port')} {port}{' '}
        {t('; .md becomes a web page. If the original changes later, link it again.')}
      </div>
    </Dialog>
  );
}
