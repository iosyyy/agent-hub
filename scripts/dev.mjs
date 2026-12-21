#!/usr/bin/env node
// `pnpm dev`: a backend on free ports + `next dev` with /api/* proxied to it. Prints both URLs; Ctrl-C stops both.
//
//   pnpm dev            real backend: `bin/hub serve` with its own data dir (.dev-data/, git-ignored)
//   pnpm dev --mock     the dev fixture server (scripts/dev/mock_api.py) seeded from the bundled fixture,
//                       for clicking every action without touching real sessions
//   pnpm dev --skin material3   ask the mock to report that skin (or open the page with ?skin=material3)
//
// Environment: AGENT_HUB_DEV_DATA (data dir, default <repo>/.dev-data), FRONTEND_PORT / BACKEND_PORT (fixed ports).
// Never touches the installed hub on 18800/18801.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const MOCK = args.includes('--mock');
const skinArg = args.includes('--skin') ? args[args.indexOf('--skin') + 1] : '';
const RESERVED = new Set([18800, 18801]);

function free(port) {
  return new Promise((res) => {
    const s = net.createServer();
    s.once('error', () => res(false));
    s.listen(port, '127.0.0.1', () => s.close(() => res(true)));
  });
}

/** First free port from `start` (skipping the installed hub's ports). */
async function pick(start, envName) {
  const fixed = Number(process.env[envName]);
  if (fixed) return fixed;
  for (let p = start; p < start + 200; p++) if (!RESERVED.has(p) && (await free(p))) return p;
  throw new Error(`no free port near ${start}`);
}

const backend = await pick(18900, 'BACKEND_PORT');
const content = await pick(backend + 1, 'CONTENT_PORT');
const frontend = await pick(3000, 'FRONTEND_PORT');
const origin = `http://127.0.0.1:${frontend}`;

const children = [];
function run(cmd, argv, opts) {
  const child = spawn(cmd, argv, { stdio: 'inherit', detached: true, ...opts });
  children.push(child);
  child.on('exit', (code) => {
    if (!stopping) {
      console.error(`\n${cmd} exited (${code}); stopping everything`);
      stop(code ?? 1);
    }
  });
  return child;
}

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    try {
      process.kill(-c.pid, 'SIGTERM'); // the whole process group (next dev starts workers)
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

if (MOCK) {
  const argv = [
    join(ROOT, 'scripts/dev/mock_api.py'),
    '--port',
    String(backend),
    '--content-port',
    String(content),
    '--allow-origin',
    origin,
  ];
  if (skinArg) argv.push('--skin', skinArg);
  run('python3', argv);
} else {
  const data = process.env.AGENT_HUB_DEV_DATA || join(ROOT, '.dev-data');
  if (!existsSync(data)) {
    mkdirSync(data, { recursive: true });
    // Seed: the sample board for reference / offline use, and a note. The real server still builds its board from
    // discovery (this Mac's Claude / Codex sessions); use --mock to see only the fixture.
    copyFileSync(
      join(ROOT, 'packages/web/src/fixtures/board-v2.json'),
      join(data, 'fixture-board.json'),
    );
    writeFileSync(
      join(data, 'README.txt'),
      'Dev data dir for `pnpm dev` (git-ignored). Safe to delete.\n',
    );
  }
  run(join(ROOT, 'bin/hub'), ['serve'], {
    env: {
      ...process.env,
      AGENT_HUB_PORT: String(backend),
      AGENT_HUB_CONTENT_PORT: String(content),
      AGENT_HUB_DATA: data,
    },
  });
}

// the Material Web bundle the material3 skin loads from <head> (public/m3/material.js)
execFileSync(process.execPath, [join(ROOT, 'packages/web/scripts/build-material.mjs')], { stdio: 'inherit' });

run(
  'pnpm',
  [
    '--filter',
    '@agent-hub/web',
    'exec',
    'next',
    'dev',
    '--hostname',
    '127.0.0.1',
    '--port',
    String(frontend),
  ],
  {
    cwd: ROOT,
    env: {
      ...process.env,
      AGENT_HUB_API: `http://127.0.0.1:${backend}`,
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
);

console.log(`
  Agent Hub dev environment
  Front end (next dev): ${origin}/
  Back end${MOCK ? ' (mock API)' : ' (bin/hub serve)'}: http://127.0.0.1:${backend}/api/v2/board
  Content port: http://127.0.0.1:${content}/
  Ctrl-C stops everything
`);
