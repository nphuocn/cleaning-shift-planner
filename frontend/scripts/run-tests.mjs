/**
 * Bundles the TypeScript test suite with the esbuild that already ships with
 * Vite, then runs it on Node. Keeps `npm test` dependency-free.
 */
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'node_modules', '.cleanshift-tests');
mkdirSync(outDir, { recursive: true });

const outfile = join(outDir, 'mockApi.test.mjs');

await build({
  entryPoints: [join(root, 'tests', 'mockApi.test.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  outfile,
  logLevel: 'warning',
});

const child = spawn(process.execPath, [outfile], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
