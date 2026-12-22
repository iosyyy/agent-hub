'use client';

import { IconButton, NavItem, NavRail, useSkin } from '@agent-hub/ui';
import type { PickerItem } from '@agent-hub/ui/components/Picker';
import type { Board, Health, Issue, Project } from '@shared/types';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { ThemeLabel } from '@/features/hierarchy/bits';
import { ReqMenu } from '@/features/hierarchy/RenameAi';
import { TODAY_NAV } from '@/features/today/nav';
import { t } from '@/i18n';
import {
  type AgentVendor,
  AV_B,
  ciOf,
  issuePrs,
  needsMe,
  profileLetter,
  projectName,
  projectUnnamed,
  wsMark,
} from '@/lib/board';
import { USAGE_NAV } from '@/lib/pages-nav';
import { useDocCounts } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';

import { AgentLogo, hasAgentLogo } from './AgentLogo';
import { AgentBadge } from './AgentLogo';
import { useShell } from './shell-context';
import { SpaceSwitcher } from './SpaceSwitcher';

const DAY = 86400;
/** Requirement cards shown before "Show all". */
const REQ_CARDS = 5;

type HealthTone = 'ok' | 'warn' | 'bad';
const healthTone = (h: Health): HealthTone =>
  h.ok === false || h.level === 'error' ? 'bad' : h.level === 'warn' ? 'warn' : 'ok';
const TONE_COLOR: Record<HealthTone, string> = {
  ok: 'var(--green)',
  warn: 'var(--yellow)',
  bad: 'var(--red)',
};

/** The data sources' state and the popover with every source and the agent profiles (an agent row opens Settings). */
function useHealth(board: Board | undefined) {
  const { pick } = useShell();
  const router = useRouter();
  const hs = board?.health ?? [];
  const bad = hs.filter((h) => healthTone(h) === 'bad');
  const warn = hs.filter((h) => healthTone(h) === 'warn');
  const tone: HealthTone = bad.length ? 'bad' : warn.length ? 'warn' : 'ok';
  const worst = bad[0] ?? warn[0];
  const text = worst ? worst.note || worst.source : t('Data sources OK');
  const open = (anchor: HTMLElement) => {
    if (!board) return;
    const sources: PickerItem[] = hs.map((h) => ({
      value: `h:${h.source}`,
      label: h.note || h.source,
      icon: <i className="dot" style={{ background: TONE_COLOR[healthTone(h)] }} />,
    }));
    const agents: PickerItem[] = (board.agents ?? []).map((a) => {
      const L = profileLetter(a.profile);
      const busy = (a.running || 0) > 0;
      const blocked = board.capabilities?.profiles.find((p) => p.name === a.profile)?.blocked;
      return {
        value: `a:${a.profile}`,
        label: a.label || a.profile,
        icon: (
          <AgentBadge name={`${a.label} ${a.profile}`} letter={L} color={AV_B[L] ?? '#9fadbc'} />
        ),
        sub:
          blocked && !busy
            ? t('Unavailable: {reason}', { reason: blocked.reason })
            : a.cap
              ? `${a.running || 0} / ${a.cap} ${busy ? t('running') : t('idle')}`
              : `${a.running || 0} ${busy ? t('running') : t('idle')}`, // not a dispatch tier (Gemini): no cap
      };
    });
    pick({
      anchor,
      title: t('Data sources and agent profiles'),
      search: false,
      groups: [
        { label: t('Data sources'), items: sources },
        { label: t('Agent profiles'), items: agents },
      ],
      onPick: (v) => {
        if (v.startsWith('a:')) router.push('/settings');
      },
    });
  };
  return { tone, text, open, count: hs.length };
}

/** A requirement card's state, right of the agent logos: Needs you (yellow) / an open PR / In progress / the last PR / Done. */
function reqStatus(issues: Issue[]): { text: string; warn?: boolean } {
  if (issues.some(needsMe)) return { text: t('Needs you'), warn: true };
  const prs = issues
    .flatMap(issuePrs)
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const open = prs.find((p) => p.state === 'OPEN');
  if (open)
    return { text: `PR #${open.number} ${ciOf(open).fail ? t('CI failed') : t('Ready to merge')}` };
  if (issues.some((i) => i.column === 'running')) return { text: t('In progress') };
  const last = prs[0];
  if (last)
    return { text: `PR #${last.number} ${last.state === 'MERGED' ? t('Merged') : t('Closed')}` };
  if (issues.length && issues.every((i) => i.column === 'done')) return { text: t('Done') };
  return { text: issues.length ? t('To do') : t('No tasks yet') };
}

/** The agents that worked on a requirement, by their last activity (oldest first), one per vendor / tier mark (logos, initials fallback). */
function reqAgents(issues: Issue[]) {
  const seen = new Set<string>();
  const out: { key: string; label: string; vendor?: AgentVendor; mark: string; color: string }[] =
    [];
  const ws = issues
    .flatMap((i) => i.workspaces)
    .sort((a, b) => (a.last_at || 0) - (b.last_at || 0));
  for (const w of ws) {
    const m = wsMark(w);
    if (!m) continue;
    const key = m.vendor ?? m.mark;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      label: w.model || w.run?.model || m.mark,
      vendor: hasAgentLogo(m.vendor) ? m.vendor : undefined,
      mark: m.mark,
      color: m.color,
    });
  }
  return out.slice(0, 4);
}

/** S3's requirement card: title + done/total, the agents' logos joined by ›, the state, a 3 px progress bar. */
function ReqCard({
  p,
  issues,
  active,
  fixture,
}: {
  p: Project;
  issues: Issue[];
  active: boolean;
  fixture: boolean;
}) {
  const m3 = useSkin() === 'material3';
  const done = issues.filter((i) => i.column === 'done').length;
  const total = issues.length;
  const st = reqStatus(issues);
  const agents = reqAgents(issues);
  const name = projectName(p);
  return (
    <div className="reqw">
      <a
        className={active ? 'reqc on' : 'reqc'}
        href={`/project?id=${encodeURIComponent(p.id)}`}
        title={name}
        aria-current={active ? 'page' : undefined}
      >
        <span className="rt">
          <ThemeLabel theme={p.theme} />
          <span className={projectUnnamed(p) ? 'rn untitled' : 'rn'}>{name}</span>
          <span className="rc" aria-label={t('{done} / {total} tasks done', { done, total })}>
            {done}/{total}
          </span>
        </span>
        <span className="ra">
          {agents.map((a, k) => (
            <span key={a.key} className="ral">
              {k ? (
                <span className="sep" aria-hidden="true">
                  ›
                </span>
              ) : null}
              {a.vendor ? (
                <AgentLogo vendor={a.vendor} size={16} title={a.label} />
              ) : (
                <i style={{ background: a.color }} title={a.label}>
                  {a.mark}
                </i>
              )}
            </span>
          ))}
          <span className="sp" />
          <span className={st.warn ? 'rs warn' : 'rs'}>{st.text}</span>
        </span>
        <span className="rb" aria-hidden="true">
          <i style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
        </span>
        {m3 ? <md-ripple /> : null}
      </a>
  <ReqMenu p={p} fixture={fixture} />
    </div>
  );
}

/** S3's footer chart: board events per local hour over the last 24 hours (empty hours in the line colour). */
function Activity({ board }: { board: Board | undefined }) {
  const health = useHealth(board);
  const hours = board?.activity_24h?.length === 24 ? board.activity_24h : Array<number>(24).fill(0);
  const max = Math.max(1, ...hours);
  return (
    <div className="act">
      <div className="slabel">{t('Last 24 hours')}</div>
      <div className="actl">
        <span>
          {board
            ? t('{v0} events', { v0: board.events_24h ?? hours.reduce((a, b) => a + b, 0) })
            : ''}
        </span>
        {board ? (
          <button
            type="button"
            className={`hst ${health.tone}`}
            aria-haspopup="dialog"
            title={t('Data sources and agent profiles')}
            onClick={(e) => health.open(e.currentTarget)}
          >
            <i className="dot" style={{ background: TONE_COLOR[health.tone] }} />
            {health.text}
          </button>
        ) : null}
      </div>
      <div
        className="hist"
        role="img"
        aria-label={t('Events per hour: {v0}', {
          v0: hours.map((v, h) => t('{h}:00 {v}', { h, v })).join(t(', ')),
        })}
      >
        {hours.map((v, h) => (
          <i
            key={h}
            className={v ? 'on' : undefined}
            style={{ height: Math.max(3, Math.round((v / max) * 40)) }}
            title={t('{v0}:00 · {v}', { v0: String(h).padStart(2, '0'), v })}
          />
        ))}
      </div>
      <div className="ticks" aria-hidden="true">
        <span>00</span>
        <span>06</span>
        <span>12</span>
        <span>18</span>
        <span>23</span>
      </div>
    </div>
  );
}

const SearchGlyph = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
  >
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

/**
 * The sidebar, design S3 ("Splice" style, picked 2026-12-20; canvas SideS3.dc.html), the same structure in both
 * skins: the project switcher (P2) with + New task, a search box for ⌘K, Board / Waiting on me / Unsorted / Docs / Worktree,
 * pinned requirements as cards of the current space (pinned, then recent), the last 24 hours (events, data sources, an hourly
 * chart), and "You · this machine · Agent Hub <version>" with ⚙ Settings.
 */
/** "Needs me" (design pick C, 2026-12-21): a pointer with short rays, the agent waits for the user to act. */
const NeedsMeGlyph = (
  <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m9 9 12 4.5-5.5 2-2 5.5Z" />
    <path d="M9 2v3M2 9h3M4 4l2 2M14 4l-2 2M4 14l2-2" />
  </svg>
);

export function Sidebar({
  board,
  onNew,
  onNewProject,
}: {
  board: Board | undefined;
  onNew: () => void;
  onNewProject: () => void;
}) {
  const m3 = useSkin() === 'material3';
  const { openPalette, fixture } = useShell();
  const path = usePathname();
  const mine = useUrlState((s) => s.mine);
  const pageId = useUrlState((s) => s.id);
  const space = useUrlState((s) => s.space);
  const docCounts = useDocCounts(!!space);
  const [all, setAll] = useState(false);
  const loaded = !!board;
  // the project switcher's space ('' = All projects) scopes the counts and the requirements
  const live = (board?.issues ?? []).filter((i) => !i.archived && (!space || i.space === space));
  const now = board?.now ?? 0;
  const ps = (board?.projects ?? [])
    .filter((p) => !p.archived && (!space || p.space === space))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.last_at || 0) - (a.last_at || 0));
  const recent = ps.filter((p) => p.pinned || now - (p.last_at || 0) <= 14 * DAY);
  const cards = all ? ps : (recent.length ? recent : ps).slice(0, REQ_CARDS);
  const sq = space ? `space=${encodeURIComponent(space)}` : '';
  const href = (to: string, q = '') =>
    `${to}${q || sq ? '?' : ''}${[q, sq].filter(Boolean).join('&')}`;
  const onBoard = path === '/';
  const icon = (symbol: string, glyph: string) => ({ symbol, glyph, color: 'transparent' });
  const router = useRouter();
  const targets = [
    href('/'),
    href('/', 'mine=1'),
    href(TODAY_NAV.href),
    href('/inbox'),
    href('/docs'),
    USAGE_NAV.href,
    '/worktrees',
    '/settings',
    ...cards.map((p) => `/project?id=${encodeURIComponent(p.id)}`),
  ];
  const key = targets.join('|');
  // warm every page the sidebar links to, so switching only swaps the main area and shows at once
  useEffect(() => {
    key.split('|').forEach((tv) => router.prefetch?.(tv));
  }, [key, router]);
  return (
    <NavRail className="s3">
      <div className="s3-top">
        <SpaceSwitcher board={board} />
        {m3 ? (
          <IconButton icon="add" label={t('New task (C)')} className="s3-new" onClick={onNew} />
        ) : (
          <button
            type="button"
            className="s3-new"
            title={t('New task (C)')}
            aria-label={t('New task')}
            onClick={onNew}
          >
            +
          </button>
        )}
      </div>
      <button
        type="button"
        className="s3-search"
        aria-label={t('Search tasks and docs (⌘K)')}
        onClick={() => openPalette()}
      >
        {m3 ? <span className="sym">search</span> : SearchGlyph}
        <span className="st">{t('Search tasks and docs')}</span>
        <kbd>⌘K</kbd>
        {m3 ? <md-ripple /> : null}
      </button>
      <div className="s3-nav">
        <NavItem
          href={href(TODAY_NAV.href)}
          label={TODAY_NAV.label}
          icon={icon(TODAY_NAV.symbol, TODAY_NAV.glyph)}
          active={path === TODAY_NAV.href}
        />
        <NavItem
          href={href('/')}
          label={t('Board')}
          icon={icon('view_kanban', '▦')}
          count={loaded ? live.length : ''}
          active={onBoard && !mine}
        />
        <NavItem
          href={href('/', 'mine=1')}
          label={t('Needs me')}
          icon={{ svg: NeedsMeGlyph }}
          countTone="warn"
          count={loaded ? live.filter(needsMe).length : ''}
          active={onBoard && mine}
        />
        <NavItem
          href={href('/inbox')}
          label={t('Unsorted')}
          icon={icon('inbox', '?')}
          count={loaded ? live.filter((i) => !i.project_id).length : ''}
          active={path === '/inbox'}
        />
        <NavItem
          href={href('/docs')}
          label={t('Docs')}
          icon={icon('description', '▤')}
          count={
            loaded
              ? space
                ? (docCounts.data?.spaces.find((x) => x.key === space)?.count ??
                  (docCounts.data ? 0 : ''))
                : (board?.docs_count ?? '')
              : ''
          }
          active={path === '/docs'}
        />
        <NavItem
          href={USAGE_NAV.href}
          label={USAGE_NAV.label}
          icon={icon(USAGE_NAV.icon.symbol, USAGE_NAV.icon.glyph)}
          active={USAGE_NAV.active(path)}
        />
        <NavItem
          href="/worktrees"
          label="Worktree"
          icon={icon('account_tree', '⑂')}
          active={path.startsWith('/worktrees')}
        />
      </div>
      <section className="s3-reqs" aria-label={t('Pinned requirements')}>
        <div className="slabel">
          {t('Pinned requirements')}
          {m3 ? (
            <IconButton
              icon="add"
              label={t('New requirement')}
              className="h4add"
              onClick={onNewProject}
            />
          ) : (
            <button
              className="h4add"
              type="button"
              title={t('New requirement')}
              aria-label={t('New requirement')}
              onClick={onNewProject}
            >
              +
            </button>
          )}
        </div>
        {cards.map((p) => (
          <ReqCard
            key={p.id}
            p={p}
            issues={live.filter((i) => i.project_id === p.id)}
            active={path === '/project' && pageId === p.id}
            fixture={fixture}
          />
        ))}
        {loaded && !ps.length ? (
          <div className="s3-none">{t('No requirements yet')}</div>
        ) : null}
        {ps.length > cards.length || all ? (
          <button
            type="button"
            className="linkbtn s3-all"
            onClick={() => setAll((x) => !x)}
            aria-expanded={all}
          >
            {all ? t('Show less') : t('Show all {n}', { n: ps.length })}
          </button>
        ) : null}
      </section>
      <div className="s3-foot">
        <Activity board={board} />
        <div className="me">
          <span className="meav" aria-hidden="true">
            {t('You')}
          </span>
          <span className="met">
            <span className="mn">{t('This machine')}</span>
            <span className="mv">Agent Hub {board?.version ?? ''}</span>
          </span>
          {m3 ? (
            <md-icon-button
              href="/settings"
              aria-label={t('Settings')}
              title={t('Settings')}
              class={path === '/settings' ? 'gear on' : 'gear'}
            >
              <md-icon>settings</md-icon>
            </md-icon-button>
          ) : (
            <a
              className={path === '/settings' ? 'gear on' : 'gear'}
              href="/settings"
              aria-label={t('Settings')}
              title={t('Settings')}
            >
              ⚙
            </a>
          )}
        </div>
      </div>
    </NavRail>
  );
}
