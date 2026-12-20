'use client';

import '../workspace-tabs/styles';

import {
  Button,
  Dialog,
  Select,
  type Skin,
  Switch,
  TextField,
  type Theme,
  THEME_LABEL,
  useSkin,
  useSkinState,
  useTheme,
  useToast,
} from '@agent-hub/ui';
import { LockedValue } from '@agent-hub/ui/components/LockedValue';
import { Segmented } from '@agent-hub/ui/components/Segmented';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { AgentBadge } from '@/components/AgentLogo';
import { agoText, blockedText } from '@/features/issues/run-fields';
import { AV, colLabel, COLS, profileLetter } from '@/lib/board';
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

type TagRow = { id: string; name: string; color: string; count: number };

const SKIN_TEXT: Record<Skin, [string, string]> = {
  'board-v2': ['board-v2', '你选定的 Jira 风格稿 design/board-v2.html'],
  material3: ['Material 3（默认）', 'Google Material Design 3，Material Web 2.5.0 组件，颜色沿用现有看板'],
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
      toast.show(`界面已换成 ${SKIN_TEXT[next][0].replace('（默认）', '')}`, 'ok');
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['board'] });
    },
    onError: (e) => toast.show(errMsg(e), 'error'),
  });
  const pick = (s: Skin) => s !== saved && save.mutate(s);
  return (
    <section>
      <h2>
        外观
        {preview ? <span className="why">现在是 ?skin= 预览，没保存</span> : null}
      </h2>
      <div className="skinpick" role="radiogroup" aria-label="界面皮肤">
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
          <b>明暗</b>
          <span>跟随系统时随 macOS 外观切换</span>
        </div>
        <Segmented
          label="明暗"
          value={theme}
          onChange={(v) => setTheme(v as Theme)}
          items={(['system', 'light', 'dark'] as const).map((t) => ({
            id: t,
            label: THEME_LABEL[t],
            icon: THEME_ICON[t],
          }))}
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
    label: e.installed ? e.label : `${e.label}（没装）`,
  }));
  if (!executors.some((e) => e.value === d.executor))
    executors.unshift({ value: d.executor, label: d.executor });
  const note = lockedNote(s);
  const first = Object.values(errs)[0];
  return (
    <Dialog
      open
      onClose={onClose}
      title={`编辑档位 · ${name}`}
      className={m3 ? 'profform' : undefined}
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={!!first || save.isPending}
            title={first}
            onClick={() =>
              save.mutate(profilesPatch(s.profiles, name, d), {
                onSuccess: () => {
                  toast.show(`档位 ${name} 已保存`, 'ok');
                  onClose();
                },
              })
            }
          >
            保存
          </Button>
        </>
      }
    >
      <div className="two">
        <TextField value={d.label} onChange={set('label')} label="显示名" />
        <Select value={d.executor} onChange={set('executor')} label="agent" options={executors} />
      </div>
      <div className="two">
        <TextField value={d.model} onChange={set('model')} label="模型" required />
        <TextField value={d.cap} onChange={set('cap')} label="同时跑几个（1-8）" type="number" />
      </div>
      <TextField value={d.use_for} onChange={set('use_for')} label="适合做什么" />
      {first ? (
        <div
          className="hint"
          role="alert"
          style={{ color: m3 ? 'var(--md-sys-color-error)' : 'var(--red)' }}
        >
          {Object.entries(errs)
            .map(
              ([k, v]) =>
                `${{ label: '显示名', model: '模型', cap: '同时跑几个', use_for: '适合做什么', executor: 'agent' }[k]}：${v}`,
            )
            .join('；')}
        </div>
      ) : null}
      <LockedField
        label="额外参数（extra_args）"
        value={p.extra_args.length ? p.extra_args.join(' ') : '（没设）'}
        note={note}
      />
      <LockedField label="MCP 配置（mcp_config）" value={p.mcp_config || '（没设）'} note={note} />
      <div className="hint">
        带锁的会让 Agent Hub 运行程序或复制文件，{note}（防止 agent 通过接口改它们）。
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
      toast.show(`仓库 ${name} 已保存`, 'ok');
      onClose();
    },
    onError: (e) => toast.show(errMsg(e), 'error'),
  });
  const note = lockedNote(s);
  const r = q.data;
  const v = (x: string | null | undefined) => x || '（没设）';
  return (
    <Dialog
      open
      onClose={onClose}
      title={`仓库设置 · ${name}`}
      className={m3 ? 'repoform' : undefined}
      actions={
        <>
          <Button variant={m3 ? 'text' : 'secondary'} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            onClick={() => save.mutate()}
            disabled={!!err || !r || save.isPending}
            title={err || undefined}
          >
            保存
          </Button>
        </>
      }
    >
      {q.isLoading ? <Note>正在读仓库设置…</Note> : null}
      {q.error ? <Note error>读不到仓库设置：{errMsg(q.error)}</Note> : null}
      {r ? (
        <>
          <TextField
            value={value}
            onChange={setEnv}
            label="dev 端口变量（dev_port_env）"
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
          <LockedField label="本地路径" value={v(r.path_configured || r.path)} note={note} />
          <LockedField label="准备脚本（setup_script）" value={v(r.setup_script)} note={note} />
          <LockedField label="清理脚本（cleanup_script）" value={v(r.cleanup_script)} note={note} />
          <LockedField label="dev 脚本（dev_script）" value={v(r.dev_script)} note={note} />
          <LockedField
            label="复制进 worktree 的文件（copy_files）"
            value={r.copy_files.length ? r.copy_files.join('，') : '（没设）'}
            note={note}
          />
          <div className="hint">带锁的{note}。</div>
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
  const blockedOf = (name: string) => data?.board.capabilities?.profiles.find((x) => x.name === name)?.blocked;
  return (
    <section>
      <h2>Agent 档位</h2>
      {list.map((p: ProfileSetting) => {
        const L = profileLetter(p.name);
        const blocked = blockedOf(p.name);
        return (
          <div className="srow" key={p.name}>
            <AgentBadge name={`${p.label || ''} ${p.name}`} letter={L} color={AV[L] ?? '#9fadbc'} />
            <div className="tx">
              <b>{p.label || p.name}</b>
              <span>
                {[p.model || '（没写模型）', `并发 ${p.cap ?? 1}`, p.use_for]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {blocked ? (
                <span style={{ color: m3 ? 'var(--md-sys-color-error)' : 'var(--red)' }} title={blocked.reason}>
                  暂不可用：{blockedText(blocked.reason)}（{agoText(blocked.at)}）· 下次成功或 6 小时后自动恢复
                </span>
              ) : null}
            </div>
            <Button onClick={() => setEdit(p.name)}>编辑</Button>
          </div>
        );
      })}
      <div className="srow">
        <div className="tx">
          <b>默认档位</b>
          <span>&quot;派给有空的档位&quot;和新对话先用它</span>
        </div>
        <Select
          label={m3 ? '默认档位' : undefined}
          value={s.default_profile}
          onChange={(v) =>
            save.mutate(
              { default_profile: v },
              { onSuccess: () => toast.show(`默认档位改成 ${s.profiles[v]?.label || v}`, 'ok') },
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
    <section>
      <h2>仓库与脚本</h2>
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
          <Button onClick={() => setEdit(r.name)}>{r.path ? '编辑' : '设置路径'}</Button>
        </div>
      ))}
      {!repos.length ? <Note>看板还没认出任何仓库。</Note> : null}
      {edit ? <RepoDialog s={s} name={edit} onClose={() => setEdit('')} /> : null}
    </section>
  );
}

function Switches({ s }: { s: SettingsData }) {
  const toast = useToast();
  const save = useSaveSettings();
  const keys = Object.keys(s.switches);
  return (
    <section>
      <h2>
        开关<span className="why">默认都关，要你点头才开；每次改都是你的点击</span>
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
                  { onSuccess: () => toast.show(`${title}：已${v ? '打开' : '关闭'}`, 'ok') },
                )
              }
            />
          </div>
        );
      })}
      {!keys.length ? <Note>没有开关。</Note> : null}
    </section>
  );
}

/** 列上限 (design H1 extra 6, Jira's column constraints): an optional max per column; the board's column head turns
 *  red when it holds more. Empty = no limit. */
function WipLimits({ s }: { s: SettingsData }) {
  const save = useSaveSettings();
  const toast = useToast();
  const wip = s.ui?.wip ?? {};
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(COLS.map(([c]) => [c, wip[c] ? String(wip[c]) : ''])));
  const commit = (col: string, v: string) => {
    const t = v.trim();
    const n = t === '' ? null : Number(t);
    if (n !== null && (!Number.isInteger(n) || n < 1 || n > 999)) return toast.show('列上限要是 1 到 999 的整数，或留空', 'error');
    if ((wip[col] ?? null) === n) return;
    save.mutate({ ui: { wip: { ...wip, [col]: n } } }, { onSuccess: () => toast.show(n ? `「${colLabel(col)}」上限 ${n}` : `「${colLabel(col)}」不设上限`, 'ok') });
  };
  return (
    <section>
      <h2>列上限</h2>
      <div className="srow">
        <div className="tx">
          <b>每列最多放几张卡</b>
          <span>像 Jira 的列约束：超过时看板上这一列的标题变红；留空 = 不限</span>
        </div>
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
              placeholder="不限"
              aria-label={`${label} 的列上限`}
              value={draft[c] ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, [c]: e.target.value }))}
              onBlur={(e) => commit(c, e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </label>
        ))}
      </div>
    </section>
  );
}

function EditorTerminal({ s }: { s: SettingsData }) {
  const note = lockedNote(s);
  const editor =
    s.editor ||
    (s.editor_resolved?.value
      ? `${s.editor_resolved.value}（自动找到）`
      : '（没设，也没找到 idea 命令）');
  return (
    <section>
      <h2>编辑器与终端</h2>
      <div className="srow">
        <div className="tx">
          <b>编辑器</b>
          <span>“编辑器打开”用它；没设时用 JetBrains 的 idea 命令</span>
        </div>
      </div>
      <div className="lockpad">
        <LockedValue value={editor} note="只能在 config.json 里改" title={note} />
      </div>
      <div className="srow">
        <div className="tx">
          <b>终端</b>
          <span>“终端打开”用的 App</span>
        </div>
      </div>
      <div className="lockpad">
        <LockedValue
          value={s.terminal_app || 'Terminal'}
          note="只能在 config.json 里改"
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
      done(`已添加标签「${tag}」`);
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
      done(b.name !== undefined ? `已改名为「${b.name}」` : '颜色已保存');
    },
    onError: fail,
  });
  const rm = useMutation({
    mutationFn: (t: TagRow) => del(`/api/v2/tags/${enc(t.id)}`),
    onSuccess: (_r, t) => {
      setDeleting(null);
      done(`已删除标签「${t.name}」`);
    },
    onError: fail,
  });
  return (
    <section>
      <h2>标签</h2>
      {q.isLoading ? <Note>正在读标签…</Note> : null}
      {q.error ? <Note error>读不到标签：{errMsg(q.error)}</Note> : null}
      {(q.data ?? []).map((t) => (
        <div className="srow" key={t.id}>
          <input
            type="color"
            value={t.color}
            aria-label={`${t.name} 的颜色`}
            onChange={(e) => upd.mutate({ id: t.id, color: e.target.value })}
          />
          <div className="tx">
            {renaming?.id === t.id ? (
              <TextField
                value={renaming.name}
                onChange={(v) => setRenaming({ id: t.id, name: v })}
                ariaLabel="新名字"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && renaming.name.trim())
                    upd.mutate({ id: t.id, name: renaming.name.trim() });
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <b>{t.name}</b>
            )}
            <span>{t.count} 个任务</span>
          </div>
          {renaming?.id === t.id ? (
            <>
              <Button
                variant={m3 ? 'text' : 'secondary'}
                className="sm"
                onClick={() => setRenaming(null)}
              >
                取消
              </Button>
              <Button
                variant="primary"
                className="sm"
                disabled={!renaming.name.trim()}
                onClick={() => upd.mutate({ id: t.id, name: renaming.name.trim() })}
              >
                保存
              </Button>
            </>
          ) : (
            <>
              <Button
                variant={m3 ? 'text' : 'secondary'}
                className="sm"
                onClick={() => setRenaming({ id: t.id, name: t.name })}
              >
                改名
              </Button>
              <Button variant="danger" className="sm" onClick={() => setDeleting(t)}>
                删除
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
          aria-label="新标签颜色"
        />
        <TextField
          value={name}
          onChange={setName}
          placeholder="新标签名"
          ariaLabel="新标签名"
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && add.mutate(name.trim())}
        />
        <Button onClick={() => add.mutate(name.trim())} disabled={!name.trim() || add.isPending}>
          添加
        </Button>
      </div>
      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`删除标签「${deleting?.name ?? ''}」？`}
        actions={
          <>
            <Button variant={m3 ? 'text' : 'secondary'} onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              onClick={() => deleting && rm.mutate(deleting)}
              disabled={rm.isPending}
            >
              删除
            </Button>
          </>
        }
      >
        <div className="hint">会从 {deleting?.count ?? 0} 个任务上去掉这个标签，删了不能恢复。</div>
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
    <section>
      <h2>
        斜杠命令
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
        {q.isLoading ? <Note>正在读命令…</Note> : null}
        {q.error ? <Note error>读不到命令：{errMsg(q.error)}</Note> : null}
        {q.data && !q.data.length ? <Note>没找到这个 agent 的命令。</Note> : null}
        {(q.data ?? []).map((c) => (
          <div className="srow" key={c.name}>
            <div className="tx">
              <b className="mono">{c.name}</b>
              <span>{c.description || '（没有说明）'}</span>
            </div>
            <span className="tag">{SCOPE_LABEL[c.scope] ?? c.scope}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** /settings (docs/api-v3.md § I, § L; design/v2-workspace.html 6 · design/board-m3.html 4 设置). */
/** 执行器: which agent CLIs are installed, their version, whether this Mac ran them, and a one-line check. */
function Executors({ s }: { s: SettingsData }) {
  const m3 = useSkin() === 'material3';
  const qc = useQueryClient();
  const toast = useToast();
  const list = (s.executors ?? []).slice().sort((a, b) => Number(b.installed) - Number(a.installed));
  const check = useMutation({
    mutationFn: (name: string) => post<{ ok: true; check: ExecutorCheck }>(`/api/v2/executors/${enc(name)}/check`, {}),
    onSuccess: (r, name) => {
      toast.show(r.check.ok ? `${name} 能用（${(r.check.ms / 1000).toFixed(1)} 秒）` : `${name} 没跑通：${r.check.note}`, r.check.ok ? 'ok' : 'error');
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['board'] });
    },
    onError: (e) => toast.show(errMsg(e), 'error'),
  });
  const muted = { color: m3 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--ter)' };
  const bad = { color: m3 ? 'var(--md-sys-color-error)' : 'var(--red)' };
  const good = { color: m3 ? 'var(--md-sys-color-primary)' : 'var(--green)' };
  return (
    <section>
      <h2>执行器</h2>
      {list.map((e) => {
        const c = e.last_check;
        const running = check.isPending && check.variables === e.name;
        return (
          <div className="srow" key={e.name} data-executor={e.name}>
            <div className="tx">
              <b>{e.label}</b>
              <span>
                {e.installed ? [e.version || '版本读不到', e.path].filter(Boolean).join(' · ') : '没装'}
                {e.installed ? (e.tested ? ' · 本机实测过' : ' · 按官方文档接的，还没在本机跑过') : ''}
              </span>
              {c ? (
                <span style={c.ok ? good : bad} title={c.note}>
                  上次试：{c.ok ? `能用（${(c.ms / 1000).toFixed(1)} 秒）` : `没跑通 · ${c.note}`} · {agoText(c.at)}
                </span>
              ) : e.installed ? (
                <span style={muted}>还没试过：点「试一下」会真跑一句「只回复 OK」，看能不能启动、登录没有</span>
              ) : null}
            </div>
            <Button disabled={!e.installed || running} onClick={() => check.mutate(e.name)}>
              {running ? '试着…' : '试一下'}
            </Button>
          </div>
        );
      })}
    </section>
  );
}

export function SettingsView() {
  const s = useSettings();
  return (
    <>
      <div className="head">
        <div className="crumb">设置</div>
        <div className="title">
          <h1>设置</h1>
        </div>
      </div>
      <div className="page">
        <div className="settings">
          <Appearance />
          {s.isLoading ? <Note>正在读设置…</Note> : null}
          {s.error ? <Note error>读不到设置：{errMsg(s.error)}</Note> : null}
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
    </>
  );
}
