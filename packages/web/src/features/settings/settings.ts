// Settings page rules (docs/api-v3.md § I): which fields are editable over HTTP, what a PATCH may carry, and the
// same checks the server makes, so the page says what is wrong before it asks.
import { t } from '@/i18n';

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
export const lockedNote = (s: SettingsData | undefined) =>
  t('Can only be changed in {v0}', { v0: configPath(s) });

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
  if (d.label.length > 60) e.label = t('The display name is at most 60 characters');
  if (!d.model.trim()) e.model = t('The model cannot be empty');
  else if (d.model.length > 100) e.model = t('The model name is at most 100 characters');
  if (d.use_for.length > 100) e.use_for = t('At most 100 characters');
  if (d.cap.trim() !== '') {
    const n = Number(d.cap);
    if (!Number.isInteger(n) || n < 1 || n > 8) e.cap = t('Must be an integer from 1 to 8');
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
    return t(
      'Must be an environment variable name (capital letters, digits, underscores), like PORT',
    );
  if (RESERVED_ENV.has(s) || RESERVED_PREFIX.some((p) => s.startsWith(p)))
    return t('Cannot use the reserved variable {s}', { s });
  return '';
}

/** PATCH /api/v2/repos/<name>: the only HTTP-editable repo field. */
export const repoPatch = (envName: string) => ({ dev_port_env: envName.trim() || 'PORT' });

/** The repo row's second line. */
export function repoLine(r: RepoSetting | undefined, fallbackPath: string | null): string {
  const path = r?.path ?? fallbackPath;
  if (!path) return t('No local repo found; cannot dispatch');
  const bits = [path];
  if (r?.dev_script) bits.push(t('dev script {dev_script}', { dev_script: r.dev_script }));
  if (r) bits.push(t('port variable {v0}', { v0: r.dev_port_env || 'PORT' }));
  return bits.join(' · ');
}

export const SWITCH_TEXT: Record<string, [string, string]> = {
  get browser_notifications(): [string, string] {
    return [
      t('Browser notifications'),
      t('A system notification when something needs you, CI fails or there is a breakthrough'),
    ];
  },
  get sound(): [string, string] {
    return [t('Sound'), t('Plays together with browser notifications')];
  },
  get auto_dispatch_new_issues(): [string, string] {
    return [
      t('Take new tasks automatically'),
      t('New tasks are dispatched to a free profile automatically'),
    ];
  },
  get publish_docs_to_claude_ai(): [string, string] {
    return [t('Publish docs to claude.ai'), t('Each doc still needs your go-ahead')];
  },
};
export const switchText = (k: string): [string, string] =>
  SWITCH_TEXT[k] ?? [k, t('(no description for this switch)')];

export const SCOPE_LABEL: Record<string, string> = {
  get user() {
    return t('Personal');
  },
  get project() {
    return t('Repo');
  },
  get skill() {
    return t('Skill');
  },
};
