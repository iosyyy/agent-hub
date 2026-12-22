'use client';

import './today.css';

import { Button } from '@agent-hub/ui';
import type { TodayDone, TodayNeed, TodayRunning } from '@shared/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useShallow } from 'zustand/react/shallow';

import { t } from '@/i18n';
import { ago } from '@/lib/board';
import { useAction } from '@/lib/mutations';
import { useBoard } from '@/lib/queries';
import { issuePanelHref, useUrlState } from '@/lib/url-state';
import { Avatar, FixtureTag, IssueTitle } from '@/views/bits';

import { COST_HREF } from './nav';
import { Row, Rows, Section } from './Section';
import {
  DONE_ROWS,
  doneStatus,
  getToday,
  hourBars,
  markTodaySeen,
  needLine,
  progressText,
  sinceText,
  usd,
} from './today';

export const TODAY_POLL_MS = 10_000;

/** GET /api/v2/today for the chosen project, refreshed every 10 s while the tab is visible. Sample data (no server)
 *  has no Today. */
export function useToday(space: string, enabled: boolean) {
  return useQuery({
    queryKey: ['today', space],
    queryFn: ({ signal }) => getToday(space, undefined, signal),
    enabled,
    refetchInterval: TODAY_POLL_MS,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

/** /today (design T1): what changed since the user last looked. Five numbers, then Needs you, Done, Running and
 *  today's spend. "Mark all as seen" moves the time the page counts from; opening the page does not. */
export function TodayView() {
  const { data } = useBoard();
  const fixture = !!data?.fixture;
  const loaded = !!data;
  const s = useUrlState(useShallow((x) => ({ space: x.space, skin: x.skin, fixture: x.fixture })));
  const q = useToday(s.space, loaded && !fixture);
  const qc = useQueryClient();
  const act = useAction(fixture);
  const d = q.data;
  const now = d?.now ?? data?.board.now ?? 0;
  const open = (id: string) => issuePanelHref(id, s);
  const seen = () =>
    act(() => markTodaySeen(), {
      ok: t('Marked as seen'),
      then: () => void qc.invalidateQueries({ queryKey: ['today'] }),
    });
  const c = d?.counts;
  const num = (v: number | undefined) => (c ? String(v ?? 0) : '–');
  const bars = hourBars(d?.spend.hours, now);

  const need = (n: TodayNeed, i: number) => {
    const line = needLine(n);
    return (
      <Row
        key={`${n.kind}:${n.issue_id}:${i}`}
        kind={n.kind}
        tone={line.tone}
        status={line.status}
        right={
          <Button href={open(n.issue_id)} title={n.title || undefined}>
            {t('Take a look')}
          </Button>
        }
      >
        {line.text}
        {line.code ? (
          <>
            {' '}
            <code>{line.code}</code>
          </>
        ) : null}
      </Row>
    );
  };
  const done = (x: TodayDone) => {
    const st = doneStatus(x);
    return (
      <Row
        key={`${x.kind}:${x.issue_id}`}
        kind={x.kind}
        tone={st.tone}
        status={st.status}
        right={ago(x.at, now)}
      >
        <a className="td-link" href={open(x.issue_id)}>
          {x.key ? `${x.key} ` : ''}
          <IssueTitle title={x.title} />
          {x.pr?.number ? ` · PR #${x.pr.number}` : ''}
        </a>
      </Row>
    );
  };
  const running = (r: TodayRunning) => (
    <Row
      key={r.issue_id}
      kind="running"
      tone="none"
      status={
        <>
          <Avatar model={r.model} vendor={r.vendor} />
          {progressText(r.progress)}
        </>
      }
      right={ago(r.last_at, now)}
    >
      <a className="td-link" href={open(r.issue_id)}>
        {r.key ? `${r.key} ` : ''}
        <IssueTitle title={r.title} />
      </a>
      {r.status ? <span className="td-sub">{r.status}</span> : null}
    </Row>
  );

  return (
    <div className="td" data-today={d ? 'ready' : q.isError ? 'error' : 'loading'}>
      <div className="td-top">
        <h1>{t('Today')}</h1>
        <span className="td-since">{d ? sinceText(d.seen_at, now) : ''}</span>
        <FixtureTag on={fixture} />
        <span className="td-act">
          <Button onClick={seen} disabled={!d}>
            {t('Mark all as seen')}
          </Button>
        </span>
      </div>
      {fixture ? (
        <p className="td-note">{t('Sample data has no Today. Start Agent Hub to see yours')}</p>
      ) : q.isError ? (
        <p className="td-note" role="alert">
          {q.error instanceof Error ? q.error.message : t("Can't reach Agent Hub")}
        </p>
      ) : null}
      <div className="td-tiles">
        <div className="td-tile warn" data-count="needs">
          <b>{num(c?.needs)}</b>
          <span>{t('Needs you')}</span>
        </div>
        <div className="td-tile" data-count="running">
          <b>{num(c?.running)}</b>
          <span>{t('Running now')}</span>
        </div>
        <div className="td-tile ok" data-count="done">
          <b>{num(c?.done)}</b>
          <span>{t('Got done')}</span>
        </div>
        <div className="td-tile bad" data-count="stuck">
          <b>{num(c?.stuck)}</b>
          <span>{t('Maybe stuck')}</span>
        </div>
        <div
          className="td-tile"
          data-count="spend"
          title={t('All agents on this machine, at list prices')}
        >
          <b>{c ? usd(c.spend_usd) : '–'}</b>
          <span>{t("Today's spend")}</span>
        </div>
      </div>
      <div className="td-grid">
        <Section id="needs" title={t('Needs you')} dot="warn">
          <Rows
            items={d?.needs ?? []}
            render={need}
            empty={d ? t('Nothing needs you') : undefined}
          />
        </Section>
        <Section id="done" title={t('Got done')} dot="ok">
          <Rows
            items={d?.done ?? []}
            first={DONE_ROWS}
            render={done}
            empty={d ? t('Nothing new since then') : undefined}
          />
        </Section>
        <Section id="running" title={t('Running now')}>
          <Rows
            items={d?.running ?? []}
            render={running}
            empty={d ? t('No agent is running') : undefined}
          />
        </Section>
        <Section
          id="spend"
          title={
            d ? t("Today's spend · {usd}", { usd: usd(d.spend.total_usd) }) : t("Today's spend")
          }
        >
          {bars.length ? (
            <div className="td-bars" role="img" aria-label={t('Spend by hour')}>
              {bars.map((b) => (
                <i
                  key={b.hour}
                  className={b.ahead ? 'ahead' : undefined}
                  style={{ height: `${b.pct}%` }}
                />
              ))}
            </div>
          ) : null}
          {d ? (
            <div className="td-by" title={t('All agents on this machine, at list prices')}>
              {d.spend.by.length
                ? d.spend.by.map((p) => `${p.label} ${usd(p.usd)}`).join(' · ')
                : d.spend.scanning
                  ? t('Counting usage for the first time…')
                  : t('Nothing spent today')}
              <a href={COST_HREF}>{t('See details')} →</a>
            </div>
          ) : null}
        </Section>
      </div>
    </div>
  );
}
