import { iso6392, iso6392BTo2T } from 'iso-639-2';

import { hasTesseractLanguage } from './tesseractLanguageAssets';

interface TesseractLanguageOptions {
  mangaFallback?: boolean;
}

const JAPANESE_LANGUAGES = ['jpn', 'jpn_vert'] as const;
const KOREAN_LANGUAGES = ['kor', 'kor_vert', 'eng'] as const;
const SIMPLIFIED_CHINESE_LANGUAGES = ['chi_sim', 'chi_sim_vert', 'eng'] as const;
const TRADITIONAL_CHINESE_LANGUAGES = ['chi_tra', 'chi_tra_vert', 'eng'] as const;
const UNDEFINED_LANGUAGES = new Set(['', 'mis', 'mul', 'und', 'zxx']);

export const OCR_LANGUAGE_CODES = [
  'en',
  'fr',
  'de',
  'nl',
  'it',
  'ja',
  'ko',
  'es',
  'pt',
  'ru',
  'he',
  'ar',
  'fa',
  'el',
  'uk',
  'pl',
  'sl',
  'tr',
  'hi',
  'id',
  'vi',
  'th',
  'ms',
  'bo',
  'bn',
  'ta',
  'si',
  'zh-CN',
  'zh-TW',
  'ro',
  'hu',
  'uz',
  'ka',
] as const;

// The ISO 639-2 code Tesseract names its data by, for each ISO 639-1 code.
const ISO_639_2_BY_1: Readonly<Record<string, string>> = Object.fromEntries(
  iso6392.flatMap(({ iso6391, iso6392B, iso6392T }) =>
    iso6391 ? [[iso6391, iso6392T ?? iso6392B]] : [],
  ),
);
// Traditional Chinese, by its script, region or Tesseract name.
const TRADITIONAL_CHINESE = /(?:hant|hk|mo|tra|tw)/iu;

export const getTesseractLanguages = (
  language: string | readonly string[] | undefined,
  { mangaFallback = false }: TesseractLanguageOptions = {},
): readonly string[] => {
  const firstLanguage = (Array.isArray(language) ? language[0] : language) ?? '';
  const normalized = firstLanguage.trim().replaceAll('_', '-').toLowerCase();
  const base = normalized.split('-')[0]!;

  if (UNDEFINED_LANGUAGES.has(base)) return mangaFallback ? JAPANESE_LANGUAGES : ['eng'];
  if (base === 'ja' || base === 'jpn') return JAPANESE_LANGUAGES;
  if (base === 'ko' || base === 'kor') return KOREAN_LANGUAGES;
  if (['zh', 'zho', 'chi'].includes(base)) {
    return TRADITIONAL_CHINESE.test(normalized)
      ? TRADITIONAL_CHINESE_LANGUAGES
      : SIMPLIFIED_CHINESE_LANGUAGES;
  }
  const model = ISO_639_2_BY_1[base] ?? iso6392BTo2T[base] ?? base;
  return hasTesseractLanguage(model) ? [model] : ['eng'];
};

export const getOcrTextLanguage = (
  language: string | readonly string[] | undefined,
  { mangaFallback = false }: TesseractLanguageOptions = {},
): string | undefined => {
  const firstLanguage = (Array.isArray(language) ? language[0] : language) ?? '';
  const normalized = firstLanguage.trim().replaceAll('_', '-');
  const base = normalized.toLowerCase().split('-')[0]!;
  if (UNDEFINED_LANGUAGES.has(base)) return mangaFallback ? 'ja' : undefined;
  if (base === 'jpn') return 'ja';
  if (base === 'kor') return 'ko';
  if (['chi', 'zho'].includes(base))
    return TRADITIONAL_CHINESE.test(normalized) ? 'zh-TW' : 'zh-CN';
  return normalized;
};
