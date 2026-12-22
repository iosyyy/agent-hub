'use client';

import './docs.css';

import type { Board, DocDetail, DocItem, Pr } from '@shared/types';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useRef, useState } from 'react';

import { useShell } from '@/components/shell-context';
import { prTime } from '@/features/prs/prs';
import { t } from '@/i18n';
import { ApiError, linkDoc } from '@/lib/api';
import { colLabel, issueById, projectById, projectName, taskId } from '@/lib/board';
import { dateText, shortPath, typeWord, whenText, writtenAt } from '@/lib/docs';
import { errorMessage, useAction } from '@/lib/mutations';
import { useDocDetail } from '@/lib/queries';
import { docFrameUrl, safeUrl } from '@/lib/urls';

import { docHref } from './DocTree';

type Props = {
  id: string;
  board: Board | undefined;
  /** The doc as the tree has it: shown at once while the detail loads. */
  fromTree: DocItem | undefined;
  now: number;
  /** The space name, for a doc with no requirement. */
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
    return t('by author conversation');
  },
};

/** The requirement picker behind File under…: requirements, No requirement, Back to automatic (only after a manual move). */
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
      label: t('No requirement'),
      sub: !doc.project_id ? t('current') : undefined,
    },
  ];
  if (doc.requirement?.how === 'manual')
    other.push({ value: 'auto', label: t('Set to auto'), sub: undefined });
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

const PR_ROWS = 5;

/** The reader (design U2): type, task ID, author, time and path in one line with the three actions; the title; the
 *  body; and at the right (under the body where there is no room) the contents, what the doc belongs to, the other docs
 *  of its requirement and its history. */
export function DocPane({ id, board, now, fromTree, spaceName, onSelect, onOpenIssue, onBack }: Props) {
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

  const failed = (
    <div className="dempty" role="alert">
      <h3>{notFound ? t('Doc not found') : t('Couldn\'t load doc')}</h3>
      <p>{notFound ? t('It may have been moved or deleted') : errorMessage(q.error, t('empty response'))}</p>
    </div>
  );
  const loading = (
    <div className="dskel big" aria-label={t('Loading…')}>
      <i />
      <i />
      <i />
    </div>
  );
  const back = (
    <button type="button" className="dback" onClick={onBack}>
      {t('← Pages')}
    </button>
  );
  if (!doc)
    return (
      <article className="dreader" aria-busy={q.isPending}>
        {back}
        {q.isPending ? loading : failed}
      </article>
    );

  const contentPort = board?.capabilities?.content_port;
  const frame = docFrameUrl(d?.frame_url || doc.url, contentPort);
  const openUrl = safeUrl(doc.url);
  const isHtml = !!d && d.body_html == null;
  const task = issueById(board, doc.task?.id);
  const taskKey = doc.task?.key || (task ? taskId(task) : '');
  const model = doc.author?.session_id ? doc.author.model || doc.author.name : '';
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
              ? t('Grouping set to auto')
              : v === 'inbox'
                ? t('Requirement removed')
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
  const facts = [
    taskKey ? (
      <button key="task" type="button" className="dtask" onClick={() => onOpenIssue(doc.task!.id)}>
        {taskKey}
      </button>
    ) : null,
    model ? (
      <span
        key="by"
        title={
          doc.author.session_title ? t('by "{session_title}"', { session_title: doc.author.session_title }) : undefined
        }
      >
        {model}
      </span>
    ) : null,
    whenText(writtenAt(doc), now, true),
    <span key="path" title={doc.path || undefined}>
      {shortPath(doc)}
    </span>,
  ].filter(Boolean);

  return (
    <>
      {full ? <div className="dfull-backdrop" aria-hidden="true" onClick={() => setFull(false)} /> : null}
      <article
        className={['dreader', isHtml && 'html', full && 'full'].filter(Boolean).join(' ')}
        aria-label={doc.title}
        role={full ? 'dialog' : undefined}
        aria-modal={full ? true : undefined}
      >
        {back}
        <div className="dhead">
          <span className="dtchip" data-type={doc.type}>
            {typeWord(doc.type, doc.type_label)}
          </span>
          <span className="dmeta">
            {facts.map((x, n) => (
              <Fragment key={n}>
                {n ? ' · ' : ''}
                {x}
              </Fragment>
            ))}
          </span>
          <span className="dacts">
            <button
              type="button"
              className="dact"
              aria-pressed={full}
              title={full ? t('Exit full screen (Esc)') : t('Full screen')}
              onClick={() => setFull((v) => !v)}
            >
              {full ? t('✕ Exit full screen') : t('⤢ Full screen')}
            </button>
            {openUrl ? (
              <a
                className="dact"
                href={openUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={t('Open original in a new tab')}
              >
                {t('Open the original')}
              </a>
            ) : (
              <button type="button" className="dact" disabled title={t('This doc has no URL')}>
                {t('Open the original')}
              </button>
            )}
            <button type="button" className="dact" aria-haspopup="dialog" onClick={(e) => link(e.currentTarget)}>
              {t('File under…')}
            </button>
          </span>
        </div>
        <h2 className="dt">{doc.title}</h2>
        <div className="dcols">
          <div className="dmain">
            {q.isPending ? (
              loading
            ) : q.error && !d ? (
              failed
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
                  <h3>{t('HTML page, shown via the content port')}</h3>
                  <p>{t('Content port is off. Use "Open the original"')}</p>
                </div>
              )
            ) : d?.body_html ? (
              // body_html is rendered and escaped by the server (docs/api-v2.md: Markdown / text rendered and escaped)
              <div className="docbody" ref={bodyRef} dangerouslySetInnerHTML={{ __html: d.body_html }} />
            ) : (
              <div className="dempty">
                <p>{t('This doc is empty')}</p>
              </div>
            )}
          </div>
          {d ? (
            <DocRail d={d} board={board} spaceName={spaceName} onJump={jump} onSelect={onSelect} onOpenIssue={onOpenIssue} />
          ) : null}
        </div>
      </article>
    </>
  );
}

/** Contents; what the doc belongs to (its requirement, its tasks and their PRs); the other docs there; its history. */
function DocRail({
  d,
  board,
  spaceName,
  onJump,
  onSelect,
  onOpenIssue,
}: {
  d: DocDetail;
  board: Board | undefined;
  spaceName: string;
  onJump: (anchor: string | null) => void;
  onSelect: (id: string) => void;
  onOpenIssue: (id: string) => void;
}) {
  const [allPrs, setAllPrs] = useState(false);
  const doc = d.doc;
  const proj = projectById(board, doc.project_id);
  const prs = docPrs(board, d);
  return (
    <aside className="drail" aria-label={t('Doc info')}>
      <section>
        <h3>{t('Contents')}</h3>
        {d.toc.length ? (
          d.toc.map((tv, i) => (
            <button
              key={`${tv.anchor ?? ''}:${i}`}
              type="button"
              className="ri toc"
              style={{ paddingLeft: Math.max(0, tv.level - 1) * 10 }}
              disabled={!tv.anchor}
              title={tv.text}
              onClick={() => onJump(tv.anchor)}
            >
              <span className="rt">{tv.text}</span>
            </button>
          ))
        ) : (
          <div className="rn">{t('No headings')}</div>
        )}
      </section>
      <section>
        <h3>{t('Related items')}</h3>
        {proj ? (
          <a
            className="ri"
            href={`/project?id=${encodeURIComponent(proj.id)}`}
            title={doc.requirement?.evidence || HOW[doc.requirement?.how ?? ''] || undefined}
          >
            <span className="rt">{projectName(proj)}</span>
          </a>
        ) : (
          <div
            className="rn"
            title={
              doc.requirement?.evidence || (spaceName ? t('Listed under {spaceName}', { spaceName }) : undefined)
            }
          >
            {t('No requirement')}
          </div>
        )}
        {d.linked_issues.map((li) => {
          const it = issueById(board, li.id);
          const how =
            li.how === 'linked' ? t('linked') : li.how === 'wrote' ? t('wrote it') : t('read it');
          return (
            <button
              key={li.id}
              type="button"
              className="ri"
              title={`${li.title} · ${how} · ${colLabel(li.column)}`}
              onClick={() => onOpenIssue(li.id)}
            >
              <span className="rk">{(it && taskId(it)) || li.id}</span>
              <span className="rt">{li.title}</span>
            </button>
          );
        })}
        {(allPrs ? prs : prs.slice(0, PR_ROWS)).map((p) => (
          <a
            key={p.url}
            className="ri"
            href={safeUrl(p.url) || undefined}
            target="_blank"
            rel="noopener noreferrer"
            title={`${p.repo} #${p.number} · ${p.title}`}
          >
            <span className="rk">PR #{p.number}</span>
            <span className="rt">{p.title}</span>
          </a>
        ))}
        {prs.length > PR_ROWS ? (
          <button type="button" className="ri more" aria-expanded={allPrs} onClick={() => setAllPrs((x) => !x)}>
            {allPrs ? t('Show less') : t('{n} more', { n: prs.length - PR_ROWS })}
          </button>
        ) : null}
      </section>
      {d.siblings.length ? (
        <section>
          <h3>{t('Same requirement')}</h3>
          {d.siblings.map((s) => (
            <a
              key={s.id}
              className="ri"
              href={docHref(s.id)}
              title={s.title}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                onSelect(s.id);
              }}
            >
              <span className="rk dty" data-type={s.type}>
                {typeWord(s.type, s.type_label)}
              </span>
              <span className="rt">{s.title}</span>
            </a>
          ))}
        </section>
      ) : null}
      <section>
        <h3>{t('History')}</h3>
        {d.history.map((h, i) => (
          <div key={`${h.sha}:${i}`} className="rh" title={[h.sha, h.who, h.text].filter(Boolean).join(' · ')}>
            <span className="rd">{dateText(h.at)}</span>
            <span className="rt">{[h.who, h.text].filter(Boolean).join(' · ')}</span>
          </div>
        ))}
        {d.copies.length ? (
          <div className="rn">{t('{n} more copies with the same content', { n: d.copies.length })}</div>
        ) : null}
      </section>
    </aside>
  );
}

/** The PRs of the tasks a doc was linked to or written by (a task that only read it says nothing about it), newest
 *  first. */
export function docPrs(board: Board | undefined, d: Pick<DocDetail, 'linked_issues'>) {
  const seen = new Map<string, Pr>();
  for (const li of d.linked_issues)
    if (li.how !== 'read')
      for (const w of issueById(board, li.id)?.workspaces ?? []) for (const p of w.prs ?? []) seen.set(p.url, p);
  return [...seen.values()].sort((a, b) => prTime(b) - prTime(a));
}

/** Docs run sandboxed with no origin. A progress page (/p/<id>/ on the read-only content port) keeps that port's
 *  origin so it can read its own progress.jsonl / config.json next to it; that origin is not the app's (another
 *  port), so it still cannot reach the board's API or storage. */
export function frameSandbox(url: string): string {
  return /^http:\/\/[^/]+\/p\//.test(url)
    ? 'allow-scripts allow-popups allow-same-origin'
    : 'allow-scripts allow-popups';
}
