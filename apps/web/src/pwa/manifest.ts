export interface OfflineManifestEntry {
  url: string;
  revision?: string | null;
  integrity?: string;
}

/** PWA-generated icons are appended after transforms and can repeat the hashed glob entries. */
export function offlineManifest(
  entries: Array<string | OfflineManifestEntry>,
): OfflineManifestEntry[] {
  const unique = new Map<string, OfflineManifestEntry>();
  for (const input of entries) {
    const entry = typeof input === 'string' ? { url: input } : input;
    const previous = unique.get(entry.url);
    if (
      previous &&
      ((previous.revision ?? null) !== (entry.revision ?? null) ||
        (previous.integrity && entry.integrity && previous.integrity !== entry.integrity))
    )
      throw new Error(`Conflicting offline resource: ${entry.url}`);
    if (!previous?.integrity) unique.set(entry.url, entry);
  }
  return [...unique.values()];
}
