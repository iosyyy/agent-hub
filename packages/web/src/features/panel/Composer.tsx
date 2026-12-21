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
    if (!text.trim()) return toast.show(t('Enter a message'), 'error');
    if (!run) {
      try {
        await navigator.clipboard.writeText(text);
        toast.show(t('Copied. Paste it into Claude'), 'ok');
      } catch {
        toast.show(t('Couldn\'t copy. Copy it by hand'), 'error');
      }
      return;
    }
    if (images.uploading) return toast.show(t('Images still uploading'), 'error');
    setBusy(true);
    const r = await act(
      () =>
        messageRun(run.id, {
          text: text.trim(),
          ...(images.paths.length ? { images: images.paths } : {}),
        }),
      { ok: t('Sent to the agent') },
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
          : t('{v0} is not an Agent Hub run; copy only', {
              v0: who || t('this conversation'),
            })}
        {running ? t(' (running; send when it stops)') : ''}
      </div>
      {m3 ? (
        <TextArea
          value={text}
          onChange={setText}
          rows={2}
          placeholder={t('Message… (⌘↵ to send)')}
          ariaLabel={t('Message')}
        />
      ) : (
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('Message… (⌘↵ to send)')}
          aria-label={t('Message')}
          autoFocus
        />
      )}
      <Thumbs images={images} />
      <div className="act">
        {run ? (
          <AttachButton images={images} hint={t('Paste screenshots here')} compact />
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
          title={running ? t('Still running; send when it stops') : undefined}
        >
          {run ? t('Send') : t('Copy')}
        </Button>
      </div>
    </div>
  );
}
