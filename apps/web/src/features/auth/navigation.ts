export function loginHref(returnTo: string) {
  return `/login?returnTo=${encodeURIComponent(returnTo)}`;
}

/** Login redirects stay within this app, including when the URL was edited by hand. */
export function loginReturnPath(value: string | null, origin: string): string {
  try {
    const url = new URL(value ?? '/', origin);
    if (url.origin === origin && url.pathname !== '/login')
      return url.pathname + url.search + url.hash;
  } catch {
    // A malformed return path falls back to the shelf.
  }
  return '/';
}
