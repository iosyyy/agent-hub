import { item, tree } from '@/features/docs/test-fixture';

import {
  docGroups,
  GROUP_PAGE,
  locateDoc,
  MAIN_TYPES,
  matches,
  newestFirst,
  postDay,
  recentDocs,
  shortPath,
  tildePath,
  typeCounts,
  typeStyle,
  visibleDocs,
  whenText,
  writer,
} from './docs';

describe('docGroups', () => {
  it('lists the requirements first, then one No requirement group per project, named after it', () => {
    expect(docGroups(tree()).map((g) => [g.key, g.title, g.docs.length])).toEqual([
      ['p:p_ACME-1949', 'ACME-1949 V3 release', 2],
      ['p:p_agent-hub', 'Agent Hub local workspace', 2],
      ['u:SHOP', 'No requirement (Shop)', 45],
      ['u:HUB', 'No requirement (Agent Hub)', 1],
    ]);
  });

  it('keeps only the asked docs and drops groups left empty; a project the server does not name comes last', () => {
    const tr = tree();
    tr.groups.unshift({ ...tr.groups[2]!, space: 'NEW', docs: [{ ...tr.groups[2]!.docs[0]!, id: 'f_new' }] });
    expect(docGroups(tr).at(-1)!.title).toBe('No requirement (NEW)');
    const only = docGroups(tr, (d) => matches(d, 'Meeting hub'));
    expect(only.map((g) => g.docs.map((d) => d.id))).toEqual([['f_meet_hub']]);
    expect(docGroups(tr, () => false)).toEqual([]);
    expect(docGroups(undefined)).toEqual([]);
  });
});

describe('matches', () => {
  const d = { ...tree().groups[0]!.docs[0]!, task: { id: 'i1', key: 'SHOP-12' } };
  it('needs every word, anywhere in title / path / type / author / task ID', () => {
    expect(['', 'prd', 'catalog opus', 'shop-12', '.claude/reports'].map((q) => matches(d, q))).toEqual(Array(5).fill(true));
    expect(matches(d, 'catalog sonnet')).toBe(false);
  });
});

describe('recent, types and the second line', () => {
  const now = new Date(2026, 11, 22, 15).getTime() / 1000;
  const at = (day: number, h = 10) => new Date(2026, 11, day, h, 12).getTime() / 1000;
  const doc = (id: string, ts: number, by: boolean, type: 'spec' | 'prd' = 'spec') =>
    item(id, id, type, null, 'HUB', {
      date: ts,
      author: { ...item('x', 'x', 'spec', null, 'HUB').author, at: by ? ts : null, session_id: by ? 's1' : '' },
    });

  it('newest first, the last seven days', () => {
    const tr = tree();
    tr.groups = [{ ...tr.groups[2]!, docs: [doc('old', at(3), true), doc('b', at(20), false), doc('a', at(22), true)] }];
    const all = newestFirst(tr);
    expect(all.map((d) => d.id)).toEqual(['a', 'b', 'old']);
    expect(recentDocs(all, now).map((d) => d.id)).toEqual(['a', 'b']);
  });

  it('counts every known type, the four chips first', () => {
    const c = typeCounts([doc('a', 1, true), doc('b', 1, true, 'prd')]);
    expect(c.slice(0, MAIN_TYPES).map((x) => [x.label, x.count])).toEqual([
      ['Spec', 1],
      ['Report', 0],
      ['Minutes', 0],
      ['Design draft', 0],
    ]);
    expect(c.slice(MAIN_TYPES).map((x) => [x.label, x.count])).toEqual([
      ['PRD', 1],
      ['Codex review', 0],
      ['Progress page', 0],
    ]);
  });

  it('names the writer only when a conversation wrote the file', () => {
    expect(writer(doc('a', 1, true))).toBe('Opus');
    expect(writer(doc('a', 1, false))).toBe('');
  });

  it('says when in words within a week, then the date', () => {
    expect([at(22), at(21), at(20), at(3)].map((ts) => whenText(ts, now))).toEqual(['Today', 'Yesterday', '2 d ago', '12-03']);
    expect(whenText(at(22), now, true)).toBe('Today 10:12');
    expect(whenText(at(20), now, true)).toBe('2 d ago');
    expect(whenText(new Date(2025, 11, 3).getTime() / 1000, now)).toBe('2025-12-03');
    expect(whenText(0, now)).toBe('');
  });

  it('shortPath starts at the docs folder', () => {
    expect(shortPath({ root: '/Users/me/code/x/docs', rel: 'specs/a.md', path: '' })).toBe('docs/specs/a.md');
    expect(shortPath({ root: '', rel: '', path: '/Users/me/a.md' })).toBe('~/a.md');
  });
});

describe('visibleDocs', () => {
  const docs = tree().groups[3]!.docs;
  it('caps a group and counts the rest', () => {
    const v = visibleDocs(docs, GROUP_PAGE);
    expect(v.shown).toHaveLength(30);
    expect(v.hidden).toBe(15);
  });
  it('stretches the cap so the selected doc is shown', () => {
    const v = visibleDocs(docs, GROUP_PAGE, 'f_rep_40');
    expect(v.shown.at(-1)!.id).toBe('f_rep_40');
    expect(v.hidden).toBe(5);
  });
});

describe('small helpers', () => {
  it('tildePath shortens the home dir only', () => {
    expect(tildePath('/Users/me/.claude/reports/a.md')).toBe('~/.claude/reports/a.md');
    expect(tildePath('/home/me/x')).toBe('~/x');
    expect(tildePath('/opt/x')).toBe('/opt/x');
    expect(tildePath(null)).toBe('');
  });
  it('typeStyle uses the server table, then the spec, then a neutral chip', () => {
    expect(typeStyle([{ id: 'prd', label: 'PRD', bg: '#000', fg: '#fff' }], 'prd')).toEqual({
      label: 'PRD',
      bg: '#000',
      fg: '#fff',
    });
    expect(typeStyle(undefined, 'meeting')).toEqual({
      label: 'Meeting notes',
      bg: '#2a2440',
      fg: '#b8acf6',
    });
    expect(typeStyle(undefined, 'note', 'Note').label).toBe('Note');
  });
  it('locateDoc finds the doc and its group', () => {
    expect(locateDoc(tree(), 'f_meet_hub')?.group.project_id).toBe('p_agent-hub');
    expect(locateDoc(tree(), 'nope')).toBeNull();
  });
  it('postDay gives MM-DD and the weekday', () => {
    expect(postDay('2026-12-18')).toBe('12-18 Fri');
    expect(postDay('bad')).toBe('bad');
  });
});
