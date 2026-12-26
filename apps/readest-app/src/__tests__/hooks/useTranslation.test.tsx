// @vitest-environment happy-dom
import { test, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import i18n from 'i18next';
import { useTranslation } from '@/hooks/useTranslation';

vi.mock('@/i18n/i18n', async () => {
  const { initReactI18next } = await import('react-i18next');
  await i18n.use(initReactI18next).init({
    lng: 'zh-HK',
    fallbackLng: { 'zh-HK': ['zh-TW', 'en'], default: ['en'] },
    resources: {
      'zh-TW': { translation: { Library: '書庫' } },
      de: { translation: { Library: 'Bibliothek' } },
    },
    keySeparator: false,
    nsSeparator: false,
  });
  return {};
});

// i18next works the fallback languages out again on each call unless it is
// given them, and the library renders thousands of strings as it opens.
test('translates without resolving the fallback languages again', () => {
  const { result } = renderHook(() => useTranslation());
  const resolve = vi.spyOn(i18n.services.languageUtils, 'toResolveHierarchy');

  expect(result.current('Library')).toBe('書庫');
  expect(result.current('{{n}} books', { n: 2 })).toBe('2 books');
  expect(resolve).not.toHaveBeenCalled();
});

test('follows a language chosen for one label and a language change', async () => {
  const { result } = renderHook(() => useTranslation());

  expect(result.current('Library', { lng: 'de' })).toBe('Bibliothek');
  expect(result.current('Library', { fallbackLng: 'de' })).toBe('Bibliothek');
  expect(result.current('Library')).toBe('書庫');

  await act(() => i18n.changeLanguage('de'));
  expect(result.current('Library')).toBe('Bibliothek');
});
