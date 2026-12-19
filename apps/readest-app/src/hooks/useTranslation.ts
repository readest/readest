import '@/i18n/i18n';
import { useCallback } from 'react';
import { useTranslation as _useTranslation } from 'react-i18next';

export type TranslationFunc = (key: string, options?: Record<string, number | string>) => string;

export const useTranslation = (namespace: string = 'translation') => {
  const { t, i18n } = _useTranslation(namespace);

  // Reuse the fallback languages unless the caller overrides them.
  return useCallback(
    (key: string, options = {}) =>
      t(key, {
        defaultValue: key,
        lngs: 'lng' in options || 'fallbackLng' in options ? undefined : i18n.languages,
        ...options,
      }),
    [t, i18n],
  );
};
