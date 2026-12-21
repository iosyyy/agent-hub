'use client';

import type { Board, DocDetail, DocItem, DocTypeInfo } from '@shared/types';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { t } from '@/i18n';
import { ApiError, linkDoc } from '@/lib/api';
import { colLabel, issueById, projectById, projectName, taskId } from '@/lib/board';
import { dateText, dayText, tildePath } from '@/lib/docs';
import { errorMessage, useAction } from '@/lib/mutations';
import { useDocDetail } from '@/lib/queries';
import { docFrameUrl, safeUrl } from '@/lib/urls';

import { DocAvatar, TypeChip } from './bits';
import { docHref } from './DocTree';

type Props = {
  id: string;
  board: Board | undefined;
  /** The doc as the tree has it: shown at once while the detail loads. */
  fromTree: DocItem | undefined;
  types: DocTypeInfo[] | undefined;
  /** The space name, for a doc in Unsorted. */
  spaceName: string;
  onSelect: (id: string) => void;
  onOpenIssue: (id: string) => void;
  onBack: () => void;
};

const HOW: Record<string, string> = {
  get manual() {
    return t('linked by hand');
  },
  get ticket() {
    return t('by ticket');
  },
  get author() {
    return t('by the conversation that wrote it');
  },
  get cwd() {
    return t('by directory');
  },
};

/** The requirement picker behind Link to a requirement…: requirements, Move to Unsorted, Back to automatic (only after a manual move). */
export function linkChoices(
  board: Board | undefined,
  doc: Pick<DocItem, 'project_id' | 'requirement'>,
) {
  const reqs = (board?.projects ?? [])
    .filter((p) => !p.archived)
    .map((p) => ({
      value: `p:${p.id}`,
      label: projectName(p),
      icon: <span className="sq" style={{ background: p.color || '#738496' }} />,
      sub: p.id === doc.project_id ? t('current') : undefined,
    }));
  const other = [
    {
      value: 'inbox',
      label: t('Move to Unsorted'),
      sub: !doc.project_id ? t('current') : undefined,
    },
  ];
  if (doc.requirement?.how === 'manual')
    other.push({ value: 'auto', label: t('Back to automatic'), sub: undefined });
  return [
    { label: t('Requirements'), items: reqs },
    { label: t('Others'), items: other },
  ];
}

/** The body of a POST /link for a picker value. */
export function linkBody(value: string) {
  if (value === 'auto') return { unlink: true };
  if (value === 'inbox') return { project_id: 'inbox' };
  return { project_id: value.replace(/^p:/, '') };
}

/** D1's reader (column colour, radius 12) and, on wide screens, its right rail (Contents, Linked tasks, Other docs in this requirement, History). */
export function DocPane({
  id,
  board,
  fromTree,
  types,
  spaceName,
  onSelect,
  onOpenIssue,
  onBack,
}: Props) {
  const q = useDocDetail(id);
  const { pick, fixture } = useShell();
  const act = useAction(fixture);
  const qc = useQueryClient();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [frameHash, setFrameHash] = useState<{ id: string; hash: string }>({ id: '', hash: '' });
  const d: DocDetail | undefined = q.data;
  const doc = d?.doc ?? fromTree;
  const notFound = q.error instanceof ApiError && q.error.status === 404;
  // Full screen: the same reader grows into a large box over the page; Esc or ✕ shrinks it back
  // remembered per doc, so picking another doc leaves full screen without an effect
  const [fullId, setFullId] = useState('');
  const full = fullId === id;
  const setFull = (v: boolean | ((was: boolean) => boolean)) =>
    setFullId((typeof v === 'function' ? v(full) : v) ? id : '');
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setFullId('');
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [full]);

  if (!doc) {
    return (
      <article className="dreader" aria-busy={q.isPending}>
        <button type="button" className="dback" onClick={onBack}>
          {t('← Pages')}
        </button>
        {q.isPending ? (
          <div className="dskel big" aria-label={t('Loading')}>
            <i />
            <i />
            <i />
          </div>
        ) : (
          <div className="dempty" role={q.error ? 'alert' : undefined}>
            <h3>{notFound ? t('Doc not found') : t('Cannot read this doc')}</h3>
            <p>
              {notFound
                ? t('It may have been deleted or moved; it leaves the list after the next scan.')
                : errorMessage(q.error, t('nothing was read'))}
            </p>
          </div>
        )}
      </article>
    );
  }

  const tps = d?.types ?? types;
  const proj = projectById(board, doc.project_id);
  const contentPort = board?.capabilities?.content_port;
  const frame = docFrameUrl(d?.frame_url || doc.url, contentPort);
  const openUrl = safeUrl(doc.url);
  const isHtml = !!d && d.body_html == null;
  const when = doc.author?.at || doc.date;
  const model = doc.author?.model || (doc.author?.name !== t('you') ? doc.author?.name : '') || '';
  const link = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: t('Link to a requirement'),
      placeholder: t('Search requirements'),
      groups: linkChoices(board, doc),
      onPick: (v) => {
        const target = v.startsWith('p:') ? projectName(projectById(board, v.slice(2))) : '';
        void act(() => linkDoc(doc.id, linkBody(v)), {
          ok:
            v === 'auto'
              ? t('Moved back to automatic grouping')
              : v === 'inbox'
                ? t('Moved to Unsorted')
                : t('Linked to "{target}"', { target }),
          then: () => {
            void qc.invalidateQueries({ queryKey: ['docs'] });
            void qc.invalidateQueries({ queryKey: ['doc2', doc.id] });
          },
        });
      },
    });
  const jump = (anchor: string | null) => {
    if (!anchor) return;
    if (isHtml) {
      setFrameHash({ id: doc.id, hash: anchor });
      return;
    }
    const el = bodyRef.current?.querySelector(`#${CSS.escape(anchor)}`);
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  const hash =
    frameHash.id === doc.id && frameHash.hash ? `#${encodeURIComponent(frameHash.hash)}` : '';

  return (
    <>
      {full ? (
        <div className="dfull-backdrop" aria-hidden="true" onClick={() => setFull(false)} />
      ) : null}
      <article
        className={['dreader', isHtml && 'html', full && 'full'].filter(Boolean).join(' ')}
        aria-label={doc.title}
        role={full ? 'dialog' : undefined}
        aria-modal={full ? true : undefined}
      >
        <button type="button" className="dback" onClick={onBack}>
          {t('← Pages')}
        </button>
        <div className="dhead">
          <TypeChip types={tps} type={doc.type} label={doc.type_label} />
          <span className="dpath" title={doc.path}>
            {tildePath(doc.path) || doc.rel}
          </span>
          <span className="grow" />
          {openUrl ? (
            <a
              className="dbtn"
              href={openUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={t('Open the original file in a new tab (read-only content port)')}
            >
              {t('Open the original')}
            </a>
          ) : (
            <button
              type="button"
              className="dbtn"
              disabled
              title={t('This doc has no address to open')}
            >
              {t('Open the original')}
            </button>
          )}
          <button
            type="button"
            className="dbtn"
            aria-haspopup="dialog"
            onClick={(e) => link(e.currentTarget)}
          >
            {t('Link to a requirement…')}
          </button>
          <button
            type="button"
            className="dbtn dfull-btn"
            aria-pressed={full}
            title={full ? t('Exit full screen (Esc)') : t('Read this doc full screen')}
            onClick={() => setFull((v) => !v)}
          >
            {full ? t('✕ Exit full screen') : t('⤢ Full screen')}
          </button>
        </div>
        <h2 className="dt">{doc.title}</h2>
        <div className="dby">
          <DocAvatar author={doc.author} />
          <span>
            {[
              model || t('you'),
              model && doc.author?.session_title
                ? t('written by the conversation "{session_title}"', {
                    session_title: doc.author.session_title,
                  })
                : '',
              dayText(when),
            ]
              .filter(Boolean)
              .join(' · ')}
            {t(' · requirement ')}
            {proj ? (
              <a
                href={`/project?id=${encodeURIComponent(proj.id)}`}
                title={doc.requirement?.evidence || HOW[doc.requirement?.how ?? ''] || undefined}
              >
                {projectName(proj)}
              </a>
            ) : (
              <span title={spaceName ? t('Unsorted in {spaceName}', { spaceName }) : undefined}>
                {t('Unsorted')}
              </span>
            )}
            {doc.ref_count
              ? t(' · referenced by {ref_count} tasks', { ref_count: doc.ref_count })
              : ''}
          </span>
        </div>
        <div className="drule" />
        {q.isPending ? (
          <div className="dskel big" aria-label={t('Loading the text')}>
            <i />
            <i />
            <i />
          </div>
        ) : q.error ? (
          <div className="dempty" role="alert">
            <h3>{notFound ? t('Doc not found') : t('Cannot read the text')}</h3>
            <p>
              {notFound
                ? t('It may have been deleted or moved.')
                : errorMessage(q.error, t('nothing was read'))}
            </p>
          </div>
        ) : isHtml ? (
          frame ? (
            <div className="dframe">
              <iframe
                key={doc.id}
                title={doc.title}
                src={frame + hash}
                sandbox={frameSandbox(frame)}
                referrerPolicy="no-referrer"
              />
            </div>
          ) : (
            <div className="dempty">
              <h3>{t('This page is HTML and is shown through the read-only content port')}</h3>
              <p>
                {t(
                  'The content port is not open (content port in the settings); use "Open the original" to read it in a new tab.',
                )}
              </p>
            </div>
          )
        ) : d?.body_html ? (
          // body_html is rendered and escaped by the server (docs/api-v2.md: Markdown / text rendered and escaped)
          <div
            className="docbody"
            ref={bodyRef}
            dangerouslySetInnerHTML={{ __html: d.body_html }}
          />
        ) : (
          <div className="dempty">
            <p>{t('This doc is empty.')}</p>
          </div>
        )}
      </article>
      {d ? (
        <aside className="drail" aria-label={t('Doc info')}>
          <section>
            <h3>{t('Contents')}</h3>
            {d.toc.length ? (
              d.toc.map((tv, i) => (
                <button
                  key={`${tv.anchor ?? ''}:${i}`}
                  type="button"
                  className="ri toc"
                  style={{ paddingLeft: 4 + Math.max(0, tv.level - 1) * 12 }}
                  disabled={!tv.anchor}
                  onClick={() => jump(tv.anchor)}
                >
                  <span className="rt">{tv.text}</span>
                </button>
              ))
            ) : (
              <div className="rn">{t('No headings')}</div>
            )}
          </section>
          <section>
            <h3>{t('Linked tasks')}</h3>
            {d.linked_issues.length ? (
              d.linked_issues.map((li) => {
                const it = issueById(board, li.id);
                const how =
                  li.how === 'linked'
                    ? t('linked')
                    : li.how === 'wrote'
                      ? t('wrote it')
                      : t('read it');
                return (
                  <button
                    key={li.id}
                    type="button"
                    className="ri"
                    title={`${how} · ${colLabel(li.column)}`}
                    onClick={() => onOpenIssue(li.id)}
                  >
                    <span className="rk">{(it && taskId(it)) || li.id}</span>
                    <span className="rt">{li.title}</span>
                  </button>
                );
              })
            ) : (
              <div className="rn">{t('No task references it yet')}</div>
            )}
          </section>
          <section>
            <h3>{t('Other docs in the same requirement')}</h3>
            {d.siblings.length ? (
              d.siblings.map((s) => (
                <a
                  key={s.id}
                  className="ri"
                  href={docHref(s.id)}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                    e.preventDefault();
                    onSelect(s.id);
                  }}
                >
                  <TypeChip types={tps} type={s.type} label={s.type_label} />
                  <span className="rt">{s.title}</span>
                </a>
              ))
            ) : (
              <div className="rn">
                {doc.project_id ? t('No other docs') : t('Not linked to a requirement')}
              </div>
            )}
          </section>
          <section>
            <h3>{t('History')}</h3>
            {d.history.map((h, i) => (
              <div key={`${h.sha}:${i}`} className="rh" title={h.sha || undefined}>
                <span className="rd">{dateText(h.at)}</span>
                <span className="rt">{[h.who, h.text].filter(Boolean).join(' · ')}</span>
              </div>
            ))}
            {d.copies.length ? (
              <div className="rn">
                {t('{n} more copies with the same content', { n: d.copies.length })}
              </div>
            ) : null}
          </section>
        </aside>
      ) : null}
    </>
  );
}

/** Docs run sandboxed with no origin. A progress page (/p/<id>/ on the read-only content port) keeps that port's
 *  origin so it can read its own progress.jsonl / config.json next to it; that origin is not the app's (another
 *  port), so it still cannot reach the board's API or storage. */
export function frameSandbox(url: string): string {
  return /^http:\/\/[^/]+\/p\//.test(url)
    ? 'allow-scripts allow-popups allow-same-origin'
    : 'allow-scripts allow-popups';
}
