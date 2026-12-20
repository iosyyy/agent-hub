// Settings page rules (docs/api-v3.md § I): which fields are editable over HTTP, what a PATCH may carry, and the
// same checks the server makes, so the page says what is wrong before it asks.
import type { ProfileSetting, RepoSetting, SettingsData } from '../workspace-tabs/types';

/** File-only fields: they make the hub run a program or copy files, so only <data>/config.json changes them. */
export const LOCKED_PROFILE = ['mcp_config', 'extra_args'] as const;
export const LOCKED_REPO = [
  'path',
  'setup_script',
  'cleanup_script',
  'dev_script',
  'copy_files',
] as const;
export const LOCKED_SETTINGS = ['editor', 'terminal_app'] as const;
export const EDITABLE_PROFILE = ['label', 'executor', 'model', 'cap', 'use_for'] as const;

/** Where the user's config file is (GET /api/v2/settings → config_path; "config.json" until it has loaded). */
export const configPath = (s: SettingsData | undefined) => s?.config_path || 'config.json';
export const lockedNote = (s: SettingsData | undefined) => `只能在 ${configPath(s)} 里改`;

export type ProfileDraft = {
  label: string;
  executor: string;
  model: string;
  cap: string;
  use_for: string;
};

export const draftOf = (p: ProfileSetting): ProfileDraft => ({
  label: p.label || p.name,
  executor: p.executor || 'claude',
  model: p.model || '',
  cap: p.cap === null || p.cap === undefined ? '' : String(p.cap),
  use_for: p.use_for || '',
});

/** Chinese messages per field; empty object = fine. Mirrors agent_hub/settings.py _check_profile. */
export function validateProfile(d: ProfileDraft): Partial<Record<keyof ProfileDraft, string>> {
  const e: Partial<Record<keyof ProfileDraft, string>> = {};
  if (d.label.length > 60) e.label = '显示名最多 60 个字';
  if (!d.model.trim()) e.model = '模型不能为空';
  else if (d.model.length > 100) e.model = '模型名最多 100 个字';
  if (d.use_for.length > 100) e.use_for = '最多 100 个字';
  if (d.cap.trim() !== '') {
    const n = Number(d.cap);
    if (!Number.isInteger(n) || n < 1 || n > 8) e.cap = '要是 1-8 的整数';
  }
  return e;
}

/**
 * PATCH /api/v2/settings body for one edited profile. `profiles` replaces the whole set on the server, so every
 * profile is sent — each with its editable fields only: a locked field left out keeps the file's value, while
 * sending a changed one would be refused with 403.
 */
export function profilesPatch(all: Record<string, ProfileSetting>, name: string, d: ProfileDraft) {
  const profiles: Record<string, Record<string, unknown>> = {};
  for (const [n, p] of Object.entries(all)) {
    const src = n === name ? d : draftOf(p);
    const out: Record<string, unknown> = {
      label: src.label.trim() || n,
      executor: src.executor,
      model: src.model.trim(),
      use_for: src.use_for.trim(),
    };
    if (src.cap.trim() !== '') out.cap = Number(src.cap);
    profiles[n] = out;
  }
  return { profiles };
}

/** Removes file-only keys from anything about to be PATCHed (defence in depth; the server checks too). */
export function stripLocked<T extends Record<string, unknown>>(
  body: T,
  locked: readonly string[],
): Partial<T> {
  return Object.fromEntries(
    Object.entries(body).filter(([k]) => !locked.includes(k)),
  ) as Partial<T>;
}

const RESERVED_ENV = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'PWD',
  'OLDPWD',
  'TMPDIR',
  'TERM',
  'LANG',
  'LC_ALL',
  'IFS',
  'PS4',
  'ENV',
  'BASH_ENV',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONSTARTUP',
  'NODE_OPTIONS',
  'NODE_PATH',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'SSH_AUTH_SOCK',
  'HOST',
]);
const RESERVED_PREFIX = [
  'AGENT_HUB_',
  'CLAUDE',
  'ANTHROPIC_',
  'CODEX_',
  'OPENAI_',
  'LD_',
  'DYLD_',
  'GIT_',
];

/** dev_port_env: an environment variable name that is not one the system or the hub relies on. '' = fine. */
export function validatePortEnv(v: string): string {
  const s = v.trim() || 'PORT';
  if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(s))
    return '要是环境变量名（大写字母、数字、下划线），比如 PORT';
  if (RESERVED_ENV.has(s) || RESERVED_PREFIX.some((p) => s.startsWith(p)))
    return `不能用系统保留的变量 ${s}`;
  return '';
}

/** PATCH /api/v2/repos/<name>: the only HTTP-editable repo field. */
export const repoPatch = (envName: string) => ({ dev_port_env: envName.trim() || 'PORT' });

/** The repo row's second line. */
export function repoLine(r: RepoSetting | undefined, fallbackPath: string | null): string {
  const path = r?.path ?? fallbackPath;
  if (!path) return '没找到本地仓库，不能派发';
  const bits = [path];
  if (r?.dev_script) bits.push(`dev 脚本 ${r.dev_script}`);
  if (r) bits.push(`端口变量 ${r.dev_port_env || 'PORT'}`);
  return bits.join(' · ');
}

export const SWITCH_TEXT: Record<string, [string, string]> = {
  browser_notifications: ['浏览器通知', '等你处理、CI 失败、突破时弹系统通知'],
  sound: ['提示音', '和浏览器通知同时响'],
  auto_dispatch_new_issues: ['自动接新任务', '新建的任务自动派给有空的档位'],
  publish_docs_to_claude_ai: ['发布文档到 claude.ai', '每篇仍要你点头'],
};
export const switchText = (k: string): [string, string] =>
  SWITCH_TEXT[k] ?? [k, '（这个开关没有说明）'];

export const SCOPE_LABEL: Record<string, string> = { user: '个人', project: '仓库', skill: '技能' };
