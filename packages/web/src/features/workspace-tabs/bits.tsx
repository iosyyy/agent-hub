'use client';

import { Button, Dialog, useSkin, useToast } from '@agent-hub/ui';

import { t } from '@/i18n';

import { STATE_LABEL, STATE_TONE, toneVar } from './workspace';

/** `.st`: a coloured dot and the Chinese state name. */
export function StateBadge({ state, label }: { state: string; label?: string }) {
  const m3 = useSkin() === 'material3';
  return (
    <span className="st">
      <i style={{ background: toneVar(STATE_TONE[state] ?? 'grey', m3) }} />
      {label ?? STATE_LABEL[state] ?? state}
    </span>
  );
}

/** Copies text to the clipboard; true when it worked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The "Copy to Claude" dialog: a read-only text box and a copy button (for sessions the hub cannot message). */
export function CopyDialog({
  open,
  onClose,
  title,
  hint,
  text,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  hint: string;
  text: string;
}) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            {t('Close')}
          </Button>
          <Button
            variant="primary"
            onClick={async () => {
              const ok = await copyText(text);
              toast.show(
                ok ? t('Copied') : t('Copy failed: select the text and copy it by hand'),
                ok ? 'ok' : 'error',
              );
            }}
          >
            {t('Copy')}
          </Button>
        </>
      }
    >
      <div className="hint" style={m3 ? undefined : { marginBottom: 12 }}>
        {hint}
      </div>
      <textarea
        className="copybox"
        readOnly
        value={text}
        aria-label={t('Text to copy')}
        onFocus={(e) => e.currentTarget.select()}
      />
    </Dialog>
  );
}

/** A one-line note in the body of a tab (loading, empty, error). */
export function Note({ children, error }: { children: React.ReactNode; error?: boolean }) {
  return (
    <div className="dnote" role={error ? 'alert' : undefined}>
      {children}
    </div>
  );
}
