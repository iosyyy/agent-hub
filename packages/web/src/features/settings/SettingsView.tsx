'use client';

import '../workspace-tabs/styles';
import './settings-nav.css';

import {
  Button,
  Dialog,
  Select,
  type Skin,
  Switch,
  TextField,
  type Theme,
  useSkin,
  useSkinState,
  useTheme,
  useToast,
} from '@agent-hub/ui';
import { LockedValue } from '@agent-hub/ui/components/LockedValue';
import { Segmented } from '@agent-hub/ui/components/Segmented';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { AgentBadge } from '@/components/AgentLogo';
import { agoText, blockedText, tierNote } from '@/features/issues/run-fields';
import { type Lang, LANG_NAMES, LANGS, t, useLang } from '@/i18n';
import { themeLabel } from '@/i18n/labels';
import { AV, colLabel, COLS, profileLetter } from '@/lib/board';
import { SETUP_NAV } from '@/lib/pages-nav';
import { useBoard } from '@/lib/queries';

import { useSettings } from '../chat/queries';
import { Note } from '../workspace-tabs/bits';
import { del, enc, errMsg, getJson, patch, post } from '../workspace-tabs/http';
import type {
  ExecutorCheck,
  ProfileSetting,
  RepoSetting,
  SettingsData,
  SlashCommand,
} from '../workspace-tabs/types';
import { DocsRoots } from './DocsRoots';
import {
  draftOf,
  lockedNote,
  type ProfileDraft,
  profilesPatch,
  repoLine,
  repoPatch,
  SCOPE_LABEL,
  switchText,
  validatePortEnv,
  validateProfile,
} from './settings';
import { useSwitchLang } from './useSwitchLang';

type TagRow = { id: string; name: string; color: string; count: number };

/** The names people see for the skins (the ids stay board-v2 / material3). */
const SKIN_TEXT: Record<Skin, [string, string]> = {
  get 'board-v2'(): [string, string] {
    return [t('Classic'), t('Jira-style board')];
  },
  get material3(): [string, string] {
    return [t('Material'), t('Material Design 3 components')];
  },
};
const THEME_ICON: Record<Theme, string> = {
  system: 'brightness_auto',
  light: 'light_mode',
  dark: 'dark_mode',
};

function useSaveSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      patch<{ ok: true; settings: SettingsData }>('/api/v2/settings', body),
    onSuccess: (r) => {
      qc.setQueryData(['settings'], r.settings);
      qc.invalidateQueries({ queryKey: ['board'] });
    },
    onError: (e) => toast.show(errMsg(e), 'error'),
  });
}

function Appearance() {
  const m3 = useSkin() === 'material3';
  const { skin, preview } = useSkinState();
  const { theme, setTheme } = useTheme();
  const { data } = useBoard();
  const settings = useSettings();
  const toast = useToast();
  const qc = useQueryClient();
  const saved =
    ((settings.data?.ui?.skin ?? data?.board.capabilities?.ui?.skin) as Skin | undefined) ?? skin;
  const save = useMutation({
    mutationFn: (next: Skin) =>
      patch<{ ok: true; settings: SettingsData }>('/api/v2/settings', { ui: { skin: next } }),
    onSuccess: (r, next) => {
      if (r?.settings) qc.setQueryData(['settings'], r.settings);
      toast.show(t('Skin changed to {v0}', { v0: SKIN_TEXT[next][0] }), 'ok');
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['board'] });
    },
    onError: (e) => toast.show(errMsg(e), 'error'),
  });
  const pick = (s: Skin) => s !== saved && save.mutate(s);
  return (
    <section id="set-appearance">
      <h2>
        {t('Appearance')}
        {preview ? <span className="why">{t('Previewing ?skin=, not saved')}</span> : null}
      </h2>
      <div className="skinpick" role="radiogroup" aria-label={t('Skin')}>
        {(['board-v2', 'material3'] as const).map((s) =>
          m3 ? (
            <label key={s} className={s === saved ? 'on' : undefined} onClick={() => pick(s)}>
              <md-radio name="skin" checked={s === saved} aria-label={SKIN_TEXT[s][0]} />
              <span>
                {SKIN_TEXT[s][0]}
                <small>{SKIN_TEXT[s][1]}</small>
              </span>
            </label>
          ) : (
            <div
              key={s}
              className={s === saved ? 'opt on' : 'opt'}
              role="radio"
              aria-checked={s === saved}
              tabIndex={0}
              onClick={() => pick(s)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && pick(s)}
            >
              {SKIN_TEXT[s][0]}
              <small>{SKIN_TEXT[s][1]}</small>
            </div>
          ),
        )}
      </div>
      <div className="srow">
        <div className="tx">
          <b>{t('Light / dark')}</b>
          <span>{t('System follows macOS')}</span>
        </div>
        <Segmented
          label={t('Light / dark')}
          value={theme}
          onChange={(v) => setTheme(v as Theme)}
          items={(['system', 'light', 'dark'] as const).map((tv) => ({
            id: tv,
            label: themeLabel(tv),
            icon: THEME_ICON[tv],
          }))}
        />
      </div>
    </section>
  );
}

/** Interface language (config ui.lang): applies at once, saved for the board, the CLI and the notes sent to agents. */
function Language() {
  const saved = useSettings().data?.ui?.lang as Lang | undefined;
  const lang = useLang();
  const current = saved ?? lang;
  const save = useSwitchLang();
  return (
    <section id="set-language">
      <h2>{t('Language')}</h2>
      <div className="srow">
      <div className="tx">
        <b>{t('Language')}</b>
        <span>{t('UI, CLI and agent notes')}</span>
      </div>
      <Segmented
        label={t('Language')}
        value={current}
        onChange={(v) => v !== current && save.mutate(v as Lang)}
        items={LANGS.map((l) => ({ id: l, label: LANG_NAMES[l] }))}
        />
      </div>
    </section>
  );
}

function ProfileDialog({
  s,
  name,
  onClose,
}: {
  s: SettingsData;
  name: string;
  onClose: () => void;
}) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const p = s.profiles[name]!;
  const [d, setD] = useState<ProfileDraft>(() => draftOf(p));
  const errs = validateProfile(d);
  const save = useSaveSettings();
  const set = (k: keyof ProfileDraft) => (v: string) => setD((x) => ({ ...x, [k]: v }));
  const executors = (s.executors ?? []).map((e) => ({
    value: e.name,
    label: e.installed ? e.label : t('{label} (not installed)', { label: e.label }),
  }));
  if (!executors.some((e) => e.value === d.executor))
    executors.unshift({ value: d.executor, label: d.executor });
  const note = lockedNote(s);
  const first = Object.values(errs)[0];
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Edit profile · {name}', { name })}
      className={m3 ? 'profform' : undefined}
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!!first || save.isPending}
            title={first}
            onClick={() =>
              save.mutate(profilesPatch(s.profiles, name, d), {
                onSuccess: () => {
                  toast.show(t('Profile {name} saved', { name }), 'ok');
                  onClose();
                },
              })
            }
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className="two">
        <TextField value={d.label} onChange={set('label')} label={t('Display name')} />
        <Select value={d.executor} onChange={set('executor')} label="agent" options={executors} />
      </div>
      <div className="two">
        <TextField value={d.model} onChange={set('model')} label={t('Model')} required />
        <TextField
          value={d.cap}
          onChange={set('cap')}
          label={t('Concurrency (1–8)')}
          type="number"
        />
      </div>
      <TextField value={d.use_for} onChange={set('use_for')} label={t('Good for')} />
      {first ? (
        <div
          className="hint"
          role="alert"
          style={{ color: m3 ? 'var(--md-sys-color-error)' : 'var(--red)' }}
        >
          {Object.entries(errs)
            .map(([k, v]) =>
              t('{v0}: {v}', {
                v0: {
                  label: t('Display name'),
                  model: t('Model'),
                  cap: t('Concurrency'),
                  use_for: t('Good for'),
                  executor: 'agent',
                }[k],
                v,
              }),
            )
            .join(t('; '))}
        </div>
      ) : null}
      <LockedField
        label={t('Extra arguments (extra_args)')}
        value={p.extra_args.length ? p.extra_args.join(' ') : t('(not set)')}
        note={note}
      />
      <LockedField
        label={t('MCP config (mcp_config)')}
        value={p.mcp_config || t('(not set)')}
        note={note}
      />
      <div className="hint">
        {t("Locked fields run programs or copy files, so agents can't change them. {note}", { note })}
      </div>
    </Dialog>
  );
}

function LockedField({ label, value, note }: { label: string; value: string; note: string }) {
  const m3 = useSkin() === 'material3';
  if (m3) {
    return (
      <div>
        <div className="flabel">{label}</div>
        <LockedValue value={value} title={note} />
      </div>
    );
  }
  return (
    <div className="f">
      <label>{label}</label>
      <LockedValue value={value} title={note} />
    </div>
  );
}

function RepoDialog({ s, name, onClose }: { s: SettingsData; name: string; onClose: () => void }) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['repo', name],
    queryFn: () => getJson<RepoSetting>(`/api/v2/repos/${enc(name)}`),
    retry: false,
  });
  const [env, setEnv] = useState<string | null>(null);
  const value = env ?? q.data?.dev_port_env ?? 'PORT';
  const err = validatePortEnv(value);
  const save = useMutation({
    mutationFn: () =>
      patch<{ ok: true; repo: RepoSetting }>(`/api/v2/repos/${enc(name)}`, repoPatch(value)),
    onSuccess: (r) => {
      qc.setQueryData(['repo', name], r.repo);
      toast.show(t('Repo {name} saved', { name }), 'ok');
      onClose();
    },
    onError: (e) => toast.show(errMsg(e), 'error'),
  });
  const note = lockedNote(s);
  const r = q.data;
  const v = (x: string | null | undefined) => x || t('(not set)');
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('Repo settings · {name}', { name })}
      className={m3 ? 'repoform' : undefined}
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            variant="primary"
            onClick={() => save.mutate()}
            disabled={!!err || !r || save.isPending}
            title={err || undefined}
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      {q.isLoading ? <Note>{t('Loading repo settings…')}</Note> : null}
      {q.error ? (
        <Note error>
          {t('Couldn\'t load repo settings: ')}
          {errMsg(q.error)}
        </Note>
      ) : null}
      {r ? (
        <>
          <TextField
            value={value}
            onChange={setEnv}
            label={t('dev port variable (dev_port_env)')}
            className="mono"
          />
          {err ? (
            <div
              className="hint"
              role="alert"
              style={{ color: m3 ? 'var(--md-sys-color-error)' : 'var(--red)' }}
            >
              {err}
            </div>
          ) : null}
          <LockedField label={t('Local path')} value={v(r.path_configured || r.path)} note={note} />
          <LockedField
            label={t('Setup script (setup_script)')}
            value={v(r.setup_script)}
            note={note}
          />
          <LockedField
            label={t('Cleanup script (cleanup_script)')}
            value={v(r.cleanup_script)}
            note={note}
          />
          <LockedField label={t('dev script (dev_script)')} value={v(r.dev_script)} note={note} />
          <LockedField
            label={t('Files copied into the worktree (copy_files)')}
            value={r.copy_files.length ? r.copy_files.join(t(', ')) : t('(not set)')}
            note={note}
          />
          <div className="hint">
            {t('Locked fields: ')}
            {note}
            {t('.')}
          </div>
        </>
      ) : null}
    </Dialog>
  );
}

function Profiles({ s }: { s: SettingsData }) {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const [edit, setEdit] = useState('');
  const save = useSaveSettings();
  const { data } = useBoard();
  const list = Object.values(s.profiles);
  const blockedOf = (name: string) =>
    data?.board.capabilities?.profiles.find((x) => x.name === name)?.blocked;
  return (
    <section id="set-profiles">
      <h2>{t('Agent profiles')}</h2>
      {list.map((p: ProfileSetting) => {
        const L = profileLetter(p.name);
        const blocked = blockedOf(p.name);
        return (
          <div className="srow" key={p.name}>
            <AgentBadge
              name={`${p.label || ''} ${p.name} ${p.model || ''} ${p.executor || ''}`}
              letter={L}
              color={AV[L] ?? '#9fadbc'}
            />
            <div className="tx">
              <b>{p.label || p.name}</b>
              <span>
                {[
                  p.model || t('(no model)'),
                  t('Concurrency {v0}', { v0: p.cap ?? 1 }),
                  tierNote(p.use_for),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {blocked ? (
                <span
                  style={{ color: m3 ? 'var(--md-sys-color-error)' : 'var(--red)' }}
                  title={blocked.reason}
                >
                  {t('Unavailable: ')}
                  {blockedText(blocked.reason)}
                  {t(' (')}
                  {agoText(blocked.at)}
                  {t(') · back after 6 h or the next success')}
                </span>
              ) : null}
            </div>
            <Button onClick={() => setEdit(p.name)}>{t('Edit')}</Button>
          </div>
        );
      })}
      <div className="srow">
        <div className="tx">
          <b>{t('Default profile')}</b>
          <span>{t('"Any free profile" and new chats use it first')}</span>
        </div>
        <Select
          label={m3 ? t('Default profile') : undefined}
          value={s.default_profile}
          onChange={(v) =>
            save.mutate(
              { default_profile: v },
              {
                onSuccess: () =>
                  toast.show(
                    t('Default profile changed to {v0}', { v0: s.profiles[v]?.label || v }),
                    'ok',
                  ),
              },
            )
          }
          options={list.map((p) => ({ value: p.name, label: p.label || p.name }))}
        />
      </div>
      {edit ? <ProfileDialog s={s} name={edit} onClose={() => setEdit('')} /> : null}
    </section>
  );
}

function Repos({ s }: { s: SettingsData }) {
  const m3 = useSkin() === 'material3';
  const { data } = useBoard();
  const repos = data?.board.capabilities?.repos ?? [];
  const details = useQueries({
    queries: repos.map((r) => ({
      queryKey: ['repo', r.name],
      queryFn: () => getJson<RepoSetting>(`/api/v2/repos/${enc(r.name)}`),
      retry: false,
      staleTime: 60_000,
    })),
  });
  const [edit, setEdit] = useState('');
  return (
    <section id="set-repos">
      <h2>{t('Repos and scripts')}</h2>
      {repos.map((r, n) => (
        <div className="srow" key={r.name}>
          {m3 ? <md-icon>{r.path ? 'folder' : 'folder_off'}</md-icon> : null}
          <div className="tx">
            <b>
              {r.name}
              {r.side ? ` · ${r.side}` : ''}
            </b>
            <span className={r.path ? 'mono' : undefined}>
              {repoLine(details[n]?.data, r.path)}
            </span>
          </div>
          <Button onClick={() => setEdit(r.name)}>{r.path ? t('Edit') : t('Set path')}</Button>
        </div>
      ))}
      {!repos.length ? <Note>{t('No repos found yet')}</Note> : null}
      {edit ? <RepoDialog s={s} name={edit} onClose={() => setEdit('')} /> : null}
    </section>
  );
}

function Switches({ s }: { s: SettingsData }) {
  const toast = useToast();
  const save = useSaveSettings();
  const keys = Object.keys(s.switches);
  return (
    <section id="set-switches">
      <h2>
        {t('Switches')}
        <span className="why">
          {t(
            'Off by default. Only you can turn them on',
          )}
        </span>
      </h2>
      {keys.map((k) => {
        const [title, desc] = switchText(k);
        return (
          <div className="srow" key={k}>
            <div className="tx">
              <b>{title}</b>
              <span>{desc}</span>
            </div>
            <Switch
              label={title}
              checked={!!s.switches[k]}
              disabled={save.isPending}
              onChange={(v) =>
                save.mutate(
                  { switches: { [k]: v } },
                  {
                    onSuccess: () =>
                      toast.show(
                        t('{title}: now {v1}', { title, v1: v ? t('on') : t('off') }),
                        'ok',
                      ),
                  },
                )
              }
            />
          </div>
        );
      })}
      {!keys.length ? <Note>{t('No switches')}</Note> : null}
    </section>
  );
}

/** Column limits (design H1 extra 6, Jira's column constraints): an optional max per column; the board's column head turns
 *  red when it holds more. Empty = no limit. */
function WipLimits({ s }: { s: SettingsData }) {
  const save = useSaveSettings();
  const toast = useToast();
  const wip = s.ui?.wip ?? {};
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(COLS.map(([c]) => [c, wip[c] ? String(wip[c]) : ''])),
  );
  const commit = (col: string, v: string) => {
    const tv = v.trim();
    const n = tv === '' ? null : Number(tv);
    if (n !== null && (!Number.isInteger(n) || n < 1 || n > 999))
      return toast.show(t('Limit must be 1–999, or empty'), 'error');
    if ((wip[col] ?? null) === n) return;
    save.mutate(
      { ui: { wip: { ...wip, [col]: n } } },
      {
        onSuccess: () =>
          toast.show(
            n
              ? t('"{v0}" limit {n}', { v0: colLabel(col), n })
              : t('"{v0}" has no limit', { v0: colLabel(col) }),
            'ok',
          ),
      },
    );
  };
  return (
    <section id="set-board">
      <h2>{t('Column limits')}</h2>
      <div className="srow">
        <div className="tx">
          <b>{t('Max cards per column')}</b>
          <span>
            {t(
              "Column title turns red when over. Empty = no limit",
            )}
          </span>
        </div>
        <div className="wipgrid">
        {COLS.map(([c, label]) => (
          <label key={c} className="wipcell">
            <span>{label}</span>
            <input
              type="number"
              min={1}
              max={999}
              inputMode="numeric"
              placeholder={t('No limit')}
              aria-label={t('Column limit of {label}', { label })}
              value={draft[c] ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, [c]: e.target.value }))}
              onBlur={(e) => commit(c, e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </label>
        ))}
      </div>
      </div>
    </section>
  );
}

function EditorTerminal({ s }: { s: SettingsData }) {
  const note = lockedNote(s);
  const editor =
    s.editor ||
    (s.editor_resolved?.value
      ? t('{value} (auto-detected)', { value: s.editor_resolved.value })
      : t('(not set; idea not found)'));
  return (
    <section id="set-editor">
      <h2>{t('Editor and terminal')}</h2>
      <div className="srow">
        <div className="tx">
          <b>{t('Editor')}</b>
          <span>
            {t('Used by "Open in editor"; defaults to idea')}
          </span>
        </div>
      </div>
      <div className="lockpad">
        <LockedValue value={editor} note={t('Set in config.json')} title={note} />
      </div>
      <div className="srow">
        <div className="tx">
          <b>{t('Terminal')}</b>
          <span>{t('Used by "Open in terminal"')}</span>
        </div>
      </div>
      <div className="lockpad">
        <LockedValue
          value={s.terminal_app || 'Terminal'}
          note={t('Set in config.json')}
          title={note}
        />
      </div>
    </section>
  );
}

function Tags() {
  const m3 = useSkin() === 'material3';
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['tags'],
    queryFn: async () => (await getJson<{ tags: TagRow[] }>('/api/v2/tags')).tags,
    retry: false,
  });
  const [name, setName] = useState('');
  const [color, setColor] = useState('#4bce97');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<TagRow | null>(null);
  const done = (msg: string) => {
    toast.show(msg, 'ok');
    qc.invalidateQueries({ queryKey: ['tags'] });
    qc.invalidateQueries({ queryKey: ['board'] });
  };
  const fail = (e: unknown) => toast.show(errMsg(e), 'error');
  const add = useMutation({
    mutationFn: (tag: string) => post('/api/v2/tags', { name: tag, color }),
    onSuccess: (_r, tag) => {
      setName('');
      done(t('Added tag "{tag}"', { tag }));
    },
    onError: fail,
  });
  const upd = useMutation({
    mutationFn: (b: { id: string; name?: string; color?: string }) =>
      patch(
        `/api/v2/tags/${enc(b.id)}`,
        b.name !== undefined ? { name: b.name } : { color: b.color },
      ),
    onSuccess: (_r, b) => {
      setRenaming(null);
      done(b.name !== undefined ? t('Renamed to "{name}"', { name: b.name }) : t('Colour saved'));
    },
    onError: fail,
  });
  const rm = useMutation({
    mutationFn: (tv: TagRow) => del(`/api/v2/tags/${enc(tv.id)}`),
    onSuccess: (_r, tv) => {
      setDeleting(null);
      done(t('Tag "{name}" deleted', { name: tv.name }));
    },
    onError: fail,
  });
  return (
    <section id="set-tags">
      <h2>{t('Tags')}</h2>
      {q.isLoading ? <Note>{t('Loading tags…')}</Note> : null}
      {q.error ? (
        <Note error>
          {t('Couldn\'t load tags: ')}
          {errMsg(q.error)}
        </Note>
      ) : null}
      {(q.data ?? []).map((tv) => (
        <div className="srow" key={tv.id}>
          <input
            type="color"
            value={tv.color}
            aria-label={t('Colour of {name}', { name: tv.name })}
            onChange={(e) => upd.mutate({ id: tv.id, color: e.target.value })}
          />
          <div className="tx">
            {renaming?.id === tv.id ? (
              <TextField
                value={renaming.name}
                onChange={(v) => setRenaming({ id: tv.id, name: v })}
                ariaLabel={t('New name')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && renaming.name.trim())
                    upd.mutate({ id: tv.id, name: renaming.name.trim() });
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <b>{tv.name}</b>
            )}
            <span>
              {tv.count} {t('tasks')}
            </span>
          </div>
          {renaming?.id === tv.id ? (
            <>
              <Button
                variant={m3 ? 'text' : 'secondary'}
                className="sm"
                onClick={() => setRenaming(null)}
              >
                {t('Cancel')}
              </Button>
              <Button
                variant="primary"
                className="sm"
                disabled={!renaming.name.trim()}
                onClick={() => upd.mutate({ id: tv.id, name: renaming.name.trim() })}
              >
                {t('Save')}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant={m3 ? 'text' : 'secondary'}
                className="sm"
                onClick={() => setRenaming({ id: tv.id, name: tv.name })}
              >
                {t('Rename')}
              </Button>
              <Button variant="danger" className="sm" onClick={() => setDeleting(tv)}>
                {t('Delete')}
              </Button>
            </>
          )}
        </div>
      ))}
      <div className="tagadd">
        <input
          type="color"
          value={color}
          onChange={(e) => setColor(e.target.value)}
          aria-label={t('New tag colour')}
        />
        <TextField
          value={name}
          onChange={setName}
          placeholder={t('New tag name')}
          ariaLabel={t('New tag name')}
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && add.mutate(name.trim())}
        />
        <Button onClick={() => add.mutate(name.trim())} disabled={!name.trim() || add.isPending}>
          {t('Add')}
        </Button>
      </div>
      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={t('Delete the tag "{v0}"?', { v0: deleting?.name ?? '' })}
        actions={
          <>
            <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setDeleting(null)}>
              {t('Cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => deleting && rm.mutate(deleting)}
              disabled={rm.isPending}
            >
              {t('Delete')}
            </Button>
          </>
        }
      >
        <div className="hint">
          {t("Removes it from {n} tasks. This can't be undone", { n: deleting?.count ?? 0 })}
        </div>
      </Dialog>
    </section>
  );
}

function Slash() {
  const [ex, setEx] = useState('claude');
  const q = useQuery({
    queryKey: ['slash', ex],
    queryFn: async () =>
      (await getJson<{ commands: SlashCommand[] }>(`/api/v2/agents/${enc(ex)}/slash-commands`))
        .commands,
    retry: false,
    staleTime: 60_000,
  });
  return (
    <section id="set-slash">
      <h2>
        {t('Slash commands')}
        <span className="grow" />
        <Segmented
          label="agent"
          small
          value={ex}
          onChange={setEx}
          items={[
            { id: 'claude', label: 'Claude Code' },
            { id: 'codex', label: 'Codex' },
          ]}
        />
      </h2>
      <div className="slash">
        {q.isLoading ? <Note>{t('Loading commands…')}</Note> : null}
        {q.error ? (
          <Note error>
            {t('Couldn\'t load commands: ')}
            {errMsg(q.error)}
          </Note>
        ) : null}
        {q.data && !q.data.length ? <Note>{t('No commands for this agent')}</Note> : null}
        {(q.data ?? []).map((c) => (
          <div className="srow" key={c.name}>
            <div className="tx">
              <b className="mono">{c.name}</b>
              <span>{c.description || t('(no description)')}</span>
            </div>
            <span className="tag">{SCOPE_LABEL[c.scope] ?? c.scope}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** /settings (docs/api-v3.md § I, § L; design/v2-workspace.html 6 · design/board-m3.html 4 Settings). */
/** Executors: which agent CLIs are installed, their version, whether this Mac ran them, and a one-line check. */
function Executors({ s }: { s: SettingsData }) {
  const m3 = useSkin() === 'material3';
  const qc = useQueryClient();
  const toast = useToast();
  const list = (s.executors ?? [])
    .slice()
    .sort((a, b) => Number(b.installed) - Number(a.installed));
  const check = useMutation({
    mutationFn: (name: string) =>
      post<{ ok: true; check: ExecutorCheck }>(`/api/v2/executors/${enc(name)}/check`, {}),
    onSuccess: (r, name) => {
      toast.show(
        r.check.ok
          ? t('{name} works ({v1} s)', { name, v1: (r.check.ms / 1000).toFixed(1) })
          : t('{name} failed: {note}', { name, note: r.check.note }),
        r.check.ok ? 'ok' : 'error',
      );
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['board'] });
    },
    onError: (e) => toast.show(errMsg(e), 'error'),
  });
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  const bad = { color: m3 ? 'var(--md-sys-color-error)' : 'var(--red)' };
  const good = { color: m3 ? 'var(--md-sys-color-primary)' : 'var(--green)' };
  return (
    <section id="set-executors">
      <h2>{t('Executors')}</h2>
      <div className="srow" data-setup-link>
        <div className="tx">
          <b>{SETUP_NAV.label}</b>
          <span>{t('Hooks, MCP and each CLI, on one page')}</span>
        </div>
        <a className="link" href={SETUP_NAV.href}>
          {t('Open')}
        </a>
      </div>
      {list.map((e) => {
        const c = e.last_check;
        const running = check.isPending && check.variables === e.name;
        return (
          <div className="srow" key={e.name} data-executor={e.name}>
            <div className="tx">
              <b>{e.label}</b>
              <span>
                {e.installed
                  ? [e.version || t('version unknown'), e.path].filter(Boolean).join(' · ')
                  : t('not installed')}
                {e.installed
                  ? e.tested
                    ? t(' · tested here')
                    : t(' · not tested here yet')
                  : ''}
              </span>
              {c ? (
                <span style={c.ok ? good : bad} title={c.note} className="check-line">
                  {t('Last test: ')}
                  {c.ok
                    ? t('works ({v0} s)', { v0: (c.ms / 1000).toFixed(1) })
                    : t('failed · {note}', { note: c.note })}{' '}
                  · {agoText(c.at)}
                </span>
              ) : e.installed ? (
                <span style={muted}>
                  {t(
                    'Not tested. "Test" sends one real prompt',
                  )}
                </span>
              ) : null}
              {c && !c.ok && c.detail ? (
                <details className="check-detail">
                  <summary>{t('Details')}</summary>
                  <pre>{c.detail}</pre>
                </details>
              ) : null}
            </div>
            <Button disabled={!e.installed || running} onClick={() => check.mutate(e.name)}>
              {running ? t('Testing…') : t('Test')}
            </Button>
          </div>
        );
      })}
    </section>
  );
}

/** The section list on the left (a select at the top on a phone): scrolls to a section and marks the one in view. */
function SettingsNav({ items }: { items: { id: string; label: string }[] }) {
  const [cur, setCur] = useState(items[0]?.id ?? '');
  const quiet = useRef(false); // while a click's own scroll runs, the click decides which one is current
  const ids = items.map((x) => x.id).join(' ');
  useEffect(() => {
    const list = ids.split(' ');
    const onScroll = (e: Event) => {
      if (quiet.current) return;
      const sc = e.target instanceof HTMLElement ? e.target : document.scrollingElement;
      const there = list.filter((id) => document.getElementById(id));
      const first = there[0] ? document.getElementById(there[0]) : null;
      if (!first || (sc && !sc.contains(first))) return; // a list scrolling inside the page is not the page
      let best = there[0]!;
      for (const id of there)
        if (document.getElementById(id)!.getBoundingClientRect().top <= 140) best = id;
      // the last sections are short: at the end of the page the last one is in view
      if (
        sc &&
        sc.scrollHeight > sc.clientHeight &&
        sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2
      )
        best = there.at(-1) ?? best;
      setCur(best);
    };
    document.addEventListener('scroll', onScroll, true);
    return () => document.removeEventListener('scroll', onScroll, true);
  }, [ids]);
  // `jump`: at once, for the select (a smooth scroll started while its menu closes is dropped by the browser)
  const go = (id: string, jump = false) => {
    setCur(id);
    quiet.current = true;
    window.setTimeout(() => (quiet.current = false), 800);
    const calm =
      jump ||
      (typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    document
      .getElementById(id)
      ?.scrollIntoView?.({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  };
  const active = items.some((x) => x.id === cur) ? cur : (items[0]?.id ?? '');
  return (
    <>
      <nav className="snav" aria-label={t('Sections')}>
        {items.map((x) => (
          <button
            key={x.id}
            type="button"
            aria-current={x.id === active ? 'true' : undefined}
            onClick={() => go(x.id)}
          >
            {x.label}
          </button>
        ))}
      </nav>
      <div className="snav-sel">
        <Select
          label={t('Section')}
          value={active}
          onChange={(id) => go(id, true)}
          options={items.map((x) => ({ value: x.id, label: x.label }))}
        />
      </div>
    </>
  );
}

export function SettingsView() {
  const s = useSettings();
  const loaded = !!s.data;
  const sections = [
    { id: 'set-appearance', label: t('Appearance') },
    { id: 'set-language', label: t('Language') },
    ...(loaded
      ? [
          { id: 'set-profiles', label: t('Agent profiles') },
          { id: 'set-executors', label: t('Executors') },
          { id: 'set-repos', label: t('Repos and scripts') },
          { id: 'set-switches', label: t('Switches') },
          { id: 'set-board', label: t('Column limits') },
          { id: 'set-editor', label: t('Editor and terminal') },
        ]
      : []),
    { id: 'set-tags', label: t('Tags') },
    { id: 'set-docs', label: t('Doc directories') },
    { id: 'set-slash', label: t('Slash commands') },
  ];
  return (
    <>
      <div className="head">
        <div className="crumb">{t('Settings')}</div>
        <div className="title">
          <h1>{t('Settings')}</h1>
        </div>
      </div>
      <div className="page">
        <div className="setwrap">
          <SettingsNav items={sections} />
          <div className="settings">
            <Appearance />
            <Language />
            {s.isLoading ? <Note>{t('Loading settings…')}</Note> : null}
            {s.error ? (
              <Note error>
                {t("Couldn't load settings: ")}
                {errMsg(s.error)}
              </Note>
            ) : null}
            {s.data ? (
              <>
                <Profiles s={s.data} />
                <Executors s={s.data} />
                <Repos s={s.data} />
                <Switches s={s.data} />
                <WipLimits s={s.data} />
                <EditorTerminal s={s.data} />
              </>
            ) : null}
            <Tags />
            <DocsRoots />
            <Slash />
          </div>
        </div>
      </div>
    </>
  );
}
