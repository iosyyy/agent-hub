// The setup check's wording: every row of GET /api/v2/setup carries facts, and this file turns them into the label,
// the grey detail line, the state word and the "How" steps the page shows (design T2).
import type {
  SetupAgent,
  SetupFileChange,
  SetupGroup,
  SetupInstallReply,
  SetupRow,
  SetupStatus,
} from '@shared/types';

import { t, tn } from '@/i18n';
import { ago } from '@/lib/board';

export type { SetupAgent, SetupFileChange, SetupGroup, SetupInstallReply, SetupRow, SetupStatus };

/** The separator between the facts of one line. */
export const DOT = ' · ';

export const AGENT_NAME: Record<SetupAgent, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
};

export const groupLabel = (g: SetupGroup): string => (g.id === 'hub' ? t('The hub') : g.label);

export function rowLabel(r: SetupRow): string {
  switch (r.kind) {
    case 'hooks':
      return t('Hooks');
    case 'mcp':
      return 'MCP';
    case 'runs':
      return t('Can it run');
    case 'gemini':
      return 'Gemini CLI';
    case 'data':
      return t('Data dir');
    case 'proxy':
      return t('Live proxy');
    default:
      return 'GitHub';
  }
}

/** "2.1" from "2.1.40": the page shows major.minor, the full version is in the tooltip. */
export const shortVersion = (v: string | undefined): string =>
  (v ?? '').split('.').slice(0, 2).join('.');

export function bytesText(n: number | undefined): string {
  const mb = (n ?? 0) / (1024 * 1024);
  if (mb < 1) return `${Math.max(0, Math.round((n ?? 0) / 1024))} KB`;
  return mb < 1024 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

const cli = (r: SetupRow): string =>
  [r.binary ?? r.agent ?? '', shortVersion(r.version)].filter(Boolean).join(' ');

/** The grey line of a row. */
export function rowDetail(r: SetupRow, now: number): string {
  const app = r.agent ? AGENT_NAME[r.agent] : '';
  const dot = DOT;
  switch (r.kind) {
    case 'hooks':
      if (r.reason === 'no_app') return t('{name} isn\'t on this Mac', { name: app });
      if (r.reason === 'not_installed') return t('No hooks installed');
      if (r.reason === 'trust')
        return t('Installed, but {name} doesn\'t trust these hooks yet', { name: app });
      if (r.reason === 'restart') return t('Plugin installed; restart {name} to load it', { name: app });
      if (r.reason === 'hooks_off') return t('Installed, but hooks are turned off in {name}', { name: app });
      if (r.reason === 'migrated') return t('An old migrated hook group still reports as Claude');
      if (r.reason === 'partial')
        return tn(r.events ?? 0, '{n} event · some are missing', '{n} events · some are missing');
      return (
        tn(r.events ?? 0, '{n} event', '{n} events') + dot + t('in {file}', { file: r.file ?? '' })
      );
    case 'mcp':
      if (r.reason === 'no_app') return t('{name} isn\'t on this Mac', { name: app });
      if (r.state !== 'ok') return t('Not configured');
      if (r.shared) return t('Uses the existing {name} config', { name: r.name ?? '' });
      if (r.pre_approved) return `${r.name}${dot}${t('writes pre-approved')}`;
      if (r.tools) return `${r.name}${dot}${tn(r.tools, '{n} tool', '{n} tools')}`;
      return r.name ?? '';
    case 'runs':
      if (r.reason === 'not_found') return t('{name} not found', { name: r.binary ?? '' });
      if (r.reason === 'test_failed') return [cli(r), r.note].filter(Boolean).join(dot);
      return r.tested_at
        ? `${cli(r)}${dot}${t('tested {ago}', { ago: ago(r.tested_at, now) })}`
        : cli(r);
    case 'gemini': {
      if (r.reason === 'no_app') return t('{name} isn\'t on this Mac', { name: app });
      if (r.reason === 'bad_settings') return t('Its settings.json isn\'t valid JSON');
      if (r.reason === 'not_installed') return t('No hooks installed');
      const parts = [
        tn(r.events ?? 0, '{n} event', '{n} events'),
        r.mcp ? t('MCP configured') : t('MCP not configured'),
      ];
      if (r.version) parts.push(`gemini ${shortVersion(r.version)}`);
      if (r.reason === 'test_failed' && r.note) parts.push(r.note);
      return parts.join(dot);
    }
    case 'data':
      return [
        r.path ?? '',
        r.db_version != null ? t('database v{v}', { v: r.db_version }) : '',
        bytesText(r.size_bytes),
      ]
        .filter(Boolean)
        .join(dot);
    case 'proxy': {
      const ports = t('Ports {a}–{b}', { a: r.ports?.[0] ?? '', b: r.ports?.[1] ?? '' });
      return r.state === 'ok' ? ports : `${ports}${dot}${t('not running')}`;
    }
    default:
      if (r.reason === 'not_found') return t('{name} not found', { name: 'gh' });
      if (r.reason === 'sign_in') return t('gh isn\'t signed in');
      return r.refreshed_at
        ? `${t('gh signed in')}${dot}${t('PRs refreshed {ago}', { ago: ago(r.refreshed_at, now) })}`
        : t('gh signed in');
  }
}

/** The coloured state word: OK, a short reason for "needs attention", Not installed. */
export function stateText(r: SetupRow): string {
  if (r.state === 'ok') return t('OK');
  switch (r.reason) {
    case 'trust':
      return t('Needs your trust');
    case 'restart':
      return t('Restart needed');
    case 'partial':
      return t('Incomplete');
    case 'hooks_off':
      return t('Turned off');
    case 'migrated':
      return t('Old hooks left');
    case 'test_failed':
      return t('Test failed');
    case 'not_running':
      return t('Not running');
    case 'sign_in':
      return t('Not signed in');
    case 'not_found':
    case 'no_app':
      return t('Not found');
    case 'bad_settings':
    case 'no_data':
      return t('Can\'t read');
    default:
      return t('Not installed');
  }
}

export const STATE_GLYPH: Record<SetupRow['state'], string> = { ok: '✓', attention: '!', missing: '✕' };

/** What only the user can do, as short steps. Empty when the row has no "How". */
export function howSteps(r: SetupRow): { title: string; steps: string[] } {
  const again = t('Come back and check again');
  switch (`${r.kind}:${r.reason}`) {
    case 'hooks:trust':
      return {
        title: t('Trust the hooks in Codex'),
        steps: [
          t('Open Codex in a terminal'),
          t('When it lists the new hooks, trust the Agent Hub ones'),
          again,
        ],
      };
    case 'hooks:hooks_off':
      return {
        title: t('Turn hooks back on in Codex'),
        steps: [t('Open ~/.codex/config.toml'), t('Under [features], set hooks = true'), again],
      };
    case 'hooks:restart':
      return {
        title: t('Restart Antigravity'),
        steps: [t('Quit Antigravity'), t('Open it again'), again],
      };
    case 'hooks:migrated':
      return {
        title: t('Remove the old hook group'),
        steps: [
          t('Run in a terminal: {cmd}', { cmd: 'hub agents install --antigravity --replace-migrated' }),
          t('Quit Antigravity'),
          t('Open it again'),
        ],
      };
    case 'runs:not_found':
      return {
        title: t('Install the {name} CLI', { name: r.binary ?? '' }),
        steps: [
          t('Install {name} the way its docs say', { name: r.binary ?? '' }),
          t('Make sure it is on your PATH'),
          again,
        ],
      };
    case 'proxy:not_running':
      return {
        title: t('Start the live proxy'),
        steps: [t('Run in a terminal: {cmd}', { cmd: 'hub ensure' }), again],
      };
    case 'github:sign_in':
      return {
        title: t('Sign in to GitHub'),
        steps: [t('Run in a terminal: {cmd}', { cmd: 'gh auth login' }), t('Follow its prompts'), again],
      };
    case 'github:not_found':
      return {
        title: t('Install the GitHub CLI'),
        steps: [
          t('Install {name} the way its docs say', { name: 'gh' }),
          t('Run in a terminal: {cmd}', { cmd: 'gh auth login' }),
          again,
        ],
      };
    default:
      return { title: '', steps: [] };
  }
}

/** "9 OK · 2 need attention" (rows that are not installed are not counted as needing attention). */
export function summaryText(s: Pick<SetupStatus, 'counts'>): string {
  return `${t('{n} OK', { n: s.counts.ok })}${DOT}${tn(s.counts.attention, '{n} needs attention', '{n} need attention')}`;
}

export const changeText = (f: SetupFileChange): string =>
  f.change === 'create' ? t('new file') : f.change === 'update' ? t('changed, backup kept') : t('no change');
