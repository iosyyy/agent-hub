'use client';

import { Fab, IconButton, THEME_LABEL, useSkin, useTheme } from '@agent-hub/ui';
import Link from 'next/link';

import { useDanmakuOn, writeDanmaku } from '@/features/danmaku/pref';
import { useUrlState } from '@/lib/url-state';

import { Logo } from './Logo';

const SKIN_LABEL = { 'board-v2': 'board-v2', material3: 'Material 3' } as const;

const ThemeGlyph = (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <circle cx="10" cy="10" r="6.5" />
    <path d="M10 3.5a6.5 6.5 0 0 0 0 13z" fill="currentColor" />
  </svg>
);
const DmGlyph = (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <rect x="2.5" y="4" width="15" height="12" rx="2.5" />
    <path d="M6 8.2h5M8 11.8h6" />
  </svg>
);
const SkinGlyph = (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <rect x="3" y="3" width="6" height="6" rx="1.5" />
    <rect x="11" y="3" width="6" height="6" rx="3" />
    <rect x="3" y="11" width="6" height="6" rx="3" />
    <rect x="11" y="11" width="6" height="6" rx="1.5" />
  </svg>
);

export function TopBar({ unread, onBell, bellOpen, onNew, onSearch }: { unread: number; onBell: () => void; bellOpen: boolean; onNew: () => void; onSearch: () => void }) {
  const skin = useSkin();
  const { theme, cycle } = useTheme();
  const dm = useDanmakuOn();
  const setSkinPreview = useUrlState((s) => s.setSkinPreview);
  const other = skin === 'material3' ? 'board-v2' : 'material3';
  const m3 = skin === 'material3';
  return (
    <header className="top">
      <IconButton icon="menu" glyph="☰" label="导航" className="menu" onClick={() => document.getElementById('side')?.classList.toggle('open')} />
      <Link className="brand plain" href="/">
        <span className="logo">
          <Logo />
        </span>
        {m3 ? <span className="bt">Agent Hub</span> : 'Agent Hub'}
      </Link>
      <button className="gsearch" type="button" aria-label="搜索（⌘K）" onClick={onSearch}>
        {m3 ? (
          <md-icon>search</md-icon>
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        )}
        <span>搜索需求、任务、对话原话、PR、分支</span>
        <kbd>⌘K</kbd>
        {m3 ? <md-ripple /> : null}
      </button>
      {m3 ? null : <Fab label="新建任务" onClick={onNew} />}
      <IconButton
        icon="notifications"
        glyph="🔔"
        label={unread ? `通知，${unread} 条未读` : '通知'}
        badge={unread ? (unread > 99 ? '99+' : unread) : null}
        onClick={onBell}
        id="bellbtn"
        pressed={m3 ? undefined : bellOpen}
      />
      {m3 ? (
        <md-icon-button class="opt-ic" id="dmbtn" toggle selected={dm} aria-label={dm ? '弹幕：开（点一下关）' : '弹幕：关（点一下开）'} title={dm ? '弹幕：开（点一下关）' : '弹幕：关（点一下开）'} onClick={() => writeDanmaku(!dm)}>
          <md-icon>subtitles_off</md-icon>
          <md-icon slot="selected">subtitles</md-icon>
        </md-icon-button>
      ) : (
        <IconButton icon="subtitles" glyph={DmGlyph} label={dm ? '弹幕：开（点一下关）' : '弹幕：关（点一下开）'} pressed={dm} onClick={() => writeDanmaku(!dm)} className={dm ? 'opt-ic' : 'opt-ic dim'} id="dmbtn" />
      )}
      <IconButton icon="contrast" glyph={ThemeGlyph} label={`明暗：${THEME_LABEL[theme]}（点一下切换）`} onClick={cycle} className="opt-ic" id="themebtn" />
      <IconButton
        icon="palette"
        glyph={SkinGlyph}
        label={`界面：${SKIN_LABEL[skin]}（点一下预览 ${SKIN_LABEL[other]}，不保存）`}
        onClick={() => setSkinPreview(other)}
        className="opt-ic"
        id="skinbtn"
      />
    </header>
  );
}
