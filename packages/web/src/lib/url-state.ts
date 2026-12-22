// UI state that lives in the URL (filters, the open issue panel, the chat pane), held in Zustand.
// The store is the single source; every change is mirrored to location.search (replace for filters, push for
// panels so Back closes them), and popstate / in-app navigation reads it back.
import { create } from 'zustand';

import { EMPTY_FILTERS, type Filters, type SortBy } from './board';

/** List view: grouping and sort, kept in the URL like the filters. */
export type ListGroup = '' | 'project' | 'none';
export type SortKey = SortBy;
/** Board view: lanes per requirement ('' = the default, design B), lanes per parent task ('parent', Jira's
 *  "Group: Subtask") or one set of columns ('none'). */
export type BoardGroup = '' | 'parent' | 'none';

/** Timeline: which events. '' = the important ones (the default), every event, or every event grouped by task. */
export type EventsMode = '' | 'all' | 'task';

export type UrlState = Filters & {
  group: ListGroup;
  lanes: BoardGroup;
  events: EventsMode;
  sort: SortKey;
  dir: '' | 'desc';
  issue: string;
  chat: string;
  fixture: boolean;
  skin: string;
  /** Page parameters, read only here (/project?id=&tab=, /doc?id=); kept as they are when the store writes. */
  id: string;
  tab: string;
  /** /docs: the selected doc (`?doc=`) and the type filter (`?type=`), read here and written by setDocs. */
  doc: string;
  type: string;
};

export const URL_KEYS = [
  'space',
  'repo',
  'mine',
  'active',
  'archived',
  'older',
  'q',
  'prio',
  'tag',
  'agent',
  'group',
  'lanes',
  'events',
  'sort',
  'dir',
  'issue',
  'chat',
  'fixture',
  'skin',
] as const;

const GROUPS: ListGroup[] = ['', 'project', 'none'];
const SORTS: SortKey[] = ['', 'key', 'title', 'priority', 'project', 'repo', 'updated', 'column'];

export function parseSearch(search: string): UrlState {
  const sp = new URLSearchParams(search);
  return {
    space: sp.get('space') ?? '',
    repo: sp.get('repo') ?? '',
    mine: sp.get('mine') === '1',
    active: sp.get('active') === '1',
    archived: sp.get('archived') === '1',
    older: sp.get('older') === '1',
    q: sp.get('q') ?? '',
    prio: sp.get('prio') ?? '',
    tag: sp.get('tag') ?? '',
    agent: sp.get('agent') ?? '',
    group: (GROUPS as string[]).includes(sp.get('group') ?? '')
      ? (sp.get('group') as ListGroup)
      : '',
    lanes: sp.get('lanes') === 'none' ? 'none' : sp.get('lanes') === 'parent' ? 'parent' : '',
    events: sp.get('events') === 'all' ? 'all' : sp.get('events') === 'task' ? 'task' : '',
    sort: (SORTS as string[]).includes(sp.get('sort') ?? '') ? (sp.get('sort') as SortKey) : '',
    dir: sp.get('dir') === 'desc' ? 'desc' : '',
    issue: sp.get('issue') ?? '',
    chat: sp.get('chat') ?? '',
    fixture: sp.has('fixture') && sp.get('fixture') !== '0',
    skin: sp.get('skin') ?? '',
    id: sp.get('id') ?? '',
    tab: sp.get('tab') ?? '',
    doc: sp.get('doc') ?? '',
    type: sp.get('type') ?? '',
  };
}

/** Writes the state into a query string, keeping unrelated parameters (e.g. `id` on /project). */
export function toSearch(s: UrlState, base = ''): string {
  const sp = new URLSearchParams(base);
  const put = (k: string, v: string) => (v ? sp.set(k, v) : sp.delete(k));
  put('space', s.space);
  put('repo', s.repo);
  put('mine', s.mine ? '1' : '');
  put('active', s.active ? '1' : '');
  put('archived', s.archived ? '1' : '');
  put('older', s.older ? '1' : '');
  put('q', s.q);
  put('prio', s.prio);
  put('tag', s.tag);
  put('agent', s.agent);
  put('group', s.group);
  put('lanes', s.lanes);
  put('events', s.events);
  put('sort', s.sort);
  put('dir', s.dir);
  put('issue', s.issue);
  put('chat', s.chat);
  put('fixture', s.fixture ? '1' : '');
  put('skin', s.skin);
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

/** What a view-to-view switch (Board / List / PR / Timeline) carries along: the shared filters, the chat pane, the
 *  skin preview and fixture mode. The open task panel, the list's own grouping and sort, the board's own grouping
 *  (lanes) and the timeline's mode stay behind. */
export function carryQuery(s: UrlState): string {
  return toSearch({ ...s, issue: '', group: '', lanes: '', events: '', sort: '', dir: '' });
}

/** The skin preview and fixture mode, as a query tail ('' or '&skin=…&fixture=1'), for links that leave a view. */
function keepTail(s: Pick<UrlState, 'skin' | 'fixture'>): string {
  const sp = new URLSearchParams();
  if (s.skin) sp.set('skin', s.skin);
  if (s.fixture) sp.set('fixture', '1');
  const q = sp.toString();
  return q ? `&${q}` : '';
}

/** The task's full page (design/issue-page.html). */
export const issuePageHref = (
  id: string,
  s: Pick<UrlState, 'skin' | 'fixture'> = { skin: '', fixture: false },
) => `/issue?id=${encodeURIComponent(id)}${keepTail(s)}`;

/** Back from the full page: the board with the task's side panel open. */
export const issuePanelHref = (
  id: string,
  s: Pick<UrlState, 'skin' | 'fixture'> = { skin: '', fixture: false },
) => `/?issue=${encodeURIComponent(id)}${keepTail(s)}`;

type Actions = {
  setFilters: (patch: Partial<Filters>) => void;
  setList: (patch: Partial<Pick<UrlState, 'group' | 'sort' | 'dir'>>) => void;
  /** Board grouping: lanes per requirement (''), per parent task ('parent') or none. */
  setLanes: (lanes: BoardGroup) => void;
  /** Timeline: Important (''), All or By task. */
  setEvents: (events: EventsMode) => void;
  openIssue: (id: string) => void;
  closeIssue: () => void;
  /** The right-hand chat pane: a chat id, 'new' for a new chat, '' to close. */
  setChat: (id: string) => void;
  setSkinPreview: (skin: string) => void;
  /** /docs: the selected doc, the tab (Pages '' / Blog 'blog'), the text filter (`q`) and the type filter. Selecting a
   *  doc or switching the tab is a history step (Back returns), filtering replaces. */
  setDocs: (patch: Partial<Pick<UrlState, 'doc' | 'tab' | 'q' | 'type'>>) => void;
  /** Re-read the URL (popstate, in-app navigation). */
  syncFromUrl: () => void;
};

// Starts empty on the server and on the client alike (no hydration mismatch); <UrlSync> reads the URL after mount.
const initial = (): UrlState => ({
  ...EMPTY_FILTERS,
  group: '',
  lanes: '',
  events: '',
  sort: '',
  dir: '',
  issue: '',
  chat: '',
  fixture: false,
  skin: '',
  id: '',
  tab: '',
  doc: '',
  type: '',
});

function mirror(s: UrlState, mode: 'push' | 'replace') {
  if (typeof window === 'undefined') return;
  const url = window.location.pathname + toSearch(s, window.location.search) + window.location.hash;
  if (url === window.location.pathname + window.location.search + window.location.hash) return;
  if (mode === 'push') window.history.pushState(window.history.state, '', url);
  else window.history.replaceState(window.history.state, '', url);
}

// The filter bar's choices, kept when the user leaves and comes back: agent, repo, priority, tag, "Only in progress",
// "Show archived", the lane grouping and the timeline's mode. Saved in this browser; a URL that names one wins. The search text is not kept,
// and neither is "Only needs me": it is a page of its own in the sidebar, so keeping it would lock the Board link.
const PREFS_KEY = 'agent-hub.board.prefs';
const PREF_KEYS = ['active', 'archived', 'lanes', 'events', 'agent', 'repo', 'prio', 'tag'] as const;
type Prefs = Pick<UrlState, (typeof PREF_KEYS)[number]>;
/** The views that show the filter bar; other pages (docs, settings, a task) keep their URL clean. */
const FILTER_VIEWS = ['/', '/list', '/prs', '/timeline'];

export const hasFilterBar = (pathname: string) => FILTER_VIEWS.includes(pathname.replace(/\/+$/, '') || '/');

function readPrefs(): Partial<Prefs> {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function savePrefs(s: UrlState): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(Object.fromEntries(PREF_KEYS.map((k) => [k, s[k]]))));
  } catch {
    /* private mode: the choice lasts for this visit */
  }
}

/** The URL's state, with saved filter choices filled in for the parameters the URL does not name. */
export function withPrefs(s: UrlState, search: string, prefs: Partial<Prefs>): UrlState {
  const sp = new URLSearchParams(search);
  const saved = Object.fromEntries(
    PREF_KEYS.filter((k) => !sp.has(k) && typeof prefs[k] === typeof s[k]).map((k) => [k, prefs[k]]),
  ) as Partial<Prefs>;
  if (saved.lanes && !['none', 'parent'].includes(saved.lanes)) delete saved.lanes;
  if (saved.events && !['all', 'task'].includes(saved.events)) delete saved.events;
  return { ...s, ...saved };
}

export const useUrlState = create<UrlState & Actions>()((set, get) => ({
  ...initial(),
  setFilters: (patch) => {
    set(patch);
    savePrefs(get());
    mirror(get(), 'replace');
  },
  setList: (patch) => {
    set(patch);
    mirror(get(), 'replace');
  },
  setLanes: (lanes) => {
    set({ lanes });
    savePrefs(get());
    mirror(get(), 'replace');
  },
  setEvents: (events) => {
    set({ events });
    savePrefs(get());
    mirror(get(), 'replace');
  },
  openIssue: (id) => {
    if (get().issue === id) return;
    set({ issue: id });
    mirror(get(), 'push');
  },
  closeIssue: () => {
    if (!get().issue) return;
    set({ issue: '' });
    mirror(get(), 'push');
  },
  setChat: (id) => {
    if (get().chat === id) return;
    const opening = !get().chat;
    set({ chat: id });
    mirror(get(), opening || !id ? 'push' : 'replace');
  },
  setSkinPreview: (skin) => {
    set({ skin });
    mirror(get(), 'replace');
  },
  setDocs: (patch) => {
    const before = get();
    const step =
      (patch.doc !== undefined && patch.doc !== before.doc) ||
      (patch.tab !== undefined && patch.tab !== before.tab);
    set(patch);
    if (typeof window === 'undefined') return;
    const s = get();
    const sp = new URLSearchParams(toSearch(s, window.location.search));
    for (const k of ['doc', 'tab', 'type'] as const) {
      if (s[k]) sp.set(k, s[k]);
      else sp.delete(k);
    }
    const qs = sp.toString();
    const url = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash;
    if (url === window.location.pathname + window.location.search + window.location.hash) return;
    if (step) window.history.pushState(window.history.state, '', url);
    else window.history.replaceState(window.history.state, '', url);
  },
  syncFromUrl: () => {
    const search = window.location.search;
    const fromUrl = parseSearch(search);
    set(hasFilterBar(window.location.pathname) ? withPrefs(fromUrl, search, readPrefs()) : fromUrl);
    mirror(get(), 'replace');
  },
}));

export const selectFilters = (s: UrlState): Filters => ({
  space: s.space,
  repo: s.repo,
  mine: s.mine,
  active: s.active,
  archived: s.archived,
  older: s.older,
  q: s.q,
  prio: s.prio,
  tag: s.tag,
  agent: s.agent,
});
