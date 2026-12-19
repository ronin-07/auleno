import { spawnSync } from 'node:child_process';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { version } = require('../src-tauri/tauri.conf.json');
const revision = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], {encoding: 'utf8'}).stdout?.trim();
const result = spawnSync(process.execPath, [require.resolve('next/dist/bin/next'), 'build'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NEXT_PUBLIC_DESKTOP_VERSION: version,
    NEXT_PUBLIC_DESKTOP_REVISION: revision || 'local',
    STUDY_HUB_DESKTOP_BUILD: '1',
    NEXT_PUBLIC_STUDY_HUB_DESKTOP_BUILD: '1',
    NEXT_PUBLIC_STUDY_HUB_AUTH_MODE: 'local',
  },
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const exportDir = new URL('../desktop-out/', import.meta.url);
await Promise.all([
  'index.html', 'pdfjs/pdf.worker.min.mjs', 'pdfjs/cmaps', 'pdfjs/iccs',
  'pdfjs/standard_fonts', 'pdfjs/wasm', 'font-licenses/inter.txt',
  'font-licenses/manrope.txt', 'brand/auleno-mark.svg', 'brand/auleno-mark-reversed.svg',
  'brand/auleno-icon.svg', 'brand/apple-touch-icon.png',
].map(asset => access(new URL(asset, exportDir))));
