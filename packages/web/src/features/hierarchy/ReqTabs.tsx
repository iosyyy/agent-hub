'use client';

import '@/features/today/today.css';

import { Tabs } from '@agent-hub/ui';
import type { Board, DocItem, DocRef, DocTypeInfo, Issue, Project } from '@shared/types';
import { useState } from 'react';

import { docHref } from '@/features/docs/DocTree';
import { orderPrs } from '@/features/panel/PrList';
import { checksText, prKind, prStatus, prTime } from '@/features/prs/prs';
import { Row, Rows } from '@/features/today/Section';
import { t } from '@/i18n';
import { ago, DOC_KIND, repoShort, taskId } from '@/lib/board';
import { dayText, typeStyle } from '@/lib/docs';
import type { ReqPr } from '@/lib/hierarchy';
import { useDocsTree } from '@/lib/queries';
import { safeUrl } from '@/lib/urls';

import { ActivityList } from './Activity';

/** Rows of a tab before "N more" (open PRs always show). */
const TAB_ROWS = 10;

type TabId = 'activity' | 'docs' | 'prs';

/** Under the subtasks: what happened, the docs filed under the requirement, the PRs of its tasks. */
export function ReqTabs({
  board,
  p,
  tasks,
  prs,
  onOpen,
}: {
  board: Board;
  p: Project;
  tasks: Issue[];
  prs: ReqPr[];
  onOpen: (id: string) => void;
}) {
  const [tab, setTab] = useState<TabId>('activity');
  const tree = useDocsTree().data;
  // the docs space knows every doc filed here; until it answers, the ones linked by hand that the board carries
  const filed = tree?.groups.filter((g) => g.project_id === p.id).flatMap((g) => g.docs);
  const linked = new Map<string, DocRef>();
  for (const d of [...(p.docs ?? []), ...tasks.flatMap((i) => i.docs)]) linked.set(d.id, d);
  const docs: (DocItem | DocRef)[] = filed ?? [...linked.values()];
  const label = {
    activity: t('Activity'),
    docs: t('Docs {n}', { n: docs.length }),
    prs: t('PRs {n}', { n: prs.length }),
  };
  return (
    <section className="rqp-tabs">
      <Tabs
        label={t('Activity, docs and PRs')}
        active={tab}
        onChange={(id) => setTab(id as TabId)}
        items={(['activity', 'docs', 'prs'] as const).map((id) => ({ id, label: label[id] }))}
      />
      <div role="tabpanel" aria-label={label[tab]} data-tab={tab}>
        {tab === 'activity' ? (
          <div className="rlist plainlist">
            <ActivityList board={board} list={tasks} onOpen={onOpen} limit={20} />
          </div>
        ) : (
          <div className="td-sect rqp-rows">
            {tab === 'docs' ? (
              <Rows
                items={docs}
                first={TAB_ROWS}
                empty={t('No docs yet')}
                render={(d) => <DocRow key={d.id} doc={d} types={tree?.types} />}
              />
            ) : (
              <PrRows prs={prs} now={board.now} onOpen={onOpen} />
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** Title, then who wrote it, when and where it lives; the row opens the docs page on it. */
function DocRow({ doc: d, types }: { doc: DocItem | DocRef; types: DocTypeInfo[] | undefined }) {
  const full = 'type' in d ? d : null;
  const meta = full
    ? [full.author?.model || full.author?.name, dayText(full.author?.at || full.date), full.rel]
    : [];
  const kind = full
    ? typeStyle(types, full.type, full.type_label).label
    : (DOC_KIND[(d as DocRef).kind] ?? (d as DocRef).kind);
  return (
    <Row tone="none" status={full ? kind : ''} kind="doc">
      <a className="td-t" href={docHref(d.id)}>
        {d.title}
      </a>
      <div className="td-m">{full ? meta.filter(Boolean).join(' · ') : kind}</div>
    </Row>
  );
}

/** Every open PR, then the past ones newest first, with "N more" like the task panel's PR list. */
function PrRows({ prs, now, onOpen }: { prs: ReqPr[]; now: number; onOpen: (id: string) => void }) {
  const by = new Map(prs.map((x) => [x.pr.url, x]));
  const { open, past } = orderPrs(prs.map((x) => x.pr));
  return (
    <Rows
      items={[...open, ...past]}
      first={Math.max(TAB_ROWS, open.length)}
      empty={t('No PR yet')}
      render={(p) => {
        const st =
          p.state === 'CLOSED'
            ? { label: t('Closed'), tone: 'none' as const }
            : prStatus(prKind(p));
        const issue = by.get(p.url)!.issue;
        const url = safeUrl(p.url);
        const at = prTime(p);
        const title = `${repoShort(p.repo)} #${p.number}${p.title ? ` · ${p.title}` : ''}`;
        const checks = p.state === 'OPEN' ? checksText(p) : '';
        return (
          <Row
            key={p.url}
            tone={st.tone}
            status={st.label}
            kind="pr"
            right={at ? ago(at, now) : ''}
          >
            {url ? (
              <a className="td-t" href={url} target="_blank" rel="noopener noreferrer">
                {title}
              </a>
            ) : (
              <span className="td-t">{title}</span>
            )}
            <div className="td-m">
              <a
                href={`/?issue=${encodeURIComponent(issue.id)}`}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  onOpen(issue.id);
                }}
              >
                {[taskId(issue), issue.title].filter(Boolean).join(' ')}
              </a>
              {checks ? ` · ${checks}` : ''}
            </div>
          </Row>
        );
      }}
    />
  );
}
