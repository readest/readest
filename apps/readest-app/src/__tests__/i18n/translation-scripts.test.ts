// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import translatedLangs from '../../../i18n-langs.json';

// Languages written in more than one Unicode script, by their CLDR script code.
const COMBINED_SCRIPTS: Record<string, string[]> = {
  Jpan: ['Hira', 'Kana', 'Hani'],
  Kore: ['Hang', 'Hani'],
  Hans: ['Hani'],
  Hant: ['Hani'],
};

const wrongScript = (lang: string) => {
  const script = new Intl.Locale(lang).maximize().script!;
  // Every language keeps names such as "Readest" in Latin letters.
  const allowed = ['Common', 'Inherited', 'Latn', ...(COMBINED_SCRIPTS[script] ?? [script])];
  return new RegExp(`[^${allowed.map((name) => `\\p{Script=${name}}`).join('')}]`, 'u');
};

describe('translations use the script of their language', () => {
  it.each(translatedLangs)('%s', (lang) => {
    const translations: Record<string, string> = JSON.parse(
      readFileSync(`public/locales/${lang}/translation.json`, 'utf8'),
    );
    const wrong = wrongScript(lang);
    expect(Object.entries(translations).filter(([, text]) => wrong.test(text))).toEqual([]);
  });
});
