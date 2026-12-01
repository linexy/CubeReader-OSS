import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const { IMAGE: image, RELEASE_TAG: tag, BUILD_REVISION: revision } = process.env;
assert(/^ghcr\.io\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(image ?? ''), 'Invalid GHCR image name');
assert(
  /^v\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9][a-zA-Z0-9.-]*)?$/.test(tag ?? '') && tag.length <= 128,
  'Invalid release tag',
);
assert(/^[a-f0-9]{40}$/.test(revision ?? ''), 'Expected a full Git commit SHA');
const docker = async (...args) =>
  (await execute('docker', args, { timeout: 600_000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
const reference = `${image}:${tag}`;
const latestReference = `${image}:latest`;
const [local] = JSON.parse(await docker('image', 'inspect', reference));
assert.equal(local.Os, 'linux');
assert.equal(local.Architecture, 'amd64');
assert.equal(local.Config.Labels['org.opencontainers.image.version'], tag);
assert.equal(local.Config.Labels['org.opencontainers.image.revision'], revision);

console.log(`Publishing ${reference}`);
await docker('push', reference);
await docker('push', latestReference);
const descriptor = JSON.parse(
  await docker('buildx', 'imagetools', 'inspect', reference, '--format', '{{json .Manifest}}'),
);
assert(/^sha256:[a-f0-9]{64}$/.test(descriptor.digest), 'Missing registry digest');
const latestDescriptor = JSON.parse(
  await docker(
    'buildx',
    'imagetools',
    'inspect',
    latestReference,
    '--format',
    '{{json .Manifest}}',
  ),
);
assert.equal(
  latestDescriptor.digest,
  descriptor.digest,
  'latest tag differs from the release image',
);
const manifest = JSON.parse(await docker('buildx', 'imagetools', 'inspect', reference, '--raw'));
assert.equal(
  manifest.config?.digest,
  local.Id,
  'Registry image differs from the smoke-tested image',
);
await docker('pull', `${image}@${descriptor.digest}`);
const [published] = JSON.parse(await docker('image', 'inspect', `${image}@${descriptor.digest}`));
assert.equal(published.Id, local.Id);
assert.equal(published.Architecture, 'amd64');

const result = {
  image,
  tag,
  latestTag: 'latest',
  digest: descriptor.digest,
  platform: 'linux/amd64',
  revision,
  smokeTestedImageId: local.Id,
};
await writeFile('image-release.json', `${JSON.stringify(result, null, 2)}\n`);
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    `Published \`${reference}\` and \`${latestReference}\` (linux/amd64).\n\nDigest: \`${descriptor.digest}\`\n`,
  );
}
console.log(JSON.stringify(result, null, 2));
