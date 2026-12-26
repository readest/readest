// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import translatedLangs from '../../../i18n-langs.json';

// Options, fields and outcomes a reader has to tell apart.
const CHOICES = [
  ['Ask on conflict', 'Always use latest', 'Send only', 'Receive only'],
  ['Checksum Method', 'File Name', 'Device Name'],
  ['Source and Translated', 'Source Only', 'Translated Only'],
  ['Start Migration', 'Migration failed', 'Migration completed successfully!'],
  ['The book file is corrupted', 'The book file is empty', 'Failed to open the book file'],
  ['Current selection', 'All occurrences in this book', 'All occurrences in your library'],
  ['Failed to connect', 'Disconnected'],
];

describe('translations tell choices apart', () => {
  it.each(translatedLangs)('%s', (lang) => {
    const translations: Record<string, string> = JSON.parse(
      readFileSync(`public/locales/${lang}/translation.json`, 'utf8'),
    );
    const sameText = CHOICES.filter(
      (choices) => new Set(choices.map((key) => translations[key])).size < choices.length,
    );
    expect(sameText).toEqual([]);
  });
});
