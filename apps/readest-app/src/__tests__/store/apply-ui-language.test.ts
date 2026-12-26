// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';

const requested = vi.hoisted(() => new Set<string>());

// Each bundle answers with its own language code, so `t` names the one in use.
vi.mock('i18next-http-backend', () => ({
  default: {
    type: 'backend',
    init() {},
    read(lng: string, ns: string, callback: (err: null, data: object) => void) {
      requested.add(`${lng}/${ns}`);
      callback(null, { 'Loaded Language': lng });
    },
  },
}));

import i18n from '@/i18n/i18n';
import { useSettingsStore } from '@/store/settingsStore';
import { getLocale } from '@/utils/misc';

describe('applyUILanguage on the real i18next', () => {
  beforeAll(async () => {
    await vi.waitFor(() => expect(i18n.isInitialized).toBe(true));
  });

  it.each([
    ['en-GB', 'en'],
    ['fr-CA', 'fr'],
    ['pt-BR', 'pt-BR'],
    ['zh-CN', 'zh-CN'],
    ['zh-HK', 'zh-TW'],
    ['kk-KZ', 'ru'],
    ['ky', 'ru'],
    ['tk', 'ru'],
    ['tt-RU', 'ru'],
    ['ug-CN', 'ru'],
    ['fi-FI', 'en'],
  ])('%s shows %s and keeps its region for dates and numbers', async (locale, shown) => {
    useSettingsStore.getState().applyUILanguage(locale);
    await vi.waitFor(() => expect(i18n.t('Loaded Language')).toBe(shown));
    expect(getLocale()).toBe(locale);
    expect(i18n.language).toBe(locale);
  });

  // i18next reads a dot in a language code as "language.namespace".
  it('requests no file named after the encoding of a POSIX locale', async () => {
    useSettingsStore.getState().applyUILanguage('C.UTF-8');
    await vi.waitFor(() => expect(i18n.t('Loaded Language')).toBe('en'));
    useSettingsStore.getState().applyUILanguage('de');
    await vi.waitFor(() => expect(i18n.t('Loaded Language')).toBe('de'));
    expect([...requested].filter((file) => !file.endsWith('/translation'))).toEqual([]);
  });
});
