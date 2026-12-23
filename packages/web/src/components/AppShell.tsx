'use client';

import '@/features/board/actions.css';
import '@/features/hierarchy/hierarchy.css';
import '@/features/board/board-slim.css';
import '@/features/panel/panel.css';

import { Fab, useSkin } from '@agent-hub/ui';
import { Picker } from '@agent-hub/ui/components/Picker';
import type { BoardEvent } from '@shared/types';
import { usePathname, useRouter } from 'next/navigation';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

import { FILTER_FOCUS } from '@/features/board/FilterBar';
import { DispatchDialog, DocDialog, ProjectDialog } from '@/features/issues/dialogs';
import { HandoverDialog } from '@/features/issues/HandoverDialog';
import { HelpOverlay } from '@/features/keyboard/HelpOverlay';
import { focusables, useShortcuts } from '@/features/keyboard/useShortcuts';
import { CommandPalette } from '@/features/search/CommandPalette';
import { t } from '@/i18n';
import { eventsSeen, patchIssue } from '@/lib/api';
import { issueById, shiftColumn, withColumn } from '@/lib/board';
import { useBoardStream } from '@/lib/board-stream';
import { inAppHref } from '@/lib/client-links';
import type { KeyAction } from '@/lib/keyboard';
import { stepFocus } from '@/lib/keyboard';
import { useAction } from '@/lib/mutations';
import { notices } from '@/lib/notifications';
import { useBoard } from '@/lib/queries';
import { carryQuery, useUrlState } from '@/lib/url-state';
import { markUserMove } from '@/lib/user-moves';

import { Bell } from './Bell';
import { NAV_TOGGLE, navAction, readCollapsed, writeCollapsed } from './nav';
import { NewTaskDialog } from './NewTaskDialog';
import {
  type DocTarget,
  type NewPrefill,
  type PickRequest,
  type Shell,
  ShellContext,
} from './shell-context';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

// Read marks for bell events: the server keeps them (POST /api/v2/events/seen); this browser keeps a copy so the
// badge drops at once and sample data (no server) still works.
const READ_KEY = 'agent-hub.read-events';
const readListeners = new Set<() => void>();
let readCache: string | null = null;
let readSet = new Set<number>();
function readIds(): Set<number> {
  let raw = '[]';
  try {
    raw = localStorage.getItem(READ_KEY) ?? '[]';
  } catch {
    /* private mode */
  }
  if (raw !== readCache) {
    readCache = raw;
    try {
      readSet = new Set(JSON.parse(raw) as number[]);
    } catch {
      readSet = new Set();
    }
  }
  return readSet;
}
const subscribeRead = (fn: () => void) => {
  readListeners.add(fn);
  return () => readListeners.delete(fn);
};
const EMPTY = new Set<number>();

/** Any modal dialog on screen, whichever component opened it (board-v2 `.dlg`, material3 md-dialog). */
export const anyDialogOpen = () =>
  !!document.querySelector('[role="dialog"][aria-modal="true"], md-dialog[open]');

const GO: Partial<Record<KeyAction, string>> = {
  'go-board': '/',
  'go-list': '/list',
  'go-prs': '/prs',
  'go-timeline': '/timeline',
  'go-inbox': '/inbox',
};

/** The page frame: top bar, navigation, main slot; every dialog, picker and overlay; keyboard shortcuts. */
export function AppShell({ children }: { children: ReactNode }) {
  const skin = useSkin();
  const router = useRouter();
  const { data } = useBoard();
  const board = data?.board;
  const fixture = !!data?.fixture;
  useBoardStream(!!data && !fixture);
  const act = useAction(fixture);
  const [bellOpen, setBellOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [prefill, setPrefill] = useState<NewPrefill>({});
  const [project, setProject] = useState<{ then?: (id: string) => void; prefill?: string } | null>(
    null,
  );
  const [dispatchFor, setDispatchFor] = useState('');
  const [handoverFor, setHandoverFor] = useState('');
  const [docFor, setDocFor] = useState<DocTarget | null>(null);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [picker, setPicker] = useState<PickRequest | null>(null);
  const read = useSyncExternalStore(subscribeRead, readIds, () => EMPTY);
  const closeIssue = useUrlState((s) => s.closeIssue);
  const selected = useUrlState((s) => s.issue);

  // The requirement page (design H1) and the task page (design/issue-page.html) are full-width pages like Jira's
  // epic and issue views: the left nav folds away there; the top bar's ≡ brings it back for the visit.
  const pathname = usePathname();
  const pageFolds = pathname === '/project' || pathname === '/issue';
  // Only drives a body class (never rendered), so reading localStorage in the initialiser cannot break hydration.
  const [collapsed, setCollapsed] = useState(() => typeof window !== 'undefined' && readCollapsed());
  useEffect(() => {
    document.body.classList.toggle('nav-folded', pageFolds || collapsed);
    document.getElementById('side')?.classList.remove('open');
  }, [pageFolds, collapsed]);
  useEffect(() => {
    const on = () => {
      if (navAction(window.innerWidth, pageFolds) === 'overlay') {
        document.getElementById('side')?.classList.toggle('open');
        return;
      }
      setCollapsed((c) => {
        writeCollapsed(!c);
        return !c;
      });
    };
    window.addEventListener(NAV_TOGGLE, on);
    return () => window.removeEventListener(NAV_TOGGLE, on);
  }, [pageFolds]);

  // Every same-origin link in the app swaps only the main area (Next router), never reloads the page. Runs after
  // React's own handlers (document, bubble), so next/link and buttons that already handled the click are left alone.
  useEffect(() => {
    const on = (e: globalThis.MouseEvent) => {
      const to = inAppHref(e, e.composedPath(), window.location.origin);
      if (!to) return;
      e.preventDefault();
      router.push(to);
    };
    document.addEventListener('click', on);
    return () => document.removeEventListener('click', on);
  }, [router]);

  const isUnread = useCallback((e: BoardEvent) => !e.seen && !read.has(e.id), [read]);
  const markRead = useCallback(
    (ids: number[]) => {
      const s = new Set(readIds());
      ids.forEach((id) => s.add(id));
      try {
        localStorage.setItem(READ_KEY, JSON.stringify([...s].slice(-500)));
      } catch {
        /* private mode */
      }
      readListeners.forEach((fn) => fn());
      if (!fixture && ids.length) void eventsSeen(ids).catch(() => undefined);
    },
    [fixture],
  );
  // the badge: unread rows of the three kinds that count (lib/notifications.ts), as the bell lists them
  const unread = notices(board, isUnread).unread;

  const [newKey, setNewKey] = useState(0);
  const openNew = useCallback((p?: NewPrefill) => {
    setPrefill(p ?? {});
    setNewKey((k) => k + 1);
    setNewOpen(true);
  }, []);
  const closePicker = useCallback(() => setPicker(null), []);
  const shell: Shell = useMemo(
    () => ({
      openNew,
      openProject: (then, pre) => setProject({ then, prefill: pre }),
      openPalette: () => setPalette(true),
      openHelp: () => setHelp(true),
      openDispatch: (id) => setDispatchFor(id),
      openHandover: (wid) => setHandoverFor(wid),
      openDoc: (tv) => setDocFor(tv),
      pick: (r) => setPicker(r),
      fixture,
    }),
    [openNew, fixture],
  );

  const moveFocused = (dir: -1 | 1) => {
    const el = document.activeElement as HTMLElement | null;
    const id = el?.dataset?.issue || selected;
    const i = issueById(board, id);
    if (!i) return;
    const to = shiftColumn(i.column, dir);
    if (!to) return;
    void act(() => patchIssue(i.id, { column: to }), {
      optimistic: (b) => (markUserMove(i.id), withColumn(b, i.id, to)),
    }).then(() =>
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`#main [data-issue="${CSS.escape(i.id)}"]`)?.focus(),
      ),
    );
  };

  useShortcuts(
    (a, e) => {
      if (GO[a]) {
        e.preventDefault();
        router.push(`${GO[a]!}${carryQuery(useUrlState.getState())}`);
        return;
      }
      switch (a) {
        case 'palette':
          e.preventDefault();
          setPicker(null);
          setPalette((x) => !x);
          return;
        case 'help':
          e.preventDefault();
          setHelp(true);
          return;
        case 'new':
          e.preventDefault();
          openNew();
          return;
        case 'filter': {
          // the board's text filter sits in the Filter menu (board R1): "/" opens the menu and focuses it
          const f = document.querySelector<HTMLElement>('[data-keep="filter"]');
          if (f) {
            e.preventDefault();
            f.focus();
          } else if (document.querySelector('[data-filter-bar]')) {
            e.preventDefault();
            window.dispatchEvent(new Event(FILTER_FOCUS));
          }
          return;
        }
        case 'escape':
          if (picker) return setPicker(null);
          if (palette) return setPalette(false);
          if (help) return setHelp(false);
          if (bellOpen) return setBellOpen(false);
          if (anyDialogOpen()) return; // a dialog closes itself (and stops its own Esc)
          closeIssue();
          return;
        case 'next':
        case 'prev': {
          const items = focusables();
          const cur =
            items.find((x) => x === document.activeElement) ??
            items.find((x) => x.dataset.issue === selected) ??
            null;
          const next = stepFocus(items, cur, a === 'next' ? 1 : -1);
          if (next) {
            e.preventDefault();
            next.focus();
            next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
          return;
        }
        case 'open':
          // Cards and list rows open themselves on Enter; a focused button or link inside one keeps its own Enter.
          return;
        case 'left':
        case 'right':
          e.preventDefault();
          moveFocused(a === 'left' ? -1 : 1);
          return;
      }
    },
    () => palette || help || !!picker || anyDialogOpen(),
  );

  return (
    <ShellContext.Provider value={shell}>
      <TopBar
        unread={unread}
        bellOpen={bellOpen}
        onBell={() => setBellOpen((o) => !o)}
        onNew={() => openNew()}
        onSearch={() => setPalette(true)}
      />
      <Sidebar board={board} onNew={() => openNew()} onNewProject={() => setProject({})} />
      <main className="main" id="main">
        {children}
      </main>
      {skin === 'material3' ? (
        <Fab label={t('New task')} onClick={() => openNew()} className="fab-float" />
      ) : null}
      <Bell
        board={board}
        open={bellOpen}
        isUnread={isUnread}
        onRead={markRead}
        onClose={() => setBellOpen(false)}
      />
      {newOpen ? (
        <NewTaskDialog
          key={newKey}
          open
          onClose={() => setNewOpen(false)}
          board={board}
          fixture={fixture}
          prefill={prefill}
        />
      ) : null}
      {project ? (
        <ProjectDialog
          open
          onClose={() => setProject(null)}
          fixture={fixture}
          then={project.then}
          prefill={project.prefill}
        />
      ) : null}
      {dispatchFor ? (
        <DispatchDialog
          key={dispatchFor}
          open
          onClose={() => setDispatchFor('')}
          board={board}
          issueId={dispatchFor}
          fixture={fixture}
        />
      ) : null}
      {handoverFor ? (
        <HandoverDialog
          key={handoverFor}
          onClose={() => setHandoverFor('')}
          board={board}
          wid={handoverFor}
          fixture={fixture}
        />
      ) : null}
      {docFor ? (
        <DocDialog
          open
          onClose={() => setDocFor(null)}
          board={board}
          target={docFor}
          fixture={fixture}
        />
      ) : null}
      {palette ? <CommandPalette open onClose={() => setPalette(false)} board={board} /> : null}
      {help ? <HelpOverlay open onClose={() => setHelp(false)} /> : null}
      {picker ? (
        <Picker key={picker.title} {...picker} open anchor={picker.anchor} onClose={closePicker} />
      ) : null}
    </ShellContext.Provider>
  );
}
