import { tree } from '@/features/docs/test-fixture';

import {
  buildTree,
  GROUP_PAGE,
  locateDoc,
  postDay,
  tildePath,
  typeStyle,
  visibleDocs,
} from './docs';

describe('buildTree', () => {
  it('groups by space (server order), requirements first and the space’s 未归类 last', () => {
    const t = buildTree(tree());
    expect(t.map((s) => s.name)).toEqual(['Shop', 'Agent Hub']);
    expect(t[0]!.groups.map((g) => [g.key, g.title])).toEqual([
      ['p:p_ACME-1949', 'ACME-1949 V3 上线'],
      ['u:SHOP', '未归类'],
    ]);
    expect(t[1]!.groups.map((g) => g.title)).toEqual(['Agent Hub 本地工作台', '未归类']);
    expect(t[0]!.groups[1]!.docs).toHaveLength(45);
  });

  it('filters by every word in title / path / type / author and drops empty groups and spaces', () => {
    const t = buildTree(tree(), '会议 hub');
    expect(t.map((s) => s.name)).toEqual(['Agent Hub']);
    expect(t[0]!.groups.map((g) => g.docs.map((d) => d.id))).toEqual([['f_meet_hub']]);
    expect(buildTree(tree(), 'PRD')[0]!.groups[0]!.docs.map((d) => d.id)).toEqual(['f_prd']);
    expect(buildTree(tree(), 'nothing-like-this')).toEqual([]);
  });

  it('keeps empty requirement groups when not filtering, and puts groups without a known space last', () => {
    const tr = tree();
    tr.groups.push({
      project_id: null,
      key: '',
      title: '未归类',
      color: '',
      count: 0,
      space: 'NEW',
      docs: [],
    });
    const t = buildTree(tr);
    expect(t.map((s) => s.key)).toEqual(['SHOP', 'HUB', 'NEW']);
    expect(buildTree(undefined)).toEqual([]);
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
      label: '会议纪要',
      bg: '#2a2440',
      fg: '#b8acf6',
    });
    expect(typeStyle(undefined, 'note', '笔记').label).toBe('笔记');
  });
  it('locateDoc finds the doc and its group', () => {
    expect(locateDoc(tree(), 'f_meet_hub')?.group.project_id).toBe('p_agent-hub');
    expect(locateDoc(tree(), 'nope')).toBeNull();
  });
  it('postDay gives MM-DD and the weekday', () => {
    expect(postDay('2026-12-18')).toBe('12-18 周五');
    expect(postDay('bad')).toBe('bad');
  });
});
