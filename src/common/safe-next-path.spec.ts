import { DEFAULT_AFTER_LOGIN, safeNextPath } from './safe-next-path.js';

describe('safeNextPath', () => {
  it.each([
    '/dashboard',
    '/dashboard/checkout/royal-floral',
    '/templates?category=hindu#top',
  ])('keeps the relative path %s', (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  it.each([
    undefined,
    null,
    42,
    '',
    'dashboard',
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    '/\tevil',
    'javascript:alert(1)',
    '/' + 'a'.repeat(600),
  ])('falls back to the dashboard for %j', (input) => {
    expect(safeNextPath(input)).toBe(DEFAULT_AFTER_LOGIN);
  });
});
