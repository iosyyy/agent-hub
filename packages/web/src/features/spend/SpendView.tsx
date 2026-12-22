'use client';

import './spend.css';

import { Button, useSkin } from '@agent-hub/ui';
import { Segmented } from '@agent-hub/ui/components/Segmented';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { AgentLogo } from '@/components/AgentLogo';
import { t } from '@/i18n';

import { errMsg, getJson } from '../workspace-tabs/http';
import {
  chartSummary,
  dayLabel,
  LEGEND,
  maxDay,
  money,
  notCountedText,
  rangeLabel,
  RANGES,
  requirementHref,
  requirementName,
  share,
  type SpendRange,
  type SpendReport,
  stack,
  taskHref,
  tierHref,
  tokensText,
  totalLabel,
} from './spend';

const EST_TIP = (): string => t('Estimated from list prices; a subscription isn\'t billed per token');

/** The small "est." beside a figure the tool did not report itself. */
function Est({ on }: { on: boolean }) {
  return on ? (
    <span className="spd-est" title={EST_TIP()}>
      {t('est.')}
    </span>
  ) : null;
}

function Bar({ pct }: { pct: number }) {
  return (
    <span className="spd-bar" aria-hidden="true">
      <i style={{ width: `${pct}%` }} />
    </span>
  );
}

/** /spend (design T3): what the agents' conversations cost, read only. */
export function SpendView() {
  const m3 = useSkin() === 'material3';
  const [range, setRange] = useState<SpendRange>('7d');
  const q = useQuery({
    queryKey: ['spend', range],
    queryFn: () => getJson<SpendReport>(`/api/v2/spend?range=${range}`),
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.scanning ? 2000 : 60_000),
  });
  const r = q.data;
  const top = r?.totals.top_task ?? null;
  const dayMax = maxDay(r?.by_day ?? []);
  const reqMax = Math.max(0, ...(r?.by_requirement ?? []).map((x) => x.cost));
  const tierMax = Math.max(0, ...(r?.by_tier ?? []).map((x) => x.cost));
  const empty = !!r && !r.scanning && !r.totals.tokens && !r.not_counted.length;

  return (
    <div className="spd">
      <div className="spd-head">
        <h1>{t('Spend')}</h1>
        <span className="spd-grow" />
        {m3 ? (
          // Material Web buttons do not carry aria-pressed: the skin's segmented control does
          <Segmented
            small
            label={t('Range')}
            value={range}
            onChange={(id) => setRange(id as SpendRange)}
            items={RANGES.map((x) => ({ id: x, label: rangeLabel(x) }))}
          />
        ) : (
          <div className="spd-ranges" role="group" aria-label={t('Range')}>
            {RANGES.map((x) => (
              <Button
                key={x}
                variant={x === range ? 'primary' : 'secondary'}
                pressed={x === range}
                onClick={() => setRange(x)}
              >
                {rangeLabel(x)}
              </Button>
            ))}
          </div>
        )}
      </div>
      {q.isLoading ? <div className="spd-note">{t('Loading spend…')}</div> : null}
      {q.error ? (
        <div className="spd-note" role="alert">
          {t('Couldn\'t load spend: ')}
          {errMsg(q.error)}
        </div>
      ) : null}
      {r?.scanning ? (
        <div className="spd-note" role="status">
          {t('Counting usage for the first time…')}
        </div>
      ) : null}
      {r ? (
        <>
          <div className="spd-stats">
            <div className="spd-stat">
              <div className="v">
                {money(r.totals.cost)}
                <Est on={r.totals.estimated} />
              </div>
              <div className="l">{totalLabel(r.range)}</div>
            </div>
            <div className="spd-stat">
              <div className="v">
                {money(r.totals.daily_average)}
                <Est on={r.totals.estimated} />
              </div>
              <div className="l">{t('Daily average')}</div>
            </div>
            <div className="spd-stat">
              <div className="v">{tokensText(r.totals.tokens)}</div>
              <div className="l">{t('Tokens')}</div>
            </div>
            {top ? (
              <a className="spd-stat" href={taskHref(top.id)} title={top.title || top.key}>
                <div className="v">
                  {money(top.cost)}
                  <Est on={top.estimated} />
                </div>
                <div className="l">{t('Most expensive task')}</div>
              </a>
            ) : (
              <div className="spd-stat">
                <div className="v">—</div>
                <div className="l">{t('Most expensive task')}</div>
              </div>
            )}
          </div>
          <section className="spd-card" aria-label={t('Per day')}>
            <h2>{t('Per day')}</h2>
            <div className="spd-chart" role="img" aria-label={chartSummary(r)}>
              {r.by_day.map((d) => (
                <div className="spd-col" key={d.day} title={`${d.day} · ${money(d.cost)}`}>
                  <div className="spd-stack">
                    {stack(d, dayMax).map((s) => (
                      <i key={s.vendor} data-vendor={s.vendor} style={{ height: `${s.pct}%` }} />
                    ))}
                  </div>
                  <span>{dayLabel(d.day, r.range)}</span>
                </div>
              ))}
            </div>
            <div className="spd-legend">
              {LEGEND.map((l) => (
                <span key={l.vendor}>
                  <i data-vendor={l.vendor} aria-hidden="true" />
                  {l.label}
                </span>
              ))}
            </div>
          </section>
          {empty ? <div className="spd-note">{t('No usage in this range')}</div> : null}
          <div className="spd-two">
            <section className="spd-card" aria-label={t('By requirement')}>
              <h2>{t('By requirement')}</h2>
              <div className="spd-row hd">
                <span>{t('Requirement')}</span>
                <span>{t('Tasks')}</span>
                <span>{t('Tokens')}</span>
                <span>{t('Cost')}</span>
                <span />
              </div>
              {r.by_requirement.map((x) => (
                <a className="spd-row" key={x.id ?? 'unsorted'} href={requirementHref(x)}>
                  <span className="n" title={requirementName(x)}>
                    <span className="t">{requirementName(x)}</span>
                  </span>
                  <span className="m">{x.tasks}</span>
                  <span className="m">{tokensText(x.tokens)}</span>
                  <span className="c">
                    <b>{money(x.cost)}</b>
                    <Est on={x.estimated} />
                  </span>
                  <Bar pct={share(x.cost, reqMax)} />
                </a>
              ))}
            </section>
            <section className="spd-card" aria-label={t('By agent')}>
              <h2>{t('By agent')}</h2>
              <div className="spd-row hd">
                <span>{t('Profile')}</span>
                <span>{t('Conversations')}</span>
                <span>{t('Tokens')}</span>
                <span>{t('Cost')}</span>
                <span />
              </div>
              {r.by_tier.map((x) => (
                <a className="spd-row" key={x.tier} href={tierHref(x)}>
                  <span className="n" title={x.label}>
                    {x.vendor ? <AgentLogo vendor={x.vendor} size={22} /> : null}
                    <span className="t">{x.label}</span>
                  </span>
                  <span className="m">{x.conversations}</span>
                  <span className="m">{tokensText(x.tokens)}</span>
                  <span className="c">
                    <b>{money(x.cost)}</b>
                    <Est on={x.estimated} />
                  </span>
                  <Bar pct={share(x.cost, tierMax)} />
                </a>
              ))}
            </section>
          </div>
          {r.not_counted.length ? (
            <section className="spd-card spd-nc" aria-label={t('Not counted')}>
              <h2>{t('Not counted')}</h2>
              {r.not_counted.map((n) => (
                <div className="spd-ncrow" key={`${n.source}:${n.label}`}>
                  <span>{n.label}</span>
                  <span className="m">{notCountedText(n)}</span>
                </div>
              ))}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
