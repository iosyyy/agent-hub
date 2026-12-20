'use client';

import type { BlogDaily, BlogMeeting, BlogPost, DocTypeInfo } from '@shared/types';
import { useState } from 'react';

import { postDay } from '@/lib/docs';
import { errorMessage } from '@/lib/mutations';
import { useBlog } from '@/lib/queries';
import { safeUrl } from '@/lib/urls';

import { TypeChip } from './bits';
import { docHref } from './DocTree';

type Open = (docId: string) => void;

function Daily({ p, types, onOpen }: { p: BlogDaily; types: DocTypeInfo[] | undefined; onOpen: Open }) {
  const [open, setOpen] = useState(false);
  const c = p.counts;
  const lists = c.docs + c.prs_opened + c.prs_merged + c.attention;
  return (
    <article className="post" aria-label={p.title}>
      <div className="pd">{postDay(p.date)} · 自动汇总</div>
      <div className="pt">{p.title}</div>
      <div className="pb">{p.summary || '这天没有记录到文档、PR 或等你处理的事。'}</div>
      {lists ? (
        <div className="pc">
          <span>文档 {c.docs}</span>
          <span>开 PR {c.prs_opened}</span>
          <span>合并 {c.prs_merged}</span>
          <span>等你处理 {c.attention}</span>
          <span className="grow" />
          <button type="button" className="linkbtn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? '收起' : '展开'}
          </button>
        </div>
      ) : null}
      {open ? (
        <div className="plists">
          {p.docs.length ? (
            <section>
              <h4>写的文档</h4>
              {p.docs.map((d) => (
                <a
                  key={d.id}
                  className="pl"
                  href={docHref(d.id)}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                    e.preventDefault();
                    onOpen(d.id);
                  }}
                >
                  <TypeChip types={types} type={d.type} label={d.type_label} />
                  <span className="rt">{d.title}</span>
                  <span className="pa">{d.author}</span>
                </a>
              ))}
              {c.docs > p.docs.length ? <div className="rn">另有 {c.docs - p.docs.length} 份没列出</div> : null}
            </section>
          ) : null}
          {(
            [
              ['开的 PR', p.prs_opened],
              ['合并的 PR', p.prs_merged],
            ] as const
          ).map(([h, prs]) =>
            prs.length ? (
              <section key={h}>
                <h4>{h}</h4>
                {prs.map((x) => (
                  <a key={x.url} className="pl" href={safeUrl(x.url) || undefined} target="_blank" rel="noopener noreferrer">
                    <span className="pk">{x.label}</span>
                    <span className="rt">{x.title}</span>
                  </a>
                ))}
              </section>
            ) : null,
          )}
          {p.attention.length ? (
            <section>
              <h4>等你处理</h4>
              {p.attention.map((a) => (
                <div key={a.id} className="pl">
                  <span className="rt">{a.text || a.ref}</span>
                </div>
              ))}
            </section>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function Meeting({ p, onOpen }: { p: BlogMeeting; onOpen: Open }) {
  const who = p.author?.name && p.author.name !== '你' ? `${p.author.name} 发的` : '你写的';
  return (
    <article className="post" aria-label={p.title}>
      <div className="pd">
        {postDay(p.date)} · {who}
      </div>
      <div className="pt">{p.title}</div>
      <div className="pb">{p.excerpt || '（纪要里没找到结论段）'}</div>
      <div className="pc">
        <a
          className="linkbtn"
          href={docHref(p.doc_id)}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            onOpen(p.doc_id);
          }}
        >
          打开纪要
        </a>
      </div>
    </article>
  );
}

/** 博客 tab: one column of D3's blog cards, newest first, from GET /api/v2/blog; "更早" pages back. */
export function BlogFeed({ types, onOpen }: { types: DocTypeInfo[] | undefined; onOpen: Open }) {
  const q = useBlog();
  const posts: BlogPost[] = q.data?.pages.flatMap((pg) => pg.posts) ?? [];
  return (
    <div className="blog" aria-label="博客">
      <div className="blog-col">
        {q.isPending ? (
          <div className="dskel posts" aria-label="正在加载">
            <i />
            <i />
            <i />
          </div>
        ) : null}
        {q.error && !posts.length ? (
          <div className="dmsg bad" role="alert">
            读不到博客：{errorMessage(q.error, '没有读到')}{' '}
            <button type="button" className="linkbtn" onClick={() => void q.refetch()}>
              重试
            </button>
          </div>
        ) : null}
        {!q.isPending && !q.error && !posts.length ? <div className="dmsg">还没有可汇总的活动：agent 写了文档、开了或合了 PR、有事等你处理时，这里每天会出一篇。</div> : null}
        {posts.map((p) => (p.kind === 'meeting' ? <Meeting key={p.id} p={p} onOpen={onOpen} /> : <Daily key={p.id} p={p} types={types} onOpen={onOpen} />))}
        {q.hasNextPage ? (
          <button type="button" className="dbtn older" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? '正在读更早的…' : '更早'}
          </button>
        ) : posts.length ? (
          <div className="dmsg">没有更早的了</div>
        ) : null}
        {q.error && posts.length ? <div className="dmsg bad">更早的没读到：{errorMessage(q.error, '没有读到')}</div> : null}
      </div>
    </div>
  );
}
