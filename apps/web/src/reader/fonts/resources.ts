export interface FontAsset {
  url: string;
  sha256: string;
  bytes: number;
  unicodeRange: string;
}

/** Fetch from the host origin so the same versioned URLs work through the application SW offline. */
export async function loadFontResources(
  assets: readonly FontAsset[],
  signal: AbortSignal,
): Promise<Blob[]> {
  signal.throwIfAborted();
  const stop = new AbortController();
  const timeout = setTimeout(() => stop.abort(new Error('字体加载超时')), 12_000);
  const combined = AbortSignal.any([signal, stop.signal]);
  const blobs: Blob[] = new Array(assets.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(8, assets.length) }, async () => {
    while (next < assets.length) {
      combined.throwIfAborted();
      const index = next++,
        asset = assets[index]!;
      const url = new URL(asset.url, location.origin);
      if (
        url.origin !== location.origin ||
        !/^\/assets\/fonts\/[a-f0-9]{64}\.woff2$/.test(url.pathname)
      )
        throw new Error('字体资源地址无效');
      const response = await fetch(url, { credentials: 'same-origin', signal: combined });
      if (response.status !== 200) throw new Error('字体资源不可用');
      const bytes = await response.arrayBuffer();
      combined.throwIfAborted();
      if (
        bytes.byteLength !== asset.bytes ||
        new TextDecoder().decode(bytes.slice(0, 4)) !== 'wOF2'
      )
        throw new Error('字体文件不完整');
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        (byte) => byte.toString(16).padStart(2, '0'),
      ).join('');
      combined.throwIfAborted();
      if (digest !== asset.sha256) throw new Error('字体校验失败');
      blobs[index] = new Blob([bytes], { type: 'font/woff2' });
    }
  });
  try {
    await Promise.all(workers);
    combined.throwIfAborted();
    return blobs;
  } catch (error) {
    stop.abort();
    await Promise.allSettled(workers);
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
