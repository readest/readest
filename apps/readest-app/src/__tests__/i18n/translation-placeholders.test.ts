import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const placeholders = (text: string) => new Set(text.match(/\{\{\w+\}\}/g));

// "One book" may leave the number out, but only in a plural form that is used
// for a single number: in Russian, `_one` is also 21 and 31.
const standsForOneNumber = (lang: string, form: string) => {
  const rules = new Intl.PluralRules(lang);
  const numbers = Array.from({ length: 200 }, (_, i) => i + 1);
  return numbers.filter((n) => rules.select(n) === form).length <= 1;
};

describe('translations keep the placeholders of their key', () => {
  it.each(readdirSync('public/locales'))('%s', (lang) => {
    const translations: Record<string, string> = JSON.parse(
      readFileSync(`public/locales/${lang}/translation.json`, 'utf8'),
    );
    const lost = Object.entries(translations).filter(([key, text]) => {
      const form = key.match(/_(zero|one|two|few|many|other)$/)?.[1];
      const missing = placeholders(key).difference(placeholders(text));
      if (form && standsForOneNumber(lang, form)) missing.delete('{{count}}');
      return missing.size > 0;
    });
    expect(lost).toEqual([]);
  });
});
