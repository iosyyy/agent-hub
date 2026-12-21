'use client';

import { THEMES, useSkin, useTheme } from '@agent-hub/ui';
import type { Board, SearchResult } from '@shared/types';
import { Command } from 'cmdk';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
import { themeLabel } from '@/i18n/labels';
import { colLabel, prLabel, projectById, projectName } from '@/lib/board';
import { useSearch } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { navTarget } from '@/lib/urls';
import { IssueTitle, Sym, TypeIcon } from '@/views/bits';

/** Wraps the matches of `q` in <mark> (case-insensitive, plain text only). */
/** The line that explains a match the title does not show: the whole sub line when the match is in it (an FTS
 *  snippet would cut its start, e.g. "…RGED · …"), else the hit snippet; null when the title already shows it. */
export function matchLine(
  r: Pick<SearchResult, 'title' | 'sub' | 'hit'>,
  tv: string,
): string | null {
  const lt = tv.toLowerCase();
  if (!r.hit || !lt || r.title.toLowerCase().includes(lt)) return null;
  if (r.sub && r.sub.toLowerCase().includes(lt)) return r.sub;
  return r.hit.slice(0, 60);
}

export function highlight(text: string, q: string): ReactNode {
  const tv = q.trim();
  if (!tv) return text;
  const lower = text.toLowerCase();
  const out: ReactNode[] = [];
  let at = 0;
  for (let n = lower.indexOf(tv.toLowerCase()); n >= 0; n = lower.indexOf(tv.toLowerCase(), at)) {
    if (n > at) out.push(text.slice(at, n));
    out.push(<mark key={n}>{text.slice(n, n + tv.length)}</mark>);
    at = n + tv.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

const KIND_LABEL: Record<string, string> = {
  get issue() {
    return t('Task');
  },
  get project() {
    return t('Requirement');
  },
  pr: 'PR',
  get doc() {
    return t('Doc');
  },
  get action() {
    return t('Action');
  },
};
const KIND_ORDER = ['issue', 'project', 'pr', 'doc'];

/** Offline / sample-data fallback: the same kinds, found in the board the page already has. */
export function localSearch(b: Board | undefined, q: string): SearchResult[] {
  const tv = q.trim().toLowerCase();
  if (!b || !tv) return [];
  const has = (...xs: Array<string | null | undefined>) =>
    xs.filter(Boolean).join(' ').toLowerCase().includes(tv);
  const out: SearchResult[] = [];
  for (const i of b.issues)
    if (has(i.title, i.key, i.body, ...i.workspaces.map((w) => w.branch)))
      out.push({
        kind: 'issue',
        id: i.id,
        title: i.title,
        sub: [i.key, colLabel(i.column)].filter(Boolean).join(' · '),
        hit: '',
        href: `/?issue=${i.id}`,
      });
  for (const p of b.projects)
    if (has(p.title, p.key))
      out.push({
        kind: 'project',
        id: p.id,
        title: projectName(p),
        sub: t('{issue_count} tasks', { issue_count: p.issue_count }),
        hit: '',
        href: `/project?id=${p.id}`,
      });
  for (const p of b.prs)
    if (has(p.title, prLabel(p), p.branch))
      out.push({
        kind: 'pr',
        id: p.url,
        title: `${prLabel(p)} · ${p.title}`,
        sub: 'PR',
        hit: '',
        href: p.url,
      });
  return out.slice(0, 30);
}

/** ⌘K: /api/v2/search results (tasks, requirements, PRs, docs) plus actions — design/*-board-actions.html screen 8. */
export function CommandPalette({
  open,
  onClose,
  board,
}: {
  open: boolean;
  onClose: () => void;
  board: Board | undefined;
}) {
  const m3 = useSkin() === 'material3';
  const router = useRouter();
  const { openNew, openProject, fixture } = useShell();
  const { theme, cycle } = useTheme();
  const setSkinPreview = useUrlState((s) => s.setSkinPreview);
  const setChat = useUrlState((s) => s.setChat);
  const skin = useSkin();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  // The highlighted row: the user's pick for the current result set, else the first row (results arrive late, so a
  // stale pick must not stay on an action).
  const [picked, setPicked] = useState<{ value: string; for: string } | null>(null);
  useEffect(() => {
    const tv = setTimeout(() => setDebounced(q), 150);
    return () => clearTimeout(tv);
  }, [q]);
  const remote = useSearch(debounced, open && !fixture);
  const results = useMemo(
    () => (fixture || remote.error ? localSearch(board, debounced) : (remote.data ?? [])),
    [fixture, remote.error, remote.data, board, debounced],
  );
  const recent = useMemo(
    () =>
      (board?.issues ?? [])
        .filter((i) => !i.archived)
        .sort((a, b) => b.last_at - a.last_at)
        .slice(0, 6),
    [board],
  );
  if (!open) return null;

  const go = (href: string | undefined) => {
    onClose();
    const tv = navTarget(href);
    if (!tv) return; // javascript:, //host and anything unknown are ignored
    if (tv.kind === 'internal') router.push(tv.path);
    else if (tv.kind === 'external') window.open(tv.url, '_blank', 'noopener,noreferrer');
    else window.location.assign(tv.url); // claude:// — the same handler a plain link uses
  };
  const nextTheme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]!;
  const other = skin === 'material3' ? 'board-v2' : 'material3';
  const tv = q.trim();
  const actions: Array<{
    id: string;
    label: string;
    icon: string;
    keys?: string[];
    run: () => void;
    words: string;
  }> = [
    {
      id: 'new',
      label: tv ? t('New task: "{t}"', { t: tv }) : t('New task'),
      icon: 'edit_square',
      keys: ['C'],
      run: () => openNew(tv ? { title: tv } : undefined),
      words: t('new task create'),
    },
    {
      id: 'project',
      label: t('New requirement'),
      icon: 'create_new_folder',
      run: () => openProject(undefined, tv),
      words: t('new requirement project'),
    },
    {
      id: 'chat',
      label: t('New chat (talk to Claude / Codex on the board)'),
      icon: 'chat',
      run: () => setChat('new'),
      words: t('new chat claude codex'),
    },
    {
      id: 'prs',
      label: t('Open PRs & CI'),
      icon: 'merge_type',
      keys: ['G', 'P'],
      run: () => router.push('/prs'),
      words: t('pr ci open'),
    },
    {
      id: 'skin',
      label: t('Switch skin: {v0} (preview, not saved)', {
        v0: other === 'material3' ? 'Material 3' : 'board-v2',
      }),
      icon: 'palette',
      run: () => setSkinPreview(other),
      words: t('switch skin material board'),
    },
    {
      id: 'theme',
      label: t('Switch theme: {v0} → {v1}', { v0: themeLabel(theme), v1: themeLabel(nextTheme) }),
      icon: 'contrast',
      run: cycle,
      words: t('switch theme dark light'),
    },
  ];
  const shownActions = actions; // the draft's five plus New chat (the chat pane, docs/api-v3.md § K)
  const byKind = KIND_ORDER.map((k) => ({ k, items: results.filter((r) => r.kind === k) })).filter(
    (g) => g.items.length,
  );
  const icon = (r: SearchResult) => {
    if (r.kind === 'issue') {
      const i = board?.issues.find((x) => x.id === r.id);
      return <TypeIcon type={i?.type ?? 'task'} />;
    }
    if (r.kind === 'project') {
      const p = projectById(board, r.id);
      return m3 ? (
        <Sym name="folder" />
      ) : (
        <span className="swc" style={{ background: p?.color || '#738496' }} />
      );
    }
    if (r.kind === 'pr')
      return m3 ? (
        <Sym name="merge" />
      ) : (
        <span className="dot" style={{ background: 'var(--green)' }} />
      );
    return m3 ? (
      <Sym name="description" />
    ) : (
      <span className="swc" style={{ background: 'var(--line2)' }} />
    );
  };
  const firstKey =
    !tv && recent.length
      ? `recent:${recent[0]!.id}`
      : byKind[0]?.items[0]
        ? `${byKind[0].items[0].kind}:${byKind[0].items[0].id}`
        : 'action:new';
  const signature = `${tv}|${results.map((r) => r.id).join(',')}`;
  const value = picked && picked.for === signature ? picked.value : firstKey;
  // The hit explains a match the title does not show; otherwise the key and column (issues) or the server's sub line.
  const subOf = (r: SearchResult): ReactNode => {
    const shown = matchLine(r, tv);
    if (shown) return highlight(shown, tv);
    const i = r.kind === 'issue' ? board?.issues.find((x) => x.id === r.id) : undefined;
    return i ? [i.key, colLabel(i.column)].filter(Boolean).join(' · ') : r.sub;
  };
  const item = (key: string, onSelect: () => void, children: ReactNode, words?: string) => (
    <Command.Item
      key={key}
      value={key}
      keywords={words ? [words] : undefined}
      className="it"
      onSelect={onSelect}
    >
      {children}
    </Command.Item>
  );
  return (
    <div className="ov on" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Command
        className="pal"
        label={t('Command palette')}
        shouldFilter={false}
        loop
        value={value}
        onValueChange={(v) => setPicked({ value: v, for: signature })}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      >
        {m3 ? (
          <div className="qrow">
            <Sym name="search" />
            <Command.Input
              value={q}
              onValueChange={setQ}
              placeholder={t('Search requirements, tasks, PRs, branches, docs')}
              aria-label={t('Search')}
              autoFocus
            />
            <kbd>Esc</kbd>
          </div>
        ) : (
          <Command.Input
            value={q}
            onValueChange={setQ}
            placeholder={t('Search requirements, tasks, PRs, branches, docs')}
            aria-label={t('Search')}
            autoFocus
          />
        )}
        <Command.List className="pal-list">
          {!fixture && remote.isFetching && tv ? (
            <div className="busy">{t('Searching…')}</div>
          ) : null}
          {tv && !results.length && !remote.isFetching ? (
            <div className="busy">
              {t('Nothing found for "')}
              {tv}
              {t('"; you can create it')}
            </div>
          ) : null}
          {!tv && recent.length ? (
            <Command.Group heading={t('Recent tasks')} className="g">
              {recent.map((i) =>
                item(
                  `recent:${i.id}`,
                  () => go(`/?issue=${encodeURIComponent(i.id)}`),
                  <>
                    <TypeIcon type={i.type} />
                    <span className="itt">
                      <IssueTitle title={i.title} />
                    </span>
                    <span className="s">
                      {[i.key, colLabel(i.column)].filter(Boolean).join(' · ')}
                    </span>
                  </>,
                ),
              )}
            </Command.Group>
          ) : null}
          {byKind.map(({ k, items }) => (
            <Command.Group key={k} heading={KIND_LABEL[k]} className="g">
              {items.map((r) =>
                item(
                  `${r.kind}:${r.id}`,
                  () =>
                    go(
                      r.kind === 'doc'
                        ? `/docs?doc=${encodeURIComponent(r.id)}`
                        : (r.href ??
                            (r.kind === 'issue'
                              ? `/?issue=${r.id}`
                              : r.kind === 'project'
                                ? `/project?id=${r.id}`
                                : undefined)),
                    ),
                  <>
                    {icon(r)}
                    <span className="itt">{highlight(r.title, tv)}</span>
                    <span className="s">{subOf(r)}</span>
                  </>,
                ),
              )}
            </Command.Group>
          ))}
          <Command.Group heading={t('Actions')} className="g">
            {shownActions.map((a) =>
              item(
                `action:${a.id}`,
                () => {
                  onClose();
                  a.run();
                },
                <>
                  {m3 ? <Sym name={a.icon} /> : null}
                  <span className="itt">
                    {m3 || !['new', 'project'].includes(a.id) ? a.label : `+ ${a.label}`}
                  </span>
                  <span className="s">
                    {a.keys?.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </span>
                </>,
                a.words,
              ),
            )}
          </Command.Group>
        </Command.List>
        <div className="foot">
          <span>
            <kbd>↑↓</kbd> {t('select')}
          </span>
          <span>
            <kbd>↵</kbd> {t('open')}
          </span>
          <span>
            <kbd>Esc</kbd> {t('close')}
          </span>
          <span style={{ marginLeft: 'auto' }}>
            {t('Search titles, keys, branches, PRs, docs')}
          </span>
        </div>
      </Command>
    </div>
  );
}
