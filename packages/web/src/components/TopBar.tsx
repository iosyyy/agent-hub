'use client';

import { Fab, IconButton, Menu, type MenuItem, useSkin, useTheme } from '@agent-hub/ui';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { useDanmakuOn, writeDanmaku } from '@/features/danmaku/pref';
import { useSwitchLang } from '@/features/settings/useSwitchLang';
import { LANG_NAMES, t, useLang } from '@/i18n';
import { themeLabel } from '@/i18n/labels';
import { useUrlState } from '@/lib/url-state';

import { Logo } from './Logo';
import { NAV_TOGGLE } from './nav';

const SKIN_LABEL = { 'board-v2': 'board-v2', material3: 'Material 3' } as const;

const MoreGlyph = (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true">
    <circle cx="4.5" cy="10" r="1.6" />
    <circle cx="10" cy="10" r="1.6" />
    <circle cx="15.5" cy="10" r="1.6" />
  </svg>
);

/** The top bar's "⋯" menu (board R1): language, light / dark, skin preview and the banner toggle, which used to be
 *  four buttons of their own. The rows keep those buttons' ids (#langbtn, #themebtn, #skinbtn, #dmbtn). */
function MoreMenu() {
  const skin = useSkin();
  const m3 = skin === 'material3';
  const { theme, cycle } = useTheme();
  const dm = useDanmakuOn();
  const setSkinPreview = useUrlState((s) => s.setSkinPreview);
  const other = m3 ? 'board-v2' : 'material3';
  const lang = useLang();
  const switchLang = useSwitchLang();
  const nextLang = lang === 'zh' ? 'en' : 'zh';
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  // board-v2's menu is a plain popover: a press outside or Esc closes it (md-menu does that itself)
  useEffect(() => {
    if (!open || m3) return;
    const down = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // this Esc closes the menu only, not the task panel under it
      setOpen(false);
    };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('keydown', key, true);
    };
  }, [open, m3]);
  const items: MenuItem[] = [
    {
      id: 'lang',
      domId: 'langbtn',
      label: t('Language: {v0}', { v0: LANG_NAMES[lang] }),
      title: nextLang === 'zh' ? t('Switch to Chinese') : t('Switch to English'),
      icon: 'translate',
      disabled: switchLang.isPending,
      onSelect: () => switchLang.mutate(nextLang),
    },
    {
      id: 'theme',
      domId: 'themebtn',
      label: t('Theme: {v0}', { v0: themeLabel(theme) }),
      icon: 'contrast',
      keepOpen: true,
      onSelect: cycle,
    },
    {
      id: 'skin',
      domId: 'skinbtn',
      label: t('Skin: {v0}', { v0: SKIN_LABEL[skin] }),
      icon: 'palette',
      onSelect: () => setSkinPreview(other),
    },
    {
      id: 'dm',
      domId: 'dmbtn',
      label: dm ? t('Banners on') : t('Banners off'),
      icon: dm ? 'subtitles' : 'subtitles_off',
      keepOpen: true,
      onSelect: () => writeDanmaku(!dm),
    },
  ];
  return (
    <div className="morewrap" ref={wrap}>
      <IconButton
        icon="more_horiz"
        glyph={MoreGlyph}
        label={t('More')}
        id="morebtn"
        className="morebtn"
        onClick={() => setOpen((o) => !o)}
      />
      <Menu
        open={open}
        anchorId="morebtn"
        items={items}
        onClose={() => setOpen(false)}
        label={t('More')}
        className="moremenu"
      />
    </div>
  );
}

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
  const m3 = useSkin() === 'material3';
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
        <span>{t('Search tasks, conversations, PRs…')}</span>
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
      <MoreMenu />
    </header>
  );
}
