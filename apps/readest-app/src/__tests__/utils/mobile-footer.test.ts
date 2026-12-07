import { expect, test } from 'vitest';
import { DEFAULT_MOBILE_FOOTER, resolveMobileFooter } from '@/utils/mobileFooter';

test('preserves existing defaults while honoring a custom order and deduplicating saved actions', () => {
  expect(resolveMobileFooter(undefined)).toEqual(DEFAULT_MOBILE_FOOTER);
  expect(resolveMobileFooter(['settings', 'bogus', 'search', 'settings', 'tts'])).toEqual([
    'settings',
    'search',
    'tts',
  ]);
  expect(resolveMobileFooter([])).toEqual([]);
});
