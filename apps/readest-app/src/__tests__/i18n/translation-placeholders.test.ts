// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const placeholders = (text: string) => new Set(text.match(/\{\{\w+\}\}/g));

// Counters that are shown at 0 too. French and Hindi use `_one` for it.
const SHOWN_AT_ZERO = ['{{count}} selected', '{{count}} days', 'Cleanup · {{count}} book(s)'];

// "One book" may leave the number out, but only in a plural form that is used
// for a single number: in Russian, `_one` is also 21 and 31.
const standsForOneNumber = (lang: string, key: string, form: string) => {
  const rules = new Intl.PluralRules(lang);
  const from = form === 'zero' || SHOWN_AT_ZERO.includes(key) ? 0 : 1;
  const numbers = Array.from({ length: 200 }, (_, i) => i + from);
  return numbers.filter((n) => rules.select(n) === form).length === 1;
};

describe('translations keep the placeholders of their key', () => {
  it.each(readdirSync('public/locales'))('%s', (lang) => {
    const translations: Record<string, string> = JSON.parse(
      readFileSync(`public/locales/${lang}/translation.json`, 'utf8'),
    );
    const lost = Object.entries(translations).filter(([key, text]) => {
      const [, base, form] = key.match(/^(.*)_(zero|one|two|few|many|other)$/s) ?? [];
      const missing = placeholders(key).difference(placeholders(text));
      if (base && form && standsForOneNumber(lang, base, form)) missing.delete('{{count}}');
      return missing.size > 0;
    });
    expect(lost).toEqual([]);
  });
});
