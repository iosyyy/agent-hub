'use client';

import './docs.css';

import { cx, Tabs, useSkin } from '@agent-hub/ui';
import { useState } from 'react';

import { usePhone } from '@/features/board/FilterBar';
import { t } from '@/i18n';
import { issueById } from '@/lib/board';
import { locateDoc, newestFirst } from '@/lib/docs';
import { useBoard, useDocsTree } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { IssuePanel } from '@/views/IssuePanel';

import { DocIcon } from './bits';
import { BlogFeed } from './Blog';
import { DocPane } from './DocReader';
import { DocTree } from './DocTree';

/** /docs — design U2: Pages (the list and the reader) and Blog (D3's blog cards). URL: ?doc=, ?tab=blog, ?q=, ?type=.
 *  With no doc in the URL the reader shows the most recent one; on a phone the list comes first. */
export function DocsView() {
  const m3 = useSkin() === 'material3';
  const { data, dataUpdatedAt } = useBoard();
  const board = data?.board;
  const s = useUrlState();
  const phone = usePhone();
  const all = useDocsTree();
  // the project switcher (?space=): only that project's requirements and its docs with no requirement (the blog has no
  // project yet)
  const docs =
    all.data && s.space
      ? {
          ...all.data,
          groups: all.data.groups.filter((g) => (g.space ?? '') === s.space),
          spaces: all.data.spaces?.filter((x) => x.key === s.space),
        }
      : all.data;
  const blog = s.tab === 'blog';
  // the doc that opens by itself is chosen once per project: a newer doc never replaces what is being read
  const [first, setFirst] = useState({ space: '', id: '' });
  if (docs?.total && (!first.id || first.space !== s.space)) {
    const id = newestFirst(docs)[0]?.id ?? '';
    if (id !== first.id || first.space !== s.space) setFirst({ space: s.space, id });
  }
  const shown = s.doc || (phone ? '' : first.id);
  const loc = locateDoc(docs, shown);
  const space = loc ? docs?.spaces?.find((x) => x.key === (loc.group.space ?? '')) : undefined;
  const sq = s.space ? `space=${encodeURIComponent(s.space)}` : '';
  const sel = issueById(board, s.issue);
  const now = board && !data?.fixture ? board.now : (dataUpdatedAt || all.dataUpdatedAt) / 1000;
  const tabs = [
    {
      id: 'pages',
      label: t('Pages'),
      href: sq ? `/docs?${sq}` : '/docs',
      icon: m3 ? undefined : <DocIcon kind="page" />,
    },
    {
      id: 'blog',
      label: t('Blog'),
      href: `/docs?tab=blog${sq ? `&${sq}` : ''}`,
      icon: m3 ? undefined : <DocIcon kind="blog" />,
    },
  ];
  const open = (id: string) => s.setDocs({ doc: id, tab: '' });
  return (
    <>
      <div className="head bhead">
        <h1 className="sr-only">{t('Docs')}</h1>
        <div className="bhrow">
          <Tabs
            label={t('Docs view')}
            items={tabs}
            active={blog ? 'blog' : 'pages'}
            onChange={(id) => s.setDocs({ tab: id === 'blog' ? 'blog' : '' })}
          />
        </div>
      </div>
      <div className="body">
        {blog ? (
          <BlogFeed types={docs?.types} onOpen={open} />
        ) : (
          <div className={cx('docs-wrap', !!s.doc && 'picked')}>
            <DocTree
              tree={docs}
              now={now}
              loading={all.isPending}
              error={all.error}
              onRetry={() => void all.refetch()}
              selected={shown}
              filter={s.q}
              onFilter={(q) => s.setDocs({ q })}
              type={s.type}
              onType={(type) => s.setDocs({ type })}
              onSelect={open}
            />
            {shown ? (
              <DocPane
                key={shown}
                id={shown}
                board={board}
                now={now}
                fromTree={loc?.doc}
                spaceName={space?.name ?? ''}
                onSelect={open}
                onOpenIssue={s.openIssue}
                onBack={() => s.setDocs({ doc: '' })}
              />
            ) : (
              <article className="dreader none">
                {all.data && !all.data.total ? (
                  <div className="dempty">
                    <p>{t('Docs written by agents show up here')}</p>
                  </div>
                ) : null}
              </article>
            )}
          </div>
        )}
        {sel && board ? <IssuePanel board={board} issue={sel} onClose={s.closeIssue} /> : null}
      </div>
    </>
  );
}
