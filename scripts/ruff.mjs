#!/usr/bin/env node
// Runs ruff (Python lint / format) for `pnpm lint` and `pnpm format`, from PATH, else `uvx ruff`, else
// `pipx run ruff`. Config: pyproject.toml.
//
//   node scripts/ruff.mjs check            strict on STRICT paths; REPORT paths are listed with counts but do not
//                                          fail yet (their owners clean them up, then move them to STRICT)
//   node scripts/ruff.mjs format <paths>   ruff format
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STRICT = ['scripts'];
const REPORT = ['agent_hub', 'bin', 'tests'];

function runner() {
  for (const [cmd, pre] of [
    ['ruff', []],
    ['uvx', ['ruff']],
    ['pipx', ['run', 'ruff']],
  ]) {
    const r = spawnSync(cmd, [...pre, '--version'], { encoding: 'utf8' });
    if (r.status === 0) return [cmd, pre];
  }
  console.error('ruff not found: install it (pip install ruff / brew install ruff), or install uv to use uvx.');
  process.exit(1);
}

const [cmd, pre] = runner();
const run = (args, opts = {}) =>
  spawnSync(cmd, [...pre, ...args], { cwd: ROOT, stdio: 'inherit', ...opts });
const [mode, ...rest] = process.argv.slice(2);

if (mode === 'format') {
  process.exit(run(['format', ...(rest.length ? rest : STRICT)]).status ?? 1);
}
if (mode !== 'check') {
  console.error('usage: node scripts/ruff.mjs check | format [paths]');
  process.exit(2);
}
const strict = run(['check', ...STRICT]);
const report = spawnSync(cmd, [...pre, 'check', '--statistics', '--exit-zero', ...REPORT], {
  cwd: ROOT,
  encoding: 'utf8',
});
const out = (report.stdout || '').trim();
if (out && !/All checks passed/.test(out)) {
  console.log(`\nruff (report only, not a failure) ${REPORT.join(' ')}:\n${out}`);
}
process.exit(strict.status ?? 1);
