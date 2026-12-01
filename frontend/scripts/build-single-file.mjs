/**
 * Inlines the demo build into one self-contained HTML file.
 *
 * Produces `dist-single/cleanshift-demo.html`: no external requests at all,
 * so it can be opened straight from disk or hosted anywhere static. This is
 * what the published demo link serves.
 *
 * Run after `npm run build:demo`.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const assets = join(dist, 'assets');
const outDir = join(root, 'dist-single');

const files = readdirSync(assets);
const cssFile = files.find((name) => name.endsWith('.css'));
const jsFile = files.find((name) => name.endsWith('.js'));

if (!cssFile || !jsFile) {
  console.error('No built assets found. Run `npm run build:demo` first.');
  process.exit(1);
}

const css = readFileSync(join(assets, cssFile), 'utf8');
const js = readFileSync(join(assets, jsFile), 'utf8');

// `</script>` inside a string literal in the bundle would close the tag early.
const safeJs = js.replaceAll('</script>', '<\\/script>');

/**
 * Body content only - no doctype/html/head/body wrapper. That keeps the file
 * valid both standalone (browsers imply the missing elements) and when a host
 * wraps it in its own skeleton.
 */
const html = `<title>CleanShift Planner</title>
<meta name="description" content="Shift planning and daily work management for a cleaning company. Demo environment with fictitious data." />
<style>
${css}
</style>
<div id="root"></div>
<noscript>
  <div style="max-width:40rem;margin:4rem auto;padding:0 16px;font-family:system-ui,sans-serif">
    <h1>CleanShift Planner</h1>
    <p>This demo is an interactive planning board, so it needs JavaScript enabled.</p>
  </div>
</noscript>
<script type="module">
${safeJs}
</script>
`;

mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'cleanshift-demo.html');
writeFileSync(outFile, html, 'utf8');

const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(0);
console.log(`Wrote ${outFile} (${kb} kB, fully self-contained)`);
