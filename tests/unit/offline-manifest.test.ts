import { expect, it } from 'vitest';
import { offlineManifest } from '../../apps/web/src/pwa/manifest';

it('retains integrity when the PWA plugin appends unhashed duplicates after the build transform', () => {
  const resource = { url: 'icon.svg', revision: 'same-build', integrity: 'sha256-verified' };
  const duplicate = { url: 'icon.svg', revision: 'same-build' };
  expect(offlineManifest([resource, duplicate])).toEqual([resource]);
  expect(offlineManifest([duplicate, resource])).toEqual([resource]);
});

it('refuses conflicting versions or checksums of the same offline resource', () => {
  expect(() =>
    offlineManifest([
      { url: 'index.html', revision: 'older' },
      { url: 'index.html', revision: 'newer' },
    ]),
  ).toThrow('Conflicting offline resource');
  expect(() =>
    offlineManifest([
      { url: 'icon.svg', integrity: 'sha256-one' },
      { url: 'icon.svg', integrity: 'sha256-other' },
    ]),
  ).toThrow('Conflicting offline resource');
});
