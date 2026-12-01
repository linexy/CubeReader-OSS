/** WebKit emits this pageerror while document navigation cancels same-origin fetches. */
export function isWebKitNavigationCancellation(
  error: Pick<Error, 'message' | 'stack'>,
  project: string,
  pageUrl: string,
): boolean {
  if (project !== 'webkit-phone') return false;
  const text = `${error.message}\n${error.stack ?? ''}`;
  const match =
    /(?:Fetch API cannot load )?((?:h)?ttps:\/\/localhost:\d+\/(?:api\/v1\/(?:sync|reading-time\/sync)|api\/v1\/books\/[0-9a-f-]{36}\/(?:cover|file)|[0-9a-f-]{36})) due to access control checks\./.exec(
      text,
    );
  if (!match) return false;
  const url = match[1]!.startsWith('ttps://') ? `h${match[1]}` : match[1]!;
  return new URL(url).origin === new URL(pageUrl).origin;
}
