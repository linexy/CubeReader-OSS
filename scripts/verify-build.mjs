import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const root = JSON.parse(await readFile('package.json', 'utf8'));
for (const file of [
  'apps/server/package.json',
  'apps/web/package.json',
  'packages/shared/package.json',
]) {
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, root.version, file);
}
for (const file of [
  'apps/server/dist/main.js',
  'apps/server/dist/maintenance.js',
  'apps/server/dist/epub/worker.js',
  'apps/server/dist/migrations/meta/_journal.json',
  'apps/web/dist/index.html',
  'apps/web/dist/sw.js',
  'apps/web/dist/manifest.webmanifest',
  'apps/web/dist/assets/fonts/OFL.txt',
  'apps/web/dist/assets/fonts/LXGW-OFL.txt',
]) {
  await access(file);
}
const files = await readdir('apps/web/dist', { recursive: true });
const html = await readFile('apps/web/dist/index.html', 'utf8');
const initialScripts = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map((match) =>
  match[1].slice(1),
);
assert(initialScripts.length > 0, 'The app needs a production entrypoint');
const initialSources = new Set();
let initialBytes = 0;
let initialGzipBytes = 0;
for (const script of initialScripts) {
  const content = await readFile('apps/web/dist/' + script);
  initialBytes += content.byteLength;
  initialGzipBytes += gzipSync(content).byteLength;
  const map = JSON.parse(await readFile('apps/web/dist/' + script + '.map', 'utf8'));
  for (const source of map.sources) initialSources.add(source);
}
for (const module of [
  'features/reader/ReaderPage.tsx',
  'reader/engine/FoliateReaderEngine.ts',
  'features/notebook/NotebookPage.tsx',
  'features/settings/SettingsPage.tsx',
]) {
  assert(
    ![...initialSources].some((source) => source.endsWith('/' + module)),
    module + ' must load outside the shelf entrypoint',
  );
}
const worker = await readFile('apps/web/dist/sw.js', 'utf8');
for (const file of files.filter((file) => /\.(js|css)$/.test(file) && file !== 'sw.js'))
  assert(worker.includes(file), file + ' must be precached for offline route navigation');
console.log(
  'Shelf initial JavaScript: ' + initialBytes + ' bytes; gzip: ' + initialGzipBytes + ' bytes.',
);
const catalogs = await Promise.all(
  ['noto-serif-sc', 'lxgw-wenkai'].map(async (name) =>
    JSON.parse(await readFile(`apps/web/src/reader/fonts/${name}.json`, 'utf8')),
  ),
);
const fontUrls = new Set(catalogs.flatMap((font) => font.files.map((file) => file.url)));
assert.equal(files.filter((file) => file.endsWith('.woff2')).length, fontUrls.size);
for (const url of fontUrls) await access(`apps/web/dist${url}`);
assert(!files.some((file) => /(?:reader|sync)-harness|\.vite[\\/]manifest\.json/.test(file)));
console.log(
  `Production build verified: ${root.releaseTag ?? root.version}, ${fontUrls.size} font subsets, no test entrypoints.`,
);
