import { expect, it } from 'vitest';
import { isWebKitNavigationCancellation } from '../helpers/browserErrors';

const origin = 'https://localhost:9543';
const message = (url: string) => `Fetch API cannot load ${url} due to access control checks.`;

it.each(['sync', 'reading-time/sync'])(
  'recognizes the exact WebKit navigation cancellation for %s',
  (endpoint) => {
    const error = {
      message: `/localhost:9543/api/v1/${endpoint} due to access control checks.`,
      stack: `${message(`${origin}/api/v1/${endpoint}`)}\n    at sync`,
    };
    expect(isWebKitNavigationCancellation(error, 'webkit-phone', `${origin}/notebook`)).toBe(true);
  },
);

it('recognizes a cancelled same-origin EPUB fetch', () => {
  const bookId = '2bea88c5-62cd-4fe1-badc-59eed50469ff';
  const error = { message: `TypeError: ${message(`${origin}/${bookId}`)}` };
  expect(isWebKitNavigationCancellation(error, 'webkit-phone', `${origin}/downloads`)).toBe(true);
});

it('recognizes a cancelled same-origin cover fetch', () => {
  const bookId = '342b187b-1fab-4a03-b683-8b4644f1e46e';
  const error = { message: message(`${origin}/api/v1/books/${bookId}/cover`) };
  expect(isWebKitNavigationCancellation(error, 'webkit-phone', `${origin}/`)).toBe(true);
});

it('recognizes WebKit errors whose https prefix loses its first character', () => {
  const bookId = '342b187b-1fab-4a03-b683-8b4644f1e46e';
  const error = { message: `ttps://localhost:9543/${bookId} due to access control checks.` };
  expect(isWebKitNavigationCancellation(error, 'webkit-phone', `${origin}/downloads`)).toBe(true);
});

it('keeps other engines, origins, endpoints and genuine runtime errors visible', () => {
  const exact = { message: message(`${origin}/api/v1/sync`) };
  expect(isWebKitNavigationCancellation(exact, 'chromium-desktop', origin)).toBe(false);
  expect(isWebKitNavigationCancellation(exact, 'firefox-desktop', origin)).toBe(false);
  expect(isWebKitNavigationCancellation(exact, 'webkit-phone', 'https://localhost:9999')).toBe(
    false,
  );
  for (const text of [
    message(`${origin}/api/v1/books`),
    message(`${origin}/not-a-book`),
    message('https://other.example/api/v1/sync'),
    message(`${origin}/api/v1/sync?unexpected=true`),
    'TypeError: Cannot read properties of undefined',
    'Failed to fetch',
  ])
    expect(isWebKitNavigationCancellation({ message: text }, 'webkit-phone', origin)).toBe(false);
});
