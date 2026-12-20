'use client';

import type { Board, DocDetail, DocItem, DocTypeInfo } from '@shared/types';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { useShell } from '@/components/shell-context';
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
  /** The space name, for a doc in 未归类. */
  spaceName: string;
  onSelect: (id: string) => void;
  onOpenIssue: (id: string) => void;
  onBack: () => void;
};

const HOW: Record<string, string> = { manual: '手动挂的', ticket: '按单号', author: '按写它的对话', cwd: '按目录' };

/** The requirement picker behind 挂到需求…: requirements, 放到未归类, 放回自动归类 (only after a manual move). */
export function linkChoices(board: Board | undefined, doc: Pick<DocItem, 'project_id' | 'requirement'>) {
  const reqs = (board?.projects ?? [])
    .filter((p) => !p.archived)
    .map((p) => ({ value: `p:${p.id}`, label: projectName(p), icon: <span className="sq" style={{ background: p.color || '#738496' }} />, sub: p.id === doc.project_id ? '当前' : undefined }));
  const other = [{ value: 'inbox', label: '放到未归类', sub: !doc.project_id ? '当前' : undefined }];
  if (doc.requirement?.how === 'manual') other.push({ value: 'auto', label: '放回自动归类', sub: undefined });
  return [
    { label: '需求', items: reqs },
    { label: '其它', items: other },
  ];
}

/** The body of a POST /link for a picker value. */
export function linkBody(value: string) {
  if (value === 'auto') return { unlink: true };
  if (value === 'inbox') return { project_id: 'inbox' };
  return { project_id: value.replace(/^p:/, '') };
}

/** D1's reader (column colour, radius 12) and, on wide screens, its right rail (目录, 关联任务, 同一需求下的其它文档, 修改历史). */
export function DocPane({ id, board, fromTree, types, spaceName, onSelect, onOpenIssue, onBack }: Props) {
  const q = useDocDetail(id);
  const { pick, fixture } = useShell();
  const act = useAction(fixture);
  const qc = useQueryClient();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [frameHash, setFrameHash] = useState<{ id: string; hash: string }>({ id: '', hash: '' });
  const d: DocDetail | undefined = q.data;
  const doc = d?.doc ?? fromTree;
  const notFound = q.error instanceof ApiError && q.error.status === 404;
  // 全屏: the same reader grows into a large box over the page; Esc or ✕ shrinks it back
  // remembered per doc, so picking another doc leaves full screen without an effect
  const [fullId, setFullId] = useState('');
  const full = fullId === id;
  const setFull = (v: boolean | ((was: boolean) => boolean)) => setFullId((typeof v === 'function' ? v(full) : v) ? id : '');
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setFullId("");
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [full]);

  if (!doc) {
    return (
      <article className="dreader" aria-busy={q.isPending}>
        <button type="button" className="dback" onClick={onBack}>
          ← 页面
        </button>
        {q.isPending ? (
          <div className="dskel big" aria-label="正在加载">
            <i />
            <i />
            <i />
          </div>
        ) : (
          <div className="dempty" role={q.error ? 'alert' : undefined}>
            <h3>{notFound ? '找不到这篇文档' : '读不到这篇文档'}</h3>
            <p>{notFound ? '它可能已被删除或移走，下一次收录后会从列表里消失。' : errorMessage(q.error, '没有读到')}</p>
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
  const model = doc.author?.model || (doc.author?.name !== '你' ? doc.author?.name : '') || '';
  const link = (anchor: HTMLElement) =>
    pick({
      anchor,
      title: '挂到需求',
      placeholder: '搜需求',
      groups: linkChoices(board, doc),
      onPick: (v) => {
        const target = v.startsWith('p:') ? projectName(projectById(board, v.slice(2))) : '';
        void act(() => linkDoc(doc.id, linkBody(v)), {
          ok: v === 'auto' ? '已放回自动归类' : v === 'inbox' ? '已放到未归类' : `已挂到「${target}」`,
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
  const hash = frameHash.id === doc.id && frameHash.hash ? `#${encodeURIComponent(frameHash.hash)}` : '';

  return (
    <>
      {full ? <div className="dfull-backdrop" aria-hidden="true" onClick={() => setFull(false)} /> : null}
      <article
        className={['dreader', isHtml && 'html', full && 'full'].filter(Boolean).join(' ')}
        aria-label={doc.title}
        role={full ? 'dialog' : undefined}
        aria-modal={full ? true : undefined}
      >
        <button type="button" className="dback" onClick={onBack}>
          ← 页面
        </button>
        <div className="dhead">
          <TypeChip types={tps} type={doc.type} label={doc.type_label} />
          <span className="dpath" title={doc.path}>
            {tildePath(doc.path) || doc.rel}
          </span>
          <span className="grow" />
          {openUrl ? (
            <a className="dbtn" href={openUrl} target="_blank" rel="noopener noreferrer" title="在新标签页打开原文件（只读内容端口）">
              打开原文件
            </a>
          ) : (
            <button type="button" className="dbtn" disabled title="这篇文档没有可打开的地址">
              打开原文件
            </button>
          )}
          <button type="button" className="dbtn" aria-haspopup="dialog" onClick={(e) => link(e.currentTarget)}>
            挂到需求…
          </button>
          <button type="button" className="dbtn dfull-btn" aria-pressed={full} title={full ? '退出全屏（Esc）' : '全屏看这篇文档'} onClick={() => setFull((v) => !v)}>
            {full ? '✕ 退出全屏' : '⤢ 全屏'}
          </button>
        </div>
        <h2 className="dt">{doc.title}</h2>
        <div className="dby">
          <DocAvatar author={doc.author} />
          <span>
            {[model || '你', model && doc.author?.session_title ? `对话「${doc.author.session_title}」写的` : '', dayText(when)].filter(Boolean).join(' · ')}
            {' · 需求 '}
            {proj ? (
              <a href={`/project?id=${encodeURIComponent(proj.id)}`} title={doc.requirement?.evidence || HOW[doc.requirement?.how ?? ''] || undefined}>
                {projectName(proj)}
              </a>
            ) : (
              <span title={spaceName ? `${spaceName} 的未归类` : undefined}>未归类</span>
            )}
            {doc.ref_count ? ` · 被 ${doc.ref_count} 个任务引用` : ''}
          </span>
        </div>
        <div className="drule" />
        {q.isPending ? (
          <div className="dskel big" aria-label="正在加载正文">
            <i />
            <i />
            <i />
          </div>
        ) : q.error ? (
          <div className="dempty" role="alert">
            <h3>{notFound ? '找不到这篇文档' : '正文读不到'}</h3>
            <p>{notFound ? '它可能已被删除或移走。' : errorMessage(q.error, '没有读到')}</p>
          </div>
        ) : isHtml ? (
          frame ? (
            <div className="dframe">
              <iframe key={doc.id} title={doc.title} src={frame + hash} sandbox={frameSandbox(frame)} referrerPolicy="no-referrer" />
            </div>
          ) : (
            <div className="dempty">
              <h3>这页是 HTML，要在只读内容端口里看</h3>
              <p>内容端口没有开（设置里的 content port），可以用「打开原文件」在新标签页看。</p>
            </div>
          )
        ) : d?.body_html ? (
          // body_html is rendered and escaped by the server (docs/api-v2.md: Markdown / text rendered and escaped)
          <div className="docbody" ref={bodyRef} dangerouslySetInnerHTML={{ __html: d.body_html }} />
        ) : (
          <div className="dempty">
            <p>这篇文档是空的。</p>
          </div>
        )}
      </article>
      {d ? (
        <aside className="drail" aria-label="文档信息">
          <section>
            <h3>目录</h3>
            {d.toc.length ? (
              d.toc.map((t, i) => (
                <button key={`${t.anchor ?? ''}:${i}`} type="button" className="ri toc" style={{ paddingLeft: 4 + Math.max(0, t.level - 1) * 12 }} disabled={!t.anchor} onClick={() => jump(t.anchor)}>
                  <span className="rt">{t.text}</span>
                </button>
              ))
            ) : (
              <div className="rn">没有标题</div>
            )}
          </section>
          <section>
            <h3>关联任务</h3>
            {d.linked_issues.length ? (
              d.linked_issues.map((li) => {
                const it = issueById(board, li.id);
                const how = li.how === 'linked' ? '挂上的' : li.how === 'wrote' ? '写过它' : '读过它';
                return (
                  <button key={li.id} type="button" className="ri" title={`${how} · ${colLabel(li.column)}`} onClick={() => onOpenIssue(li.id)}>
                    <span className="rk">{(it && taskId(it)) || li.id}</span>
                    <span className="rt">{li.title}</span>
                  </button>
                );
              })
            ) : (
              <div className="rn">还没有任务引用它</div>
            )}
          </section>
          <section>
            <h3>同一需求下的其它文档</h3>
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
              <div className="rn">{doc.project_id ? '没有别的文档' : '没挂需求'}</div>
            )}
          </section>
          <section>
            <h3>修改历史</h3>
            {d.history.map((h, i) => (
              <div key={`${h.sha}:${i}`} className="rh" title={h.sha || undefined}>
                <span className="rd">{dateText(h.at)}</span>
                <span className="rt">{[h.who, h.text].filter(Boolean).join(' · ')}</span>
              </div>
            ))}
            {d.copies.length ? <div className="rn">另有 {d.copies.length} 份相同内容的副本</div> : null}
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
  return /^http:\/\/[^/]+\/p\//.test(url) ? 'allow-scripts allow-popups allow-same-origin' : 'allow-scripts allow-popups';
}
