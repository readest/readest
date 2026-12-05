import type { TranslationFunc } from '@/hooks/useTranslation';
import type { ReadingSpeed, ReadingSpeedUnit } from '@/types/statistics';
import { getLocale } from '@/utils/misc';

export const getLanguageName = (lang: string, _: TranslationFunc) => {
  if (!lang) return _('Unknown');
  try {
    return new Intl.DisplayNames([getLocale()], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
};

/** The unit alone, for a speed set apart from it. */
export const formatUnit = (unit: ReadingSpeedUnit, _: TranslationFunc) =>
  unit === 'characters' ? _('characters/min') : _('words/min');

/** One speed with its unit, e.g. "250 words/min". */
export const formatPace = (
  pace: number,
  unit: ReadingSpeedUnit,
  locale: string,
  _: TranslationFunc,
) => {
  const speed = Math.round(pace).toLocaleString(locale);
  return unit === 'characters'
    ? _('{{speed}} characters/min', { speed })
    : _('{{speed}} words/min', { speed });
};

/**
 * Each language's speed on a line of its own, each named once any language is
 * known (speed saved before languages were has none).
 */
export const formatReadingSpeed = (speeds: ReadingSpeed[], locale: string, _: TranslationFunc) => {
  const measured = speeds.filter(({ count, durationMs }) => count > 0 && durationMs > 0);
  if (!measured.length) return null;
  const named = measured.some(({ lang }) => lang);
  return measured.map(({ lang = '', unit, count, durationMs }) => (
    <span key={`${lang}:${unit}`} className='flex flex-wrap justify-end gap-x-2'>
      {named && <span className='text-base-content/70'>{getLanguageName(lang, _)}</span>}
      <span dir='auto' className='whitespace-nowrap'>
        {formatPace((count * 60_000) / durationMs, unit, locale, _)}
      </span>
    </span>
  ));
};
