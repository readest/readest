// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

vi.mock('i18next-http-backend', () => ({
  default: {
    type: 'backend',
    init() {},
    read: (_l: string, _n: string, done: (error: null, data: object) => void) => done(null, {}),
  },
}));

import i18n from '@/i18n/i18n';
import { useTranslation } from '@/hooks/useTranslation';

describe('useTranslation', () => {
  it('shows new translations after they load and after a language change', async () => {
    await waitFor(() => expect(i18n.isInitialized).toBe(true));
    await act(() => i18n.changeLanguage('en'));
    const { result } = renderHook(() => useTranslation());

    expect(result.current('Sample text')).toBe('Sample text');
    expect(result.current('{{count}} pages', { count: 3 })).toBe('3 pages');

    act(() => {
      i18n.addResourceBundle('en', 'translation', { 'Sample text': 'Loaded text' }, true, true);
    });
    expect(result.current('Sample text')).toBe('Loaded text');

    i18n.addResourceBundle('fr', 'translation', { 'Sample text': 'Texte' }, true, true);
    await act(() => i18n.changeLanguage('fr'));
    expect(result.current('Sample text')).toBe('Texte');
  });
});
