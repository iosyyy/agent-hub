'use client';

import type { BlogDaily, BlogMeeting, BlogPost, DocTypeInfo } from '@shared/types';
import { useState } from 'react';

import { t } from '@/i18n';
import { postDay } from '@/lib/docs';
import { errorMessage } from '@/lib/mutations';
import { useBlog } from '@/lib/queries';
import { safeUrl } from '@/lib/urls';

import { TypeChip } from './bits';
import { docHref } from './DocTree';

type Open = (docId: string) => void;

function Daily({
  p,
  types,
  onOpen,
}: {
  p: BlogDaily;
  types: DocTypeInfo[] | undefined;
  onOpen: Open;
}) {
  const [open, setOpen] = useState(false);
  const c = p.counts;
  const lists = c.docs + c.prs_opened + c.prs_merged + c.attention;
  return (
    <article className="post" aria-label={p.title}>
      <div className="pd">
        {postDay(p.date)} {t('· summarised automatically')}
      </div>
      <div className="pt">{p.title}</div>
      <div className="pb">
        {p.summary || t('No docs, PRs or things waiting for you were recorded this day.')}
      </div>
      {lists ? (
        <div className="pc">
          <span>
            {t('Docs')} {c.docs}
          </span>
          <span>
            {t('Opened PRs')} {c.prs_opened}
          </span>
          <span>
            {t('Merged PRs')} {c.prs_merged}
          </span>
          <span>
            {t('Needed you')} {c.attention}
          </span>
          <span className="grow" />
          <button
            type="button"
            className="linkbtn"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? t('Collapse') : t('Expand')}
          </button>
        </div>
      ) : null}
      {open ? (
        <div className="plists">
          {p.docs.length ? (
            <section>
              <h4>{t('Docs written')}</h4>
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
              {c.docs > p.docs.length ? (
                <div className="rn">{t('{n} more not listed', { n: c.docs - p.docs.length })}</div>
              ) : null}
            </section>
          ) : null}
          {(
            [
              [t('PRs opened'), p.prs_opened],
              [t('PRs merged'), p.prs_merged],
            ] as const
          ).map(([h, prs]) =>
            prs.length ? (
              <section key={h}>
                <h4>{h}</h4>
                {prs.map((x) => (
                  <a
                    key={x.url}
                    className="pl"
                    href={safeUrl(x.url) || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span className="pk">{x.label}</span>
                    <span className="rt">{x.title}</span>
                  </a>
                ))}
              </section>
            ) : null,
          )}
          {p.attention.length ? (
            <section>
              <h4>{t('Needed you')}</h4>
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
  const who =
    p.author?.name && p.author.name !== t('you')
      ? t('sent by {name}', { name: p.author.name })
      : t('written by you');
  return (
    <article className="post" aria-label={p.title}>
      <div className="pd">
        {postDay(p.date)} · {who}
      </div>
      <div className="pt">{p.title}</div>
      <div className="pb">{p.excerpt || t('(no conclusion section found in the notes)')}</div>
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
          {t('Open the notes')}
        </a>
      </div>
    </article>
  );
}

/** Blog tab: one column of D3's blog cards, newest first, from GET /api/v2/blog; "Earlier" pages back. */
export function BlogFeed({ types, onOpen }: { types: DocTypeInfo[] | undefined; onOpen: Open }) {
  const q = useBlog();
  const posts: BlogPost[] = q.data?.pages.flatMap((pg) => pg.posts) ?? [];
  return (
    <div className="blog" aria-label={t('Blog')}>
      <div className="blog-col">
        {q.isPending ? (
          <div className="dskel posts" aria-label={t('Loading')}>
            <i />
            <i />
            <i />
          </div>
        ) : null}
        {q.error && !posts.length ? (
          <div className="dmsg bad" role="alert">
            {t('Cannot read the blog: ')}
            {errorMessage(q.error, t('nothing was read'))}{' '}
            <button type="button" className="linkbtn" onClick={() => void q.refetch()}>
              {t('Retry')}
            </button>
          </div>
        ) : null}
        {!q.isPending && !q.error && !posts.length ? (
          <div className="dmsg">
            {t(
              'Nothing to summarise yet: when agents write docs, open or merge PRs, or need you, a post appears here every day.',
            )}
          </div>
        ) : null}
        {posts.map((p) =>
          p.kind === 'meeting' ? (
            <Meeting key={p.id} p={p} onOpen={onOpen} />
          ) : (
            <Daily key={p.id} p={p} types={types} onOpen={onOpen} />
          ),
        )}
        {q.hasNextPage ? (
          <button
            type="button"
            className="dbtn older"
            disabled={q.isFetchingNextPage}
            onClick={() => void q.fetchNextPage()}
          >
            {q.isFetchingNextPage ? t('Reading older posts…') : t('Older')}
          </button>
        ) : posts.length ? (
          <div className="dmsg">{t('Nothing older')}</div>
        ) : null}
        {q.error && posts.length ? (
          <div className="dmsg bad">
            {t('Older posts could not be read: ')}
            {errorMessage(q.error, t('nothing was read'))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
