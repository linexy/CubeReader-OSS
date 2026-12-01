import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const execute = promisify(execFile);
const [reference, releaseTag, revision] = process.argv.slice(2);
assert(
  reference && releaseTag && revision,
  'Usage: node scripts/smoke-image.mjs <image> <tag> <sha>',
);
const docker = async (...args) =>
  (await execute('docker', args, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 })).stdout.trim();
const [metadata] = JSON.parse(await docker('image', 'inspect', reference));
assert.equal(metadata.Os, 'linux');
assert.equal(metadata.Architecture, 'amd64');
assert.equal(metadata.Config.User, '1000:1000');
assert.equal(metadata.Config.Labels['org.opencontainers.image.version'], releaseTag);
assert.equal(metadata.Config.Labels['org.opencontainers.image.revision'], revision);
const name = `cubereader-release-test-${randomUUID()}`;
const volume = `${name}-data`;
await docker('volume', 'create', volume);
try {
  await docker(
    'run',
    '--detach',
    '--name',
    name,
    '--init',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--tmpfs=/tmp:size=64m,mode=1777',
    '--mount',
    `type=volume,source=${volume},target=/data`,
    '--env',
    'APP_ORIGIN=https://reader.example.test',
    reference,
  );
  const deadline = Date.now() + 90_000;
  while (true) {
    const state = JSON.parse(await docker('inspect', '--format', '{{json .State}}', name));
    assert(state.Running, 'Release container exited before becoming healthy');
    if (state.Health?.Status === 'healthy') break;
    assert(Date.now() < deadline, 'Release container did not become healthy');
    await delay(2000);
  }
  const runtimeCheck = `
    import assert from 'node:assert/strict';
    import { access, readFile, readdir } from 'node:fs/promises';
    import Database from 'better-sqlite3';
    import sharp from 'sharp';
    const [expectedTag] = process.argv.slice(1);
    const pkg = JSON.parse(await readFile('/app/package.json', 'utf8'));
    assert.equal(pkg.releaseTag, expectedTag);
    const db = new Database(':memory:');
    assert.equal(db.prepare('SELECT 42 AS value').get().value, 42);
    db.close();
    const webp = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#ffffff' } }).webp().toBuffer();
    assert(webp.length > 0);
    for (const file of [
      '/app/apps/server/dist/maintenance.js', '/app/apps/server/dist/epub/worker.js',
      '/app/apps/server/dist/migrations/meta/_journal.json',
      '/app/apps/web/dist/sw.js', '/app/apps/web/dist/assets/fonts/OFL.txt',
      '/app/licenses/foliate-js-LICENSE', '/app/licenses/noto-serif-sc-OFL.txt',
    ]) await access(file);
    const files = await readdir('/app/apps/web/dist', { recursive: true });
    assert.equal(files.filter(file => file.endsWith('.woff2')).length, 124);
    await access('/app/apps/web/dist/assets/fonts/LXGW-OFL.txt');
    assert(!files.some(file => /(?:reader|sync)-harness|[.]vite[/]manifest[.]json/.test(file)));
    const response = await fetch('http://127.0.0.1:8787/api/v1/bootstrap');
    assert(response.ok);
    const { data } = await response.json();
    assert.equal(data.protocolVersion, 1);
    assert(data.syncEpoch && Array.isArray(data.books) && data.books.length === 0);
    const page = await fetch('http://127.0.0.1:8787/');
    assert(page.ok && (await page.text()).includes('CubeReader'));
    console.log(JSON.stringify({ version: pkg.releaseTag, architecture: process.arch, bootstrap: 'ok', nativeModules: 'ok', productionAssets: 'ok' }));
  `;
  console.log(
    await docker('exec', name, 'node', '--input-type=module', '-e', runtimeCheck, releaseTag),
  );
} catch (error) {
  console.error(
    await docker('logs', '--tail', '80', name).catch(() => 'Container logs unavailable'),
  );
  throw error;
} finally {
  await docker('rm', '--force', name).catch(() => {});
  await docker('volume', 'rm', volume);
}
