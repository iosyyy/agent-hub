'use client';

import { Button, Dialog, TextArea, useSkin, useToast } from '@agent-hub/ui';
import type { Capabilities, Plan, Project } from '@shared/types';
import { useState } from 'react';

import { t } from '@/i18n';
import { splitRequirement } from '@/lib/api';
import { useAction } from '@/lib/mutations';
import { Avatar } from '@/views/bits';

import { useSetPlan } from './use-plan';

const SPLITTERS = ['claude', 'codex'];

/** Split into tasks: what it should become, the repos it touches, who reads the code and splits. */
export function SplitDialog({
  p,
  goal: first,
  caps,
  last,
  fixture,
  onClose,
}: {
  p: Project;
  goal: string;
  caps: Capabilities | undefined;
  last: Plan | null;
  fixture: boolean;
  onClose: () => void;
}) {
  const m3 = useSkin() === 'material3';
  const act = useAction(fixture);
  const toast = useToast();
  const set = useSetPlan(p.id);
  const repos = (caps?.repos ?? []).filter((r) => r.path);
  const who = (caps?.profiles ?? []).filter((x) => SPLITTERS.includes(x.executor ?? '') && x.available !== false);
  const [goal, setGoal] = useState(last?.goal ?? first);
  const [picked, setPicked] = useState<string[]>(() => {
    const known = (last?.repos ?? p.repos ?? []).filter((r) => repos.some((x) => x.short === r));
    return known.length || repos.length !== 1 ? known : [repos[0]!.short];
  });
  const [profile, setProfile] = useState(
    () => who.find((x) => x.name === (last?.profile ?? caps?.default_profile) && !x.blocked)?.name ?? who.find((x) => !x.blocked)?.name ?? '',
  );
  const [busy, setBusy] = useState(false);
  const claude = who.find((x) => x.name === profile)?.executor !== 'codex';
  const go = async () => {
    if (!goal.trim()) return toast.show(t('Say what it should become'), 'error');
    if (!picked.length) return toast.show(t('Choose at least one repo'), 'error');
    if (!profile) return toast.show(t('No profile available'), 'error');
    setBusy(true);
    const r = await act(() => splitRequirement(p.id, { goal: goal.trim(), repos: picked, profile }));
    setBusy(false);
    if (r) {
      set(r);
      onClose();
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Split into tasks')}
      className="runform"
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" onClick={go} disabled={busy}>
            {t('Start splitting')}
          </Button>
        </>
      }
    >
      <TextArea label={t('What it should become')} value={goal} onChange={setGoal} rows={4} />
      <fieldset className="pl-pick">
        <legend>{t('Repos it will change')}</legend>
        {repos.map((r) => (
          <button
            type="button"
            key={r.name}
            aria-pressed={picked.includes(r.short)}
            onClick={() => setPicked((x) => (x.includes(r.short) ? x.filter((y) => y !== r.short) : [...x, r.short]))}
          >
            {r.short}
          </button>
        ))}
        {repos.length ? null : <span className="pl-mut">{t('No local checkout found. Add one in Settings')}</span>}
      </fieldset>
      <fieldset className="pl-pick">
        <legend>{t('Who splits it')}</legend>
        {who.map((x) => (
          <button
            type="button"
            key={x.name}
            aria-pressed={profile === x.name}
            disabled={!!x.blocked}
            title={x.blocked ? x.blocked.reason : undefined}
            onClick={() => setProfile(x.name)}
          >
            <Avatar model={x.label} />
            {x.label}
          </button>
        ))}
      </fieldset>
      <p className="pl-mut">
        {claude
          ? t('It only reads the code and spends at most $1. Nothing starts before you agree to the plan.')
          : t('It only reads the code. Nothing starts before you agree to the plan.')}
      </p>
    </Dialog>
  );
}
