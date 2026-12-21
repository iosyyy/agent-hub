'use client';

import { Fab, IconButton, useSkin, useTheme } from '@agent-hub/ui';
import Link from 'next/link';

import { useDanmakuOn, writeDanmaku } from '@/features/danmaku/pref';
import { useSwitchLang } from '@/features/settings/useSwitchLang';
import { LANG_NAMES, t, useLang } from '@/i18n';
import { themeLabel } from '@/i18n/labels';
import { useUrlState } from '@/lib/url-state';

import { Logo } from './Logo';
import { NAV_TOGGLE } from './nav';

const SKIN_LABEL = { 'board-v2': 'board-v2', material3: 'Material 3' } as const;

const ThemeGlyph = (
  <svg
    viewBox="0 0 20 20"
    width="18"
    height="18"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    aria-hidden="true"
  >
    <circle cx="10" cy="10" r="6.5" />
    <path d="M10 3.5a6.5 6.5 0 0 0 0 13z" fill="currentColor" />
  </svg>
);
const DmGlyph = (
  <svg
    viewBox="0 0 20 20"
    width="18"
    height="18"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <rect x="2.5" y="4" width="15" height="12" rx="2.5" />
    <path d="M6 8.2h5M8 11.8h6" />
  </svg>
);
const SkinGlyph = (
  <svg
    viewBox="0 0 20 20"
    width="18"
    height="18"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    aria-hidden="true"
  >
    <rect x="3" y="3" width="6" height="6" rx="1.5" />
    <rect x="11" y="3" width="6" height="6" rx="3" />
    <rect x="3" y="11" width="6" height="6" rx="3" />
    <rect x="11" y="11" width="6" height="6" rx="1.5" />
  </svg>
);

export function TopBar({
  unread,
  onBell,
  bellOpen,
  onNew,
  onSearch,
}: {
  unread: number;
  onBell: () => void;
  bellOpen: boolean;
  onNew: () => void;
  onSearch: () => void;
}) {
  const skin = useSkin();
  const { theme, cycle } = useTheme();
  const dm = useDanmakuOn();
  const setSkinPreview = useUrlState((s) => s.setSkinPreview);
  const other = skin === 'material3' ? 'board-v2' : 'material3';
  const m3 = skin === 'material3';
  const lang = useLang();
  const switchLang = useSwitchLang();
  const nextLang = lang === 'zh' ? 'en' : 'zh';
  return (
    <header className="top">
      <IconButton
        icon="menu"
        glyph="☰"
        label={t('Navigation')}
        className="navbtn"
        onClick={() => window.dispatchEvent(new Event(NAV_TOGGLE))}
      />
      <Link className="brand plain" href="/">
        <span className="logo">
          <Logo />
        </span>
        {m3 ? <span className="bt">Agent Hub</span> : 'Agent Hub'}
      </Link>
      <button className="gsearch" type="button" aria-label={t('Search (⌘K)')} onClick={onSearch}>
        {m3 ? (
          <md-icon>search</md-icon>
        ) : (
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        )}
        <span>{t('Search requirements, tasks, conversation text, PRs, branches')}</span>
        <kbd>⌘K</kbd>
        {m3 ? <md-ripple /> : null}
      </button>
      {m3 ? null : <Fab label={t('New task')} onClick={onNew} />}
      <IconButton
        icon="notifications"
        glyph="🔔"
        label={unread ? t('Notifications, {unread} unread', { unread }) : t('Notifications')}
        badge={unread ? (unread > 99 ? '99+' : unread) : null}
        onClick={onBell}
        id="bellbtn"
        pressed={m3 ? undefined : bellOpen}
      />
      {m3 ? (
        <md-icon-button
          class="opt-ic"
          id="dmbtn"
          toggle
          selected={dm}
          aria-label={
            dm ? t('Banners: on (click to turn off)') : t('Banners: off (click to turn on)')
          }
          title={dm ? t('Banners: on (click to turn off)') : t('Banners: off (click to turn on)')}
          onClick={() => writeDanmaku(!dm)}
        >
          <md-icon>subtitles_off</md-icon>
          <md-icon slot="selected">subtitles</md-icon>
        </md-icon-button>
      ) : (
        <IconButton
          icon="subtitles"
          glyph={DmGlyph}
          label={dm ? t('Banners: on (click to turn off)') : t('Banners: off (click to turn on)')}
          pressed={dm}
          onClick={() => writeDanmaku(!dm)}
          className={dm ? 'opt-ic' : 'opt-ic dim'}
          id="dmbtn"
        />
      )}
      <button
        type="button"
        className="opt-ic langbtn"
        id="langbtn"
        aria-label={nextLang === 'zh' ? t('Switch to Chinese') : t('Switch to English')}
        title={nextLang === 'zh' ? t('Switch to Chinese') : t('Switch to English')}
        disabled={switchLang.isPending}
        onClick={() => switchLang.mutate(nextLang)}
      >
        {nextLang === 'zh' ? LANG_NAMES.zh : 'EN'}
      </button>
      <IconButton
        icon="contrast"
        glyph={ThemeGlyph}
        label={t('Theme: {v0} (click to switch)', { v0: themeLabel(theme) })}
        onClick={cycle}
        className="opt-ic"
        id="themebtn"
      />
      <IconButton
        icon="palette"
        glyph={SkinGlyph}
        label={t('Skin: {v0} (click to preview {v1}, not saved)', {
          v0: SKIN_LABEL[skin],
          v1: SKIN_LABEL[other],
        })}
        onClick={() => setSkinPreview(other)}
        className="opt-ic"
        id="skinbtn"
      />
    </header>
  );
}
