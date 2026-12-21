// Docs-space fixtures for unit tests (not a test file). Shapes as docs/api-v2.md "Docs space".
import type { BlogReply, DocDetail, DocItem, DocsTree, DocType } from '@shared/types';

import { DOC_TYPES } from '@/lib/docs';

export const TYPES = (Object.keys(DOC_TYPES) as DocType[]).map((id) => ({ id, ...DOC_TYPES[id] }));

export function item(
  id: string,
  title: string,
  type: DocType,
  project_id: string | null,
  space: string,
  extra: Partial<DocItem> = {},
): DocItem {
  return {
    id,
    title,
    type,
    type_label: DOC_TYPES[type].label,
    source: 'found',
    path: `/Users/me/.claude/reports/${id}.md`,
    rel: `${id}.md`,
    root: '/Users/me/.claude/reports',
    format: 'md',
    date: 1797600000,
    url: `http://127.0.0.1:18983/d/${id}/`,
    author: {
      name: 'Opus 5.5',
      model: 'Opus 5.5',
      session_title: '本地agent- dashboard',
      session_id: 's1',
      source: 'desktop',
      at: 1797600000,
    },
    project_id,
    requirement: { how: project_id ? 'ticket' : null, evidence: project_id ? '单号' : '' },
    ref_count: 2,
    space,
    ...extra,
  };
}

/** Two spaces: SHOP (one requirement + 45 unsorted reports) and HUB (one requirement + one unsorted spec). */
export function tree(): DocsTree {
  const many = Array.from({ length: 45 }, (_, n) =>
    item(`f_rep_${String(n + 1).padStart(2, '0')}`, `报告 ${n + 1}`, 'report', null, 'SHOP'),
  );
  return {
    scan: { at: 1797600000, took_s: 0.2, docs: 50, error: '', scanning: false },
    types: TYPES,
    total: 50,
    spaces: [
      { key: 'SHOP', name: 'Shop', color: '#4c9aff', count: 47 },
      { key: 'HUB', name: 'Agent Hub', color: '#6cc3e0', count: 3 },
    ],
    groups: [
      {
        project_id: 'p_ACME-1949',
        key: 'ACME-1949',
        title: 'V3 上线',
        color: '#9f8fef',
        count: 2,
        space: 'SHOP',
        docs: [
          item('f_prd', 'Catalog PRD', 'prd', 'p_ACME-1949', 'SHOP'),
          item('f_meet_p3', 'V3 design review', 'meeting', 'p_ACME-1949', 'SHOP'),
        ],
      },
      {
        project_id: 'p_agent-hub',
        key: '',
        title: 'Agent Hub 本地工作台',
        color: '#6cc3e0',
        count: 2,
        space: 'HUB',
        docs: [
          item('f_meet_hub', '会议纪要 · Agent Hub', 'meeting', 'p_agent-hub', 'HUB'),
          item('f_design', 'Material 3 设计稿', 'design', 'p_agent-hub', 'HUB', { format: 'html' }),
        ],
      },
      {
        project_id: null,
        key: '',
        title: '未归类',
        color: '',
        count: 1,
        space: 'HUB',
        docs: [item('f_hub_spec', 'Docs space D1', 'spec', null, 'HUB')],
      },
      {
        project_id: null,
        key: '',
        title: '未归类',
        color: '',
        count: 45,
        space: 'SHOP',
        docs: many,
      },
    ],
  };
}

export function detail(doc: DocItem, extra: Partial<DocDetail> = {}): DocDetail {
  return {
    doc,
    body_html:
      doc.format === 'html'
        ? null
        : '<h2 id="sec-1">结论</h2><p>正文第一段</p><h2 id="sec-2">分工</h2><p>谁做什么</p>',
    frame_url: doc.url,
    toc:
      doc.format === 'html'
        ? [{ level: 1, text: '标题', anchor: 'top' }]
        : [
            { level: 2, text: '结论', anchor: 'sec-1' },
            { level: 2, text: '分工', anchor: 'sec-2' },
          ],
    linked_issues: [
      {
        id: 'i_hub12',
        title: 'Agent Hub：P0 底座拆模块 + 安全底线',
        column: 'progress',
        project_id: 'p_agent-hub',
        how: 'linked',
      },
    ],
    siblings: [],
    history: [
      { kind: 'git', at: 1797600000, sha: 'a1b2c3d4e5f6', who: 'dev', text: 'docs: 会议结论' },
    ],
    copies: [],
    links: [],
    types: TYPES,
    ...extra,
  };
}

export const BLOG_1: BlogReply = {
  posts: [
    {
      kind: 'daily',
      id: 'day:2026-12-20',
      date: '2026-12-20',
      ts: 1797696000,
      title: '今天 agent 做了什么',
      summary: '写了 1 份文档 · 1 次等你处理',
      counts: { docs: 1, prs_opened: 0, prs_merged: 0, attention: 1 },
      docs: [
        {
          id: 'f_hub_spec',
          title: 'Docs space D1',
          type: 'spec',
          type_label: '规格',
          author: 'Opus 5.5',
          session_title: 'x',
          ts: 1797700000,
          url: '',
          project_id: null,
        },
      ],
      prs_opened: [],
      prs_merged: [],
      attention: [{ id: 1, text: '看板方向 B 等你选', ref: 'i_hub12', ts: 1797700000 }],
    },
    {
      kind: 'meeting',
      id: 'meeting:f_meet_hub',
      date: '2026-12-18',
      ts: 1797600000,
      title: '会议纪要 · Agent Hub',
      doc_id: 'f_meet_hub',
      url: '',
      author: {
        name: 'Opus 5.5',
        model: 'Opus 5.5',
        session_title: '本地agent- dashboard',
        session_id: 's1',
        source: 'desktop',
        at: 1797600000,
      },
      project_id: 'p_agent-hub',
      excerpt: '做成独立项目',
    },
  ],
  next_before: '2026-12-18',
};

export const BLOG_2: BlogReply = {
  posts: [
    {
      kind: 'daily',
      id: 'day:2026-12-17',
      date: '2026-12-17',
      ts: 1797436800,
      title: '12 月 17 日 agent 做了什么',
      summary: '合并 1 个 PR',
      counts: { docs: 0, prs_opened: 0, prs_merged: 1, attention: 0 },
      docs: [],
      prs_opened: [],
      prs_merged: [
        { url: 'https://github.com/o/r/pull/7', label: 'r#7', title: 'fix it', ts: 1797440000 },
      ],
      attention: [],
    },
  ],
  next_before: null,
};
