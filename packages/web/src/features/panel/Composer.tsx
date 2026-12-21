'use client';

import { Button, TextArea, useSkin, useToast } from '@agent-hub/ui';
import type { Workspace } from '@shared/types';
import { useState } from 'react';

import { useShell } from '@/components/shell-context';
import { AttachButton, Thumbs, useImages } from '@/features/issues/images';
import { t } from '@/i18n';
import { messageRun } from '@/lib/api';
import { useAction } from '@/lib/mutations';

/**
 * "Message the agent": continues a hub run's conversation in its worktree (POST /api/v2/runs/<id>/message, with images).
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
    if (!text.trim()) return toast.show(t('The message cannot be empty'), 'error');
    if (!run) {
      try {
        await navigator.clipboard.writeText(text);
        toast.show(t('Copied to the clipboard; paste it into Claude'), 'ok');
      } catch {
        toast.show(t('The browser does not allow copying; select and copy it by hand'), 'error');
      }
      return;
    }
    if (images.uploading) return toast.show(t('Images are still uploading'), 'error');
    setBusy(true);
    const r = await act(
      () =>
        messageRun(run.id, {
          text: text.trim(),
          ...(images.paths.length ? { images: images.paths } : {}),
        }),
      { ok: t('Sent to the agent; it continues') },
    );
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
        {run
          ? t('To: {who}', { who })
          : t('{v0} was not dispatched by Agent Hub; it can only be copied to the clipboard', {
              v0: who || t('this conversation'),
            })}
        {running ? t(' (still running; wait until it stops to send)') : ''}
      </div>
      {m3 ? (
        <TextArea
          value={text}
          onChange={setText}
          rows={2}
          placeholder={t('Continue… (⌘↵ to send, images can be pasted)')}
          ariaLabel={t('Message to the agent')}
        />
      ) : (
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('Continue… (⌘↵ to send, images can be pasted)')}
          aria-label={t('Message to the agent')}
          autoFocus
        />
      )}
      <Thumbs images={images} />
      <div className="act">
        {run ? (
          <AttachButton images={images} hint={t('Screenshots can be pasted')} compact />
        ) : null}
        <span className="grow" />
        <Button variant={m3 ? 'text' : 'secondary'} className="sm" onClick={onClose}>
          {t('Cancel')}
        </Button>
        <Button
          variant="primary"
          className="sm"
          onClick={send}
          disabled={busy || running}
          title={running ? t('It is still running; wait until it stops to send') : undefined}
        >
          {run ? t('Send') : t('Copy')}
        </Button>
      </div>
    </div>
  );
}
