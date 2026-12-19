import i18n from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import translatableLngs from '../../i18n-langs.json';
import { initReactI18next } from 'react-i18next';

// 'en' is the source language and not listed in the translatable set.
const SUPPORTED_LNGS = ['en', ...translatableLngs];

const isBrowser = typeof window !== 'undefined';

const initI18n = async () => {
  if (isBrowser) {
    const HttpApi = (await import('i18next-http-backend')).default;
    i18n.use(HttpApi);
  }

  i18n
    .use(LanguageDetector)
    .use(initReactI18next)
    .init({
      supportedLngs: SUPPORTED_LNGS,
      fallbackLng: {
        'zh-HK': ['zh-TW', 'en'],
        'pt-BR': ['pt', 'en'],
        kk: ['ru', 'en'],
        ky: ['ru', 'en'],
        tk: ['ru', 'en'],
        ug: ['ru', 'en'],
        tt: ['ru', 'en'],
        default: ['en'],
      },
      ns: ['translation'],
      defaultNS: 'translation',
      ...(isBrowser && {
        backend: {
          loadPath: '/locales/{{lng}}/{{ns}}.json',
        },
      }),
      detection: {
        order: ['querystring', 'localStorage', 'navigator'],
        caches: ['localStorage'],
      },
      keySeparator: false,
      nsSeparator: false,
      interpolation: {
        escapeValue: false,
      },
      react: {
        useSuspense: false,
      },
    });

  // i18next >= 25 swaps a code it holds no strings for with the nearest
  // supported language before it reads fallbackLng: zh-HK would show Simplified
  // Chinese, kk English, and en-GB would be cached as 'en' and lose its date
  // format. A bundle of its own keeps the code as passed; strings still come
  // from its fallbacks, as it isn't in supportedLngs.
  i18n.on('languageChanging', (lng) => {
    if (lng && !SUPPORTED_LNGS.includes(lng)) {
      i18n.addResourceBundle(lng, 'translation', { [lng]: lng });
    }
  });

  i18n.on('languageChanged', (lng) => {
    if (typeof window !== 'undefined') {
      console.log('Language changed to', lng);
    }
  });
};

initI18n();

export default i18n;
