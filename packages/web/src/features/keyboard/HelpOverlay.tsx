'use client';

import { Button, Dialog, useSkin } from '@agent-hub/ui';

import { t } from '@/i18n';
import { SHORTCUTS } from '@/lib/keyboard';

/** "?" — every shortcut, two columns (design/*-board-actions.html screen 9). */
export function HelpOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const m3 = useSkin() === 'material3';
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('Keyboard shortcuts')}
      className="keys"
      actions={
        <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
          {t('Got it')}
        </Button>
      }
    >
      <div className="kg">
        {SHORTCUTS.map((g) => (
          <div key={g.group}>
            <h3>{g.group}</h3>
            {g.rows.map(([label, keys]) => (
              <div className="krow" key={label}>
                <span>{label}</span>
                <span>
                  {keys.map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
