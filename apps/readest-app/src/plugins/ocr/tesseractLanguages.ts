import { iso6392, iso6392BTo2T } from 'iso-639-2';

import { hasTesseractLanguage } from './tesseractLanguageAssets';

const JAPANESE_LANGUAGES = ['jpn', 'jpn_vert'] as const;
const KOREAN_LANGUAGES = ['kor', 'kor_vert', 'eng'] as const;
const SIMPLIFIED_CHINESE_LANGUAGES = ['chi_sim', 'chi_sim_vert', 'eng'] as const;
const TRADITIONAL_CHINESE_LANGUAGES = ['chi_tra', 'chi_tra_vert', 'eng'] as const;
const UNDEFINED_LANGUAGES = new Set(['', 'mis', 'mul', 'und', 'zxx']);

// The ISO 639-2 code Tesseract names its data by, for each ISO 639-1 code.
const ISO_639_2_BY_1: Readonly<Record<string, string>> = Object.fromEntries(
  iso6392.flatMap(({ iso6391, iso6392B, iso6392T }) =>
    iso6391 ? [[iso6391, iso6392T ?? iso6392B]] : [],
  ),
);

export const hasOcrLanguage = (code: string): boolean =>
  code === 'zh-CN' || code === 'zh-TW' || hasTesseractLanguage(ISO_639_2_BY_1[code] ?? code);

export const getOcrLanguages = (
  language: string | readonly string[] | undefined,
  mangaFallback = false,
): { languages: readonly string[]; textLanguage?: string } => {
  const first = typeof language === 'string' ? language : language?.[0];
  const textLanguage = (first ?? '').trim().replaceAll('_', '-');
  const base = textLanguage.toLowerCase().split('-')[0]!;
  if (UNDEFINED_LANGUAGES.has(base))
    return mangaFallback
      ? { languages: JAPANESE_LANGUAGES, textLanguage: 'ja' }
      : { languages: ['eng'] };
  if (base === 'ja' || base === 'jpn')
    return { languages: JAPANESE_LANGUAGES, textLanguage: base === 'jpn' ? 'ja' : textLanguage };
  if (base === 'ko' || base === 'kor')
    return { languages: KOREAN_LANGUAGES, textLanguage: base === 'kor' ? 'ko' : textLanguage };
  if (['zh', 'zho', 'chi'].includes(base)) {
    const traditional = /(?:hant|hk|mo|tra|tw)/iu.test(textLanguage);
    return {
      languages: traditional ? TRADITIONAL_CHINESE_LANGUAGES : SIMPLIFIED_CHINESE_LANGUAGES,
      textLanguage: base === 'zh' ? textLanguage : traditional ? 'zh-TW' : 'zh-CN',
    };
  }
  const model = ISO_639_2_BY_1[base] ?? iso6392BTo2T[base] ?? base;
  return { languages: [hasTesseractLanguage(model) ? model : 'eng'], textLanguage };
};
