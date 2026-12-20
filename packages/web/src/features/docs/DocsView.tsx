'use client';

import { cx, Tabs, useSkin } from '@agent-hub/ui';

import { issueById, projectById, projectName, spaceByKey } from '@/lib/board';
import { locateDoc, reqName, typeStyle } from '@/lib/docs';
import { useBoard, useDocsTree } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { IssuePanel } from '@/views/IssuePanel';

import { DocIcon } from './bits';
import { BlogFeed } from './Blog';
import { DocPane } from './DocReader';
import { DocTree } from './DocTree';

/** /docs — design D1: 页面 (tree + reader + rail on wide screens) and 博客 (D3's blog cards). URL: ?doc=, ?tab=blog, ?q=. */
export function DocsView() {
  const m3 = useSkin() === 'material3';
  const { data } = useBoard();
  const board = data?.board;
  const s = useUrlState();
  const all = useDocsTree();
  // the project switcher (?space=): only that space's requirements and 未归类 (the blog has no space yet)
  const docs = all.data && s.space ? { ...all.data, groups: all.data.groups.filter((g) => (g.space ?? '') === s.space), spaces: all.data.spaces?.filter((x) => x.key === s.space) } : all.data;
  const chosen = spaceByKey(board, s.space);
  const blog = s.tab === 'blog';
  const loc = locateDoc(docs, s.doc);
  const space = loc ? docs?.spaces?.find((x) => x.key === (loc.group.space ?? '')) : undefined;
  const proj = projectById(board, loc?.doc.project_id);
  const where = loc ? (loc.group.project_id ? (proj ? projectName(proj) : reqName(loc.group)) : space?.name || '未归类') : '';
  const crumb = [chosen?.name ?? '', ...(blog ? ['文档', '博客'] : ['文档', where, loc ? typeStyle(docs?.types, loc.doc.type, loc.doc.type_label).label : ''])].filter(Boolean);
  const sq = s.space ? `space=${encodeURIComponent(s.space)}` : '';
  const sel = issueById(board, s.issue);
  const tabs = [
    { id: 'pages', label: '页面', href: sq ? `/docs?${sq}` : '/docs', icon: m3 ? undefined : <DocIcon kind="page" /> },
    { id: 'blog', label: '博客', href: `/docs?tab=blog${sq ? `&${sq}` : ''}`, icon: m3 ? undefined : <DocIcon kind="blog" /> },
  ];
  const open = (id: string) => s.setDocs({ doc: id, tab: '' });
  return (
    <>
      <div className="head">
        <div className="crumb">{crumb.join(' / ')}</div>
        <div className="title">
          <h1>文档</h1>
        </div>
        <Tabs label="文档视图" items={tabs} active={blog ? 'blog' : 'pages'} onChange={(id) => s.setDocs({ tab: id === 'blog' ? 'blog' : '' })} />
      </div>
      <div className="body">
        {blog ? (
          <BlogFeed types={docs?.types} onOpen={open} />
        ) : (
          <div className={cx('docs-wrap', !!s.doc && 'picked')}>
            <DocTree
              tree={docs}
              loading={all.isPending}
              error={all.error}
              onRetry={() => void all.refetch()}
              selected={s.doc}
              filter={s.q}
              onFilter={(q) => s.setDocs({ q })}
              onSelect={open}
            />
            {s.doc ? (
              <DocPane
                key={s.doc}
                id={s.doc}
                board={board}
                fromTree={loc?.doc}
                types={docs?.types}
                spaceName={space?.name ?? ''}
                onSelect={open}
                onOpenIssue={s.openIssue}
                onBack={() => s.setDocs({ doc: '' })}
              />
            ) : (
              <article className="dreader none">
                <div className="dempty">
                  <h3>从左边选一篇文档</h3>
                  <p>{docs ? `共 ${docs.total} 篇：agent 写的 PRD、规格、会议纪要、评审、报告、设计稿和进度页，原地读取，不复制。` : 'agent 写的 PRD、规格、会议纪要、评审、报告、设计稿和进度页都在这里。'}</p>
                </div>
              </article>
            )}
          </div>
        )}
        {sel && board ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
      </div>
    </>
  );
}
