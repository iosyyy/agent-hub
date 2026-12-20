'use client';

import { Button, TextArea, useSkin, useToast } from '@agent-hub/ui';
import type { Workspace } from '@shared/types';
import { useState } from 'react';

import { useShell } from '@/components/shell-context';
import { AttachButton, Thumbs, useImages } from '@/features/issues/images';
import { messageRun } from '@/lib/api';
import { useAction } from '@/lib/mutations';

/**
 * "发消息给 agent": continues a hub run's conversation in its worktree (POST /api/v2/runs/<id>/message, with images).
 * A Desktop / CLI / Codex conversation cannot be written to, so there the text is copied to the clipboard instead.
 */
export function Composer({ target, onClose }: { target: Workspace | null; onClose: () => void }) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const { fixture } = useShell();
  const act = useAction(fixture);
  const images = useImages(fixture);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const run = target?.run ?? null;
  const running = !!run && (run.state === 'running' || run.state === 'queued');
  const who = target ? [target.model, target.branch].filter(Boolean).join(' · ') : '';
  const send = async () => {
    if (!text.trim()) return toast.show('消息不能为空', 'error');
    if (!run) {
      try {
        await navigator.clipboard.writeText(text);
        toast.show('已复制到剪贴板，去 Claude 里粘贴', 'ok');
      } catch {
        toast.show('浏览器不让复制，手动选中复制吧', 'error');
      }
      return;
    }
    if (images.uploading) return toast.show('图片还在上传', 'error');
    setBusy(true);
    const r = await act(() => messageRun(run.id, { text: text.trim(), ...(images.paths.length ? { images: images.paths } : {}) }), { ok: '已发给 agent，它接着做' });
    setBusy(false);
    if (r) {
      setText('');
      images.clear();
      onClose();
    }
  };
  return (
    <div
      className="composer"
      onPaste={images.onPaste}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void send();
        }
      }}
    >
      <div className="to">
        {run ? `发给：${who}` : `${who || '这个对话'}不是 Agent Hub 派发的，只能复制到剪贴板`}
        {running ? '（还在跑，要等它停下才能发）' : ''}
      </div>
      {m3 ? (
        <TextArea value={text} onChange={setText} rows={2} placeholder="接着说…（⌘↵ 发送，可粘贴图片）" ariaLabel="发给 agent 的消息" />
      ) : (
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="接着说…（⌘↵ 发送，可粘贴图片）" aria-label="发给 agent 的消息" autoFocus />
      )}
      <Thumbs images={images} />
      <div className="act">
        {run ? <AttachButton images={images} hint="可直接粘贴截图" compact /> : null}
        <span className="grow" />
        <Button variant={m3 ? 'text' : 'secondary'} className="sm" onClick={onClose}>
          取消
        </Button>
        <Button variant="primary" className="sm" onClick={send} disabled={busy || running} title={running ? '它还在跑，等它停下再发' : undefined}>
          {run ? '发送' : '复制'}
        </Button>
      </div>
    </div>
  );
}
