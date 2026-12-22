import { type ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { test as base } from '@playwright/test';

// Every spec imports `test` (and `expect`, `Page`, …) from here, not from '@playwright/test'.
//
// The specs run in parallel and most of them write: they create tasks, drag cards and lanes, send messages to a
// run, switch the language. Against one shared mock server a test saw whatever the others had done so far (a lane
// that appeared between two reads of the lane order, a run that another spec had just messaged), so the result
// depended on timing. Here each worker starts a mock server of its own (free ports picked by the system) and puts
// it back to the seed data before every test: a test only ever sees its own writes, in any order, on any retry.
export * from '@playwright/test';

type Mock = { url: string; port: number; contentPort: number };

const READY = /Mock API: http:\/\/127\.0\.0\.1:(\d+)\/\s+content port: (\d+)/;

function startMock(webDir: string): Promise<{ proc: ChildProcess; mock: Mock }> {
  const script = path.resolve(webDir, '../../scripts/dev/mock_api.py');
  const args = [script, '--port', '0', '--content-port', '0', '--static', path.join(webDir, 'out'), '--lang', 'en'];
  // stdin stays open as a lifeline: the mock exits when this worker goes away, however that happens
  const proc = spawn('python3', [...args, '--stdin-lifeline'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let err = '';
  proc.stderr!.on('data', (d: Buffer) => (err = (err + String(d)).slice(-2000))); // also keeps the pipe drained
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error(`the mock server did not start in 30 s\n${err}`));
    }, 30_000);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`the mock server exited (${code}) before it was ready\n${err}`));
    });
    createInterface({ input: proc.stdout! }).on('line', (line) => {
      const m = READY.exec(line);
      if (!m) return;
      clearTimeout(timer);
      const port = Number(m[1]);
      resolve({ proc, mock: { url: `http://127.0.0.1:${port}`, port, contentPort: Number(m[2]) } });
    });
  });
}

export const test = base.extend<{ seedData: void }, { mock: Mock }>({
  mock: [
    // Playwright reads the fixture's dependencies from this destructuring pattern, so it has to be `{}`.
     
    async ({}, provide, workerInfo) => {
      const { proc, mock } = await startMock(path.resolve(workerInfo.project.testDir, '..'));
      await provide(mock);
      proc.kill();
    },
    { scope: 'worker' },
  ],
  baseURL: async ({ mock }, provide) => {
    await provide(mock.url);
  },
  seedData: [
    async ({ mock }, provide) => {
      const r = await fetch(`${mock.url}/api/v2/_mock/reset`, { method: 'POST', headers: { 'X-Agent-Hub': '1' } });
      if (!r.ok) throw new Error(`mock reset failed: ${r.status}`);
      await provide();
    },
    { auto: true },
  ],
});
