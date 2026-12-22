'use client';

import './setup.css';

import { useState, useSyncExternalStore } from 'react';

import { t } from '@/i18n';
import { useBoard } from '@/lib/queries';

import { useSetup } from './SetupView';

const KEY = 'agent-hub.setup-banner.dismissed';
const noop = () => () => undefined;
const dismissed = (): boolean => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};

/**
 * First run: one line above the board while no agent has the hub's hooks, linking to /setup. Dismissing it is
 * remembered in this browser. Not shown on sample data (no server to check).
 */
export function SetupBanner() {
  const { data } = useBoard();
  const stored = useSyncExternalStore(noop, dismissed, () => true);
  const [closed, setClosed] = useState(false);
  const off = stored || closed || !data || data.fixture;
  const { data: setup } = useSetup(!off, true);
  if (off || !setup || setup.hooks_installed) return null;
  return (
    <div className="stp-banner" role="status">
      <span>{t('No agent reports to the hub yet')}</span>
      <a href="/setup">{t('Set up')}</a>
      <span className="stp-grow" />
      <button
        type="button"
        className="stp-x"
        aria-label={t('Dismiss')}
        title={t('Dismiss')}
        onClick={() => {
          try {
            localStorage.setItem(KEY, '1');
          } catch {
            /* private mode: gone for this visit */
          }
          setClosed(true);
        }}
      >
        ✕
      </button>
    </div>
  );
}
