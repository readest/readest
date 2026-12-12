import i18n from '@/i18n/i18n';
import { useCallback } from 'react';
import { useTranslation as _useTranslation } from 'react-i18next';

export type TranslationFunc = (key: string, options?: Record<string, number | string>) => string;

// i18next checks the language code with Intl on every call, and one library
// render makes thousands of calls, so each result is kept until the language
// or the loaded translations change.
const translations = new Map<string, string>();
let watched = false;
const forget = () => translations.clear();

export const useTranslation = (namespace: string = 'translation') => {
  const { t } = _useTranslation(namespace);

  return useCallback(
    (key: string, options: Record<string, unknown> = {}) => {
      const store = i18n.store;
      if (!store) return t(key, { defaultValue: key, ...options });
      if (!watched) {
        watched = true;
        i18n.on('languageChanged', forget);
        i18n.on('loaded', forget);
        store.on('added', forget);
        store.on('removed', forget);
      }
      const id = `${namespace}\0${key}\0${JSON.stringify(options)}`;
      let text = translations.get(id);
      if (text === undefined) {
        if (translations.size >= 10000) translations.clear();
        text = t(key, { defaultValue: key, ...options });
        translations.set(id, text);
      }
      return text;
    },
    [t, namespace],
  );
};
