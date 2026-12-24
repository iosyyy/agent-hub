'use client';

import './spend.css';

import { Button, useSkin } from '@agent-hub/ui';
import { Segmented } from '@agent-hub/ui/components/Segmented';
import type { SpendHour, SpendHours } from '@shared/types';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { AgentLogo } from '@/components/AgentLogo';
import { StatStrip } from '@/components/StatStrip';
import { t } from '@/i18n';
import { useKept } from '@/lib/kept';
import { useSlidingRows } from '@/lib/motion';

import { errMsg, getJson } from '../workspace-tabs/http';
import {
  cacheHit,
  color,
  dayCols,
  fmt,
  hourCols,
  longDay,
  type Measure,
  modelValue,
  OTHER,
  peak,
  percent,
  series,
  shortDay,
  unmeasured,
} from './chart';
import {
  MEASURE_KEY,
  measureLabel,
  MEASURES,
  money,
  notCountedText,
  planPercent,
  rangeLabel,
  RANGES,
  requirementHref,
  requirementName,
  sessionHref,
  sessionName,
  share,
  type SpendRange,
  taskHref,
  tierHref,
  tokensText,
  totalLabel,
} from './spend';
import { UsageChart } from './UsageChart';
import { useSpend } from './use-spend';

const FIRST = 10; // conversations listed before "N more"
const NO_HOURS: SpendHour[] = Array.from({ length: 24 }, (_, hour) => ({
  hour,
  cost: 0,
  plan: 0,
  tokens: 0,
  models: {},
}));
const EST_TIP = (): string => t("Estimated from list prices; a subscription isn't billed per token");
const PLAN_TIP = (): string =>
  t('The share of your plans’ weekly limits it took, at what the plans cost a month');

function Bar({ pct }: { pct: number }) {
  return (
    <span className="spd-bar" aria-hidden="true">
      <i style={{ width: `${pct}%` }} />
    </span>
  );
}

/** A few choices: the skin's segmented control, or pressed buttons in Classic. */
function Choice<T extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: { id: T; label: string }[];
  onChange: (id: T) => void;
}) {
  const m3 = useSkin() === 'material3';
  // Material Web buttons do not carry aria-pressed: the skin's segmented control does
  if (m3)
    return (
      <Segmented
        small
        label={label}
        value={value}
        onChange={(id) => onChange(id as T)}
        items={items}
      />
    );
  return (
    <div className="spd-ranges" role="group" aria-label={label}>
      {items.map((x) => (
        <Button
          key={x.id}
          variant={x.id === value ? 'primary' : 'secondary'}
          pressed={x.id === value}
          onClick={() => onChange(x.id)}
        >
          {x.label}
        </Button>
      ))}
    </div>
  );
}

function Head({ cells }: { cells: string[] }) {
  return (
    <div className="spd-tr hd" role="row">
      {cells.map((x, n) => (
        <span role="columnheader" key={x || n}>
          {x}
        </span>
      ))}
    </div>
  );
}

/** /usage: what the agents' conversations used, by day or hour and model, then by model, conversation, requirement and
 *  agent; in list-price dollars, in plan quota or in tokens. Read only. */
export function SpendView() {
  const [range, setRange] = useKept<SpendRange>('ah.usage.range', RANGES, '7d');
  const [wanted, setMeasure] = useKept<Measure>(MEASURE_KEY, MEASURES, 'plan');
  const [picked, setPicked] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const q = useSpend(range);
  const r = q.data;
  // one day has no days to compare: it opens on its hours
  const day = range === 'today' ? (r?.range === 'today' ? r.to : null) : picked;
  const h = useQuery({
    // read again whenever the report has newer counts
    queryKey: ['spend', 'day', day, r?.scanned_at],
    queryFn: () => getJson<SpendHours>(`/api/v2/spend?day=${day}`),
    enabled: !!day && !r?.scanning,
    retry: false,
    placeholderData: keepPreviousData,
  });
  const quota = r?.quota ?? [];
  const rated = quota.some((v) => v.rated);
  // no quota reading on this machine: list prices are all there is
  const measure: Measure = wanted === 'plan' && r && !rated ? 'cost' : wanted;
  const month = quota.filter((v) => v.rated).reduce((n, v) => n + v.month_usd, 0);
  const byModel = r?.by_model ?? [];
  const models = [...byModel].sort((a, b) => modelValue(b, measure) - modelValue(a, measure));
  const all = series(byModel, measure);
  const every = series(byModel, 'tokens');
  const left = unmeasured(byModel, measure);
  const read = day && h.data?.day === day ? h.data : null;
  // the days stay on screen until the hours are here, then turn into them; today has one day only: its hours start empty
  const hours = read?.hours ?? (range === 'today' && day && !h.error ? NO_HOURS : null);
  const total = models.reduce((n, x) => n + modelValue(x, measure), 0);
  type Row = { cost: number; plan: number; tokens: number };
  const val = (x: Row) => x[measure];
  const most = (rows: Row[]) => Math.max(0, ...rows.map(val));
  const ranked = <T extends Row>(rows: T[]) => [...rows].sort((a, b) => val(b) - val(a));
  const convs = ranked(r?.by_session ?? []);
  const shown = more ? convs : convs.slice(0, FIRST);
  const top = r?.totals.top_task ?? null;
  const modelRows = useRef<HTMLDivElement>(null);
  const convRows = useRef<HTMLDivElement>(null);
  useSlidingRows(modelRows, models.map((x) => x.model).join());
  useSlidingRows(convRows, shown.map((x) => x.key).join());
  const hit = cacheHit(byModel);
  const best = r ? peak(r.by_day, measure) : null;
  const empty = !!r && !r.scanning && !r.updating && !r.totals.tokens && !r.not_counted.length;

  return (
    <div className="spd">
      <div className="spd-head">
        <h1>{t('Usage')}</h1>
        <span className="spd-grow" />
        <Choice
          label={t('Measure')}
          value={measure}
          onChange={setMeasure}
          items={MEASURES.filter((x) => x !== 'plan' || !r || rated).map((x) => ({
            id: x,
            label: measureLabel(x),
          }))}
        />
        <Choice
          label={t('Range')}
          value={range}
          onChange={(id) => {
            setRange(id);
            setPicked(null);
          }}
          items={RANGES.map((x) => ({ id: x, label: rangeLabel(x) }))}
        />
      </div>
      {q.isLoading ? <div className="spd-note">{t('Loading usage…')}</div> : null}
      {q.error ? (
        <div className="spd-note" role="alert">
          {t("Couldn't load usage: ")}
          {errMsg(q.error)}
        </div>
      ) : null}
      {r?.scanning ? (
        <div className="spd-note" role="status">
          {t('Counting usage for the first time…')}
        </div>
      ) : r?.updating ? (
        <div className="spd-note" role="status">
          {t('Adding the latest usage…')}
        </div>
      ) : null}
      {r ? (
        <>
          <StatStrip
            items={[
              {
                label: `${t('Plan quota')} · ${totalLabel(r.range)}`,
                ...(rated ? { num: { v: r.totals.plan, format: money } } : { value: '—' }),
                sub: rated
                  ? t('{pct} of ${usd} a month', { pct: planPercent(r.totals.plan, month), usd: month })
                  : t('No quota readings yet'),
                title: PLAN_TIP(),
              },
              {
                label: `${t('API billing')} · ${totalLabel(r.range)}`,
                num: { v: r.totals.cost, format: money },
                sub:
                  r.days > 1 && best
                    ? t('{avg} a day · peak {day}', {
                        avg: money(r.totals.daily_average),
                        day: shortDay(best.day),
                      })
                    : t('Estimated'),
                title: EST_TIP(),
              },
              {
                label: t('Tokens'),
                num: { v: r.totals.tokens, format: tokensText },
                sub:
                  hit === null
                    ? undefined
                    : t('{n}% of input from cache', { n: hit.toFixed(1) }),
              },
              {
                label: t('Most expensive task'),
                ...(top
                  ? { num: { v: measure === 'plan' ? top.plan : top.cost, format: money } }
                  : { value: '—' }),
                sub: top ? top.title || top.key : undefined,
                href: top ? taskHref(top.id) : undefined,
                title: top ? top.title || top.key : undefined,
              },
            ]}
          />
          <section className="spd-card" aria-label={day ? t('Per hour') : t('Per day')}>
            <div className="spd-ch">
              <h2>{day ? t('Per hour') : t('Per day')}</h2>
              {picked && range !== 'today' ? (
                <button type="button" className="spd-back" onClick={() => setPicked(null)}>
                  ← {longDay(picked)}
                </button>
              ) : (
                <span className="spd-hint">{day ? longDay(day) : t('Click a day for its hours')}</span>
              )}
            </div>
            {read && !read.kept ? (
              <div className="spd-note in">{t('No hourly figures for this day')}</div>
            ) : (
              <UsageChart
                cols={hours ? hourCols(hours) : dayCols(r.by_day)}
                every={every}
                all={all}
                measure={measure}
                focus={focus}
                onFocus={setFocus}
                onOpen={hours ? undefined : setPicked}
              />
            )}
            {left.length ? (
              <div className="spd-left">
                {measure === 'plan' ? t('Not drawn, no quota data:') : t('Not drawn, no price:')}{' '}
                {left.map((x) => `${x.model} ${tokensText(x.tokens)}`).join(' · ')}{' '}
                <button type="button" onClick={() => setMeasure('tokens')}>
                  {t('Show tokens')}
                </button>
              </div>
            ) : null}
          </section>
          {empty ? <div className="spd-note">{t('No usage in this range')}</div> : null}
          <section className="spd-card" aria-label={t('By model')}>
            <div className="spd-ch">
              <h2>{t('By model')}</h2>
            </div>
            <div className="spd-t models" role="table" ref={modelRows} aria-label={t('By model')}>
              <Head
                cells={[
                  t('Model'),
                  t('Input'),
                  t('Output'),
                  t('Cache read'),
                  t('Cache write'),
                  t('Tokens'),
                  t('API billing'),
                  t('Plan quota'),
                  t('Share'),
                ]}
              />
              {models.map((x) => {
                const id = x.slot === null ? OTHER : x.model;
                return (
                  <div
                    className={focus === id ? 'spd-tr on' : 'spd-tr'}
                    role="row"
                    key={x.model}
                    data-row={x.model}
                    onMouseEnter={() => setFocus(id)}
                    onMouseLeave={() => setFocus(null)}
                  >
                    <span className="n" role="cell" title={x.model}>
                      <i className="sw" style={{ background: color(x.slot) }} />
                      <span className="t">{x.model}</span>
                    </span>
                    <span role="cell">{tokensText(x.input)}</span>
                    <span role="cell">{tokensText(x.output)}</span>
                    <span role="cell">{tokensText(x.cache_read)}</span>
                    <span role="cell">{tokensText(x.cache_write)}</span>
                    <span role="cell">{tokensText(x.tokens)}</span>
                    <b role="cell" title={x.cost === null ? t('no price') : undefined}>
                      {x.free ? t('Free') : x.cost === null ? '—' : money(x.cost)}
                    </b>
                    <b
                      role="cell"
                      title={
                        x.plan === null
                          ? t('no quota data')
                          : t('{pct} of ${usd} a month', { pct: planPercent(x.plan, month), usd: month })
                      }
                    >
                      {x.free ? t('Free') : x.plan === null ? '—' : money(x.plan)}
                    </b>
                    <span role="cell">{percent(modelValue(x, measure), total)}</span>
                  </div>
                );
              })}
            </div>
          </section>
          <section className="spd-card" aria-label={t('By conversation')}>
            <div className="spd-ch">
              <h2>{t('By conversation')}</h2>
              <span className="spd-hint">{r.sessions}</span>
            </div>
            <div className="spd-t convs" role="table" ref={convRows} aria-label={t('By conversation')}>
              <Head
                cells={[
                  t('Conversation'),
                  t('Model'),
                  t('Last used'),
                  t('Tokens'),
                  t('API billing'),
                  t('Plan quota'),
                  '',
                ]}
              />
              {shown.map((x) => {
                const cells = (
                  <>
                    <span className="n" role="cell" title={sessionName(x)}>
                      {x.vendor ? <AgentLogo vendor={x.vendor} size={18} /> : null}
                      <span className="t">{sessionName(x)}</span>
                    </span>
                    <span className="m" role="cell" title={x.models.join('\n')}>
                      {x.models[0]}
                      {x.models.length > 1 ? ` +${x.models.length - 1}` : ''}
                    </span>
                    <span role="cell">{shortDay(x.last_day)}</span>
                    <span role="cell">{tokensText(x.tokens)}</span>
                    <b role="cell">{money(x.cost)}</b>
                    <b role="cell">{x.plan > 0 ? money(x.plan) : '—'}</b>
                    <Bar pct={share(val(x), most(convs))} />
                  </>
                );
                const href = sessionHref(x);
                return href ? (
                  <a className="spd-tr" role="row" key={x.key} data-row={x.key} href={href}>
                    {cells}
                  </a>
                ) : (
                  <div className="spd-tr" role="row" key={x.key} data-row={x.key}>
                    {cells}
                  </div>
                );
              })}
            </div>
            {convs.length > FIRST ? (
              <button type="button" className="spd-more" onClick={() => setMore(!more)}>
                {more ? t('Show less') : t('{n} more', { n: convs.length - FIRST })}
              </button>
            ) : null}
          </section>
          <div className="spd-two">
            <section className="spd-card" aria-label={t('By requirement')}>
              <div className="spd-ch">
                <h2>{t('By requirement')}</h2>
              </div>
              <div className="spd-t pair">
                <Head cells={[t('Requirement'), t('Tasks'), measureLabel(measure), '']} />
                {ranked(r.by_requirement).map((x) => (
                  <a className="spd-tr" key={x.id ?? 'unsorted'} href={requirementHref(x)}>
                    <span className="n" title={requirementName(x)}>
                      <span className="t">{requirementName(x)}</span>
                    </span>
                    <span>{x.tasks}</span>
                    <b>{fmt(val(x), measure)}</b>
                    <Bar pct={share(val(x), most(r.by_requirement))} />
                  </a>
                ))}
              </div>
            </section>
            <section className="spd-card" aria-label={t('By agent')}>
              <div className="spd-ch">
                <h2>{t('By agent')}</h2>
              </div>
              <div className="spd-t pair">
                <Head cells={[t('Profile'), t('Conversations'), measureLabel(measure), '']} />
                {ranked(r.by_tier).map((x) => (
                  <a className="spd-tr" key={x.tier} href={tierHref(x)}>
                    <span className="n" title={x.label}>
                      {x.vendor ? <AgentLogo vendor={x.vendor} size={18} /> : null}
                      <span className="t">{x.label}</span>
                    </span>
                    <span>{x.conversations}</span>
                    <b>{fmt(val(x), measure)}</b>
                    <Bar pct={share(val(x), most(r.by_tier))} />
                  </a>
                ))}
              </div>
            </section>
          </div>
          {r.not_counted.length ? (
            <section className="spd-card spd-nc" aria-label={t('Not counted')}>
              <div className="spd-ch">
                <h2>{t('Not counted')}</h2>
              </div>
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
