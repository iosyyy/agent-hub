import type { ProfileSetting } from '../workspace-tabs/types';
import {
  draftOf,
  LOCKED_PROFILE,
  lockedNote,
  profilesPatch,
  repoLine,
  stripLocked,
  validatePortEnv,
  validateProfile,
} from './settings';

const prof = (name: string, extra: Partial<ProfileSetting> = {}): ProfileSetting => ({
  name,
  label: name,
  executor: 'claude',
  model: `m-${name}`,
  cap: 1,
  extra_args: ['--add-dir', '../shared'],
  mcp_config: '/x/mcp.json',
  use_for: '',
  locked: { mcp_config: true, extra_args: true },
  ...extra,
});

describe('settings rules', () => {
  it('validates the editable profile fields like the server', () => {
    expect(validateProfile(draftOf(prof('opus')))).toEqual({});
    expect(validateProfile({ ...draftOf(prof('opus')), model: ' ', cap: '9' })).toEqual({
      model: '模型不能为空',
      cap: '要是 1-8 的整数',
    });
    expect(validateProfile({ ...draftOf(prof('opus')), cap: '1.5' }).cap).toBe('要是 1-8 的整数');
    expect(validateProfile({ ...draftOf(prof('opus')), cap: '' })).toEqual({});
  });

  it('a profile PATCH sends every profile (the set is replaced) and never a file-only field', () => {
    const all = { opus: prof('opus'), codex: prof('codex', { executor: 'codex', cap: null }) };
    const body = profilesPatch(all, 'opus', {
      ...draftOf(all.opus),
      label: ' Opus 新名字 ',
      cap: '2',
    });
    expect(Object.keys(body.profiles)).toEqual(['opus', 'codex']);
    expect(body.profiles.opus).toEqual({
      label: 'Opus 新名字',
      executor: 'claude',
      model: 'm-opus',
      use_for: '',
      cap: 2,
    });
    expect(body.profiles.codex).toEqual({
      label: 'codex',
      executor: 'codex',
      model: 'm-codex',
      use_for: '',
    });
    for (const p of Object.values(body.profiles))
      for (const k of [...LOCKED_PROFILE, 'locked', 'name']) expect(p).not.toHaveProperty(k);
  });

  it('the locked note names the config file the server reports', () => {
    expect(lockedNote(undefined)).toBe('只能在 config.json 里改');
    expect(lockedNote({ config_path: '/d/config.json' } as never)).toBe(
      '只能在 /d/config.json 里改',
    );
  });

  it('stripLocked removes file-only keys', () => {
    expect(
      stripLocked({ dev_port_env: 'PORT', dev_script: 'rm -rf /', path: '/' }, [
        'dev_script',
        'path',
      ]),
    ).toEqual({ dev_port_env: 'PORT' });
  });

  it('dev_port_env must be an env name the system does not rely on', () => {
    expect(validatePortEnv('FRONTEND_PORT')).toBe('');
    expect(validatePortEnv('')).toBe('');
    expect(validatePortEnv('port')).toMatch('大写字母');
    expect(validatePortEnv('PATH')).toBe('不能用系统保留的变量 PATH');
    expect(validatePortEnv('AGENT_HUB_PORT')).toBe('不能用系统保留的变量 AGENT_HUB_PORT');
    expect(validatePortEnv('DYLD_X')).toMatch('保留');
  });

  it('describes a repo row', () => {
    expect(repoLine(undefined, null)).toBe('没找到本地仓库，不能派发');
    expect(repoLine(undefined, '/r')).toBe('/r');
    expect(
      repoLine(
        {
          name: 'h5',
          short: 'h5',
          side: '前端',
          path: '/r',
          setup_script: null,
          cleanup_script: null,
          dev_script: 'pnpm dev',
          dev_port_env: 'PORT',
          copy_files: [],
        },
        '/r',
      ),
    ).toBe('/r · dev 脚本 pnpm dev · 端口变量 PORT');
  });
});
