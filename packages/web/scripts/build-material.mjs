#!/usr/bin/env node
// Bundles Material Web (packages/ui/src/lib/material-entry.ts) into one minified ES module, public/m3/material.js,
// which the <head> boot script loads in the material3 skin (packages/ui/src/lib/boot.ts). Kept out of the Next
// bundle so it can start loading before the app's chunks and define the md-* elements before the first paint.
// Runs before `next build` and `next dev` (package.json); the output is git-ignored.
import { mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'rolldown';

const here = dirname(fileURLToPath(import.meta.url));
const entry = join(here, '..', '..', 'ui', 'src', 'lib', 'material-entry.ts');
const out = join(here, '..', 'public', 'm3', 'material.js');

mkdirSync(dirname(out), { recursive: true });
await build({
  input: entry,
  logLevel: 'warn',
  output: { file: out, format: 'esm', minify: true, codeSplitting: false },
});
console.log(`material bundle: ${out} (${Math.round(statSync(out).size / 1024)} KB)`);
