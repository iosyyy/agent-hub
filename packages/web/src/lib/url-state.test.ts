import {
  carryQuery,
  hasFilterBar,
  issuePageHref,
  issuePanelHref,
  parseSearch,
  toSearch,
  useUrlState,
  withPrefs,
} from './url-state';

describe('URL state', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useUrlState.getState().syncFromUrl();
  });

  it('parses and writes the same query', () => {
    const s = parseSearch('?repo=h5&mine=1&q=merge&issue=i_1&fixture=1&skin=material3');
    expect(s).toMatchObject({
      repo: 'h5',
      mine: true,
      archived: false,
      q: 'merge',
      issue: 'i_1',
      fixture: true,
      skin: 'material3',
    });
    expect(toSearch(s)).toBe('?repo=h5&mine=1&q=merge&issue=i_1&fixture=1&skin=material3');
  });

  it('keeps page parameters it does not own (/project?id=)', () => {
    const s = parseSearch('?id=p_1&tab=docs');
    expect(s.id).toBe('p_1');
    expect(toSearch({ ...s, repo: 'h5' }, '?id=p_1&tab=docs')).toBe('?id=p_1&tab=docs&repo=h5');
  });

  it('filters replace the history entry, the panel pushes one', () => {
    const before = window.history.length;
    useUrlState.getState().setFilters({ repo: 'backend', archived: true });
    expect(window.location.search).toBe('?repo=backend&archived=1');
    expect(window.history.length).toBe(before);
    useUrlState.getState().openIssue('i_hub12');
    expect(window.location.search).toBe('?repo=backend&archived=1&issue=i_hub12');
    expect(window.history.length).toBe(before + 1);
    useUrlState.getState().closeIssue();
    expect(window.location.search).toBe('?repo=backend&archived=1');
  });

  it('follows the URL on syncFromUrl (popstate, navigation)', () => {
    window.history.pushState(null, '', '/?mine=1&issue=i_9');
    useUrlState.getState().syncFromUrl();
    expect(useUrlState.getState()).toMatchObject({ mine: true, issue: 'i_9', repo: '' });
  });
});

describe('URL state · list view and new filters', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/list');
    useUrlState.getState().syncFromUrl();
  });

  it('round-trips priority, tag, group, sort and direction', () => {
    const s = parseSearch('?prio=high&tag=t_fe&group=project&sort=priority&dir=desc');
    expect(s).toMatchObject({
      prio: 'high',
      tag: 't_fe',
      group: 'project',
      sort: 'priority',
      dir: 'desc',
    });
    expect(toSearch(s)).toBe('?prio=high&tag=t_fe&group=project&sort=priority&dir=desc');
  });

  it('drops unknown group / sort values', () => {
    expect(parseSearch('?group=weird&sort=nope&dir=up')).toMatchObject({
      group: '',
      sort: '',
      dir: '',
    });
  });

  it('setList and setFilters replace the entry', () => {
    const before = window.history.length;
    useUrlState.getState().setList({ sort: 'updated', dir: 'desc' });
    useUrlState.getState().setFilters({ prio: 'urgent' });
    expect(window.location.pathname).toBe('/list');
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({
      prio: 'urgent',
      sort: 'updated',
      dir: 'desc',
    });
    expect(window.history.length).toBe(before);
  });
});

describe('URL state · switching views', () => {
  it('carries filters, chat, skin and fixture; leaves the task panel and list sort behind', () => {
    const s = parseSearch(
      '?repo=h5&mine=1&q=merge&prio=high&tag=t1&issue=i_1&chat=c_9&group=project&sort=title&dir=desc&fixture=1&skin=material3',
    );
    expect(carryQuery(s)).toBe(
      '?repo=h5&mine=1&q=merge&prio=high&tag=t1&chat=c_9&fixture=1&skin=material3',
    );
    expect(carryQuery(parseSearch(''))).toBe('');
  });
});

describe('URL state · board design B', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useUrlState.getState().syncFromUrl();
  });

  it('round-trips the agent filter and the board grouping; unknown grouping reads as lanes on', () => {
    const s = parseSearch('?agent=opus&lanes=none');
    expect(s).toMatchObject({ agent: 'opus', lanes: 'none' });
    expect(toSearch(s)).toBe('?agent=opus&lanes=none');
    expect(parseSearch('?lanes=weird').lanes).toBe('');
    expect(parseSearch('').lanes).toBe(''); // lanes per requirement is the default
  });

  it('setLanes replaces the entry; the list view keeps its own group key', () => {
    const before = window.history.length;
    useUrlState.getState().setLanes('none');
    expect(window.location.search).toBe('?lanes=none');
    useUrlState.getState().setLanes('');
    expect(window.location.search).toBe('');
    expect(window.history.length).toBe(before);
    expect(parseSearch('?group=project&lanes=none')).toMatchObject({
      group: 'project',
      lanes: 'none',
    });
  });

  it('switching views carries the agent filter; the board grouping stays behind like the list grouping', () => {
    expect(carryQuery(parseSearch('?agent=codex&lanes=none&group=project&repo=h5'))).toBe(
      '?repo=h5&agent=codex',
    );
  });
});

describe('URL state · project switcher (P2)', () => {
  it('reads and writes ?space=, and a view switch carries it', () => {
    const s = parseSearch('?space=SHOP&issue=i_1&lanes=none');
    expect(s.space).toBe('SHOP');
    expect(toSearch({ ...s, space: '' })).not.toContain('space=');
    expect(carryQuery(s)).toBe('?space=SHOP');
  });
});

describe('task page links', () => {
  it('open the full page and come back to the panel, keeping the skin preview and fixture mode', () => {
    expect(issuePageHref('i_hub12')).toBe('/issue?id=i_hub12');
    expect(issuePageHref('i 1', { skin: 'board-v2', fixture: true })).toBe(
      '/issue?id=i%201&skin=board-v2&fixture=1',
    );
    expect(issuePanelHref('i_hub12', { skin: 'board-v2', fixture: false })).toBe(
      '/?issue=i_hub12&skin=board-v2',
    );
  });
});

describe('saved board choices', () => {
  it('fill in what the URL does not name, and the URL wins', () => {
    const prefs = { active: true, archived: true, lanes: 'none' as const };
    const fromEmpty = withPrefs(parseSearch(''), '', prefs);
    expect([fromEmpty.active, fromEmpty.archived, fromEmpty.lanes]).toEqual([true, true, 'none']);
    const named = withPrefs(parseSearch('?active=0&lanes=parent'), '?active=0&lanes=parent', prefs);
    expect([named.active, named.lanes, named.archived]).toEqual([false, 'parent', true]);
  });
});

describe('every filter-bar choice is remembered', () => {
  it('agent, repo, priority and tag come back on a bare URL; clearing one is remembered too', () => {
    window.history.replaceState(null, '', '/');
    const st = () => useUrlState.getState();
    st().syncFromUrl();
    st().setFilters({ agent: 'gemini', repo: 'web', prio: 'high', tag: 't_1', active: true, mine: true });
    window.history.replaceState(null, '', '/');
    st().syncFromUrl();
    expect([st().agent, st().repo, st().prio, st().tag, st().active]).toEqual(['gemini', 'web', 'high', 't_1', true]);
    expect(st().mine).toBe(false);
    st().setFilters({ agent: '' });
    window.history.replaceState(null, '', '/');
    st().syncFromUrl();
    expect([st().agent, st().repo]).toEqual(['', 'web']);
  });
  it('pages without the filter bar keep their URL clean', () => {
    expect(['/', '/list', '/list/', '/timeline', '/prs'].every(hasFilterBar)).toBe(true);
    expect(['/docs', '/settings', '/issue'].some(hasFilterBar)).toBe(false);
  });
});
