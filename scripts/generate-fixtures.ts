import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { makeEpub } from '../tests/helpers/epub';
import { makeTypographyEpub } from '../tests/helpers/typographyEpub';
import fontManifest from '../apps/web/src/reader/fonts/noto-serif-sc.json' with { type: 'json' };

const folder = new URL('../tests/fixtures/epub/', import.meta.url);
await mkdir(folder, { recursive: true });
const fixtures = [
  { name: 'chinese.epub', bytes: makeEpub() },
  {
    name: 'english-epub2.epub',
    bytes: makeEpub({
      title: 'Letters from the hills · Test fixture',
      author: 'CubeReader fixtures',
      language: 'en',
      epub2: true,
      cover: 'none',
      body: '<p>This is original fixture text. A quiet room, a window, and a book are enough for an afternoon of reading.</p>',
    }),
  },
  {
    name: 'typography-overlay.epub',
    bytes: makeTypographyEpub(
      await readFile(
        new URL(
          `../apps/web/public${fontManifest.files.find((file) => file.sourceFile === 'files/noto-serif-sc-latin-400-normal.woff2')!.url}`,
          import.meta.url,
        ),
      ),
      await readFile(new URL('../apps/web/public/assets/fonts/OFL.txt', import.meta.url), 'utf8'),
    ),
    license: 'CC0-1.0 generated content; Noto Serif SC font under OFL-1.1 (license embedded)',
  },
];
const manifest = [];
for (const fixture of fixtures) {
  await writeFile(new URL(fixture.name, folder), fixture.bytes);
  manifest.push({
    name: fixture.name,
    sha256: createHash('sha256').update(fixture.bytes).digest('hex'),
    bytes: fixture.bytes.length,
    source: 'scripts/generate-fixtures.ts',
    license: fixture.license ?? 'CC0-1.0, generated test content',
  });
}
await writeFile(new URL('manifest.json', folder), `${JSON.stringify(manifest, null, 2)}\n`);
process.stdout.write(`Generated ${manifest.length} reproducible EPUB fixtures.\n`);
