import { LocaleWithTextInfo } from '@/types/misc';
import { franc } from 'franc-min';
import { iso6392 } from 'iso-639-2';
import { iso6393To1 } from 'iso-639-3';

export const isCJKStr = (str: string) => {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(str ?? '');
};

export const isCJKLang = (lang: string | null | undefined): boolean => {
  if (!lang) return false;
  const normalizedLang = normalizedLangCode(lang);
  return ['zh', 'ja', 'ko', 'zho', 'jpn', 'kor'].includes(normalizedLang);
};

/**
 * Languages whose primary script has no uppercase/lowercase distinction.
 * Matters for UI rules that lean on the `uppercase` CSS property for visual
 * emphasis — those rules are no-ops here, so callers usually pair this with
 * an alternate weight/size treatment (e.g. bigger font-size in section
 * headers). Covers CJK, Arabic-script (Arabic, Persian), Hebrew, the major
 * Indic scripts (Devanagari, Bengali, Tamil, Sinhala), Thai, and Tibetan.
 */
export const isCaselessLang = (lang: string | null | undefined): boolean => {
  if (!lang) return false;
  const normalizedLang = normalizedLangCode(lang);
  return [
    'zh',
    'ja',
    'ko', // CJK
    'ar',
    'fa', // Arabic script
    'he', // Hebrew
    'hi',
    'bn',
    'ta',
    'si', // Indic scripts
    'th', // Thai
    'bo', // Tibetan
    'zho',
    'jpn',
    'kor',
    'ara',
    'fas', // ISO-639-3 aliases
    'heb',
    'hin',
    'ben',
    'tam',
    'sin',
    'tha',
    'bod',
  ].includes(normalizedLang);
};

/**
 * True when the active UI language uses a script with no upper/lower case
 * distinction (CJK, Arabic-script, Hebrew, major Indic scripts, Thai,
 * Tibetan). Use this to opt out of UI rules that depend on the `uppercase`
 * CSS property for emphasis — those rules render as no-ops in caseless
 * scripts and the affected text needs alternate visual weight (typically a
 * larger font-size). Reads the active i18next locale from localStorage and
 * falls back to navigator.language.
 */
export const isCaselessUILang = () => {
  const uiLanguage = localStorage?.getItem('i18nextLng') || navigator.language || '';
  return isCaselessLang(uiLanguage);
};

const ZH_SCRIPTS_MAPPING: Record<string, string> = {
  zh: 'zh-Hans',
  'zh-cn': 'zh-Hans',
  'zh-hk': 'zh-Hant',
  'zh-tw': 'zh-Hant',
  'zh-mo': 'zh-Hant',
  'zh-hans': 'zh-Hans',
  'zh-hant': 'zh-Hant',
};

export const normalizeToFullLang = (langCode: string): string => {
  try {
    const locale = new Intl.Locale(langCode.toLowerCase());
    const maximized = locale.maximize();

    if (maximized.language === 'zh') {
      return maximized.script === 'Hant' ? 'zh-Hant' : 'zh-Hans';
    }

    return maximized.region ? `${maximized.language}-${maximized.region}` : langCode;
  } catch {
    return ZH_SCRIPTS_MAPPING[langCode.toLowerCase()] || langCode;
  }
};

export const normalizeToShortLang = (langCode: string): string => {
  const lang = langCode.toLowerCase();
  if (lang.startsWith('zh')) {
    return ZH_SCRIPTS_MAPPING[lang] || 'zh-Hans';
  }
  return lang.split('-')[0]!;
};

export const normalizedLangCode = (lang: string | null | undefined): string => {
  if (!lang) return '';
  return lang.split('-')[0]!.toLowerCase();
};

// A book can declare Tagalog (tl) while the browser and Edge voices use
// Filipino (fil). Match them for speech without changing the book's tag.
export const speechLangCode = (lang: string): string => {
  const code = normalizedLangCode(lang);
  return code === 'fil' ? 'tl' : code;
};

export const isSameLang = (lang1?: string | null, lang2?: string | null): boolean => {
  if (!lang1 || !lang2) return false;
  const normalizedLang1 = normalizedLangCode(lang1);
  const normalizedLang2 = normalizedLangCode(lang2);
  return normalizedLang1 === normalizedLang2;
};

export const isValidLang = (lang?: string) => {
  if (!lang) return false;
  if (typeof lang !== 'string') return false;
  // Compare the normalized code: language tags are case-insensitive, and
  // `und`, `mul`, `mis` and `zxx` are themselves listed in ISO 639-2, so an
  // `UND` or `und-Latn` that slipped past this check would count as valid.
  const code = normalizedLangCode(lang);
  if (['und', 'mul', 'mis', 'zxx'].includes(code)) return false;
  return iso6392.some((l) => l.iso6391 === code || l.iso6392B === code || l.iso6392T === code);
};

// Converts the base subtag and keeps any region: `zho-CN` → `zh-CN`.
export const code6392to6391 = (code: string): string => {
  const [base, ...rest] = code.split('-');
  const lang = iso6392.find((l) => l.iso6392B === base || l.iso6392T === base);
  return lang?.iso6391 ? [lang.iso6391, ...rest].join('-') : '';
};

const commonIndivToMacro: Record<string, string> = {
  cmn: 'zho',
  arb: 'ara',
  arz: 'ara',
  ind: 'msa',
  zsm: 'msa',
  nob: 'nor',
  nno: 'nor',
  pes: 'fas',
  quy: 'que',
};

export const code6393to6391 = (code: string): string => {
  const macro = commonIndivToMacro[code] || code;
  return iso6393To1[macro] || '';
};

export const getLanguageName = (code: string): string => {
  const lang = normalizedLangCode(code);
  const language = iso6392.find(
    (l) => l.iso6391 === lang || l.iso6392B === lang || l.iso6392T === lang,
  );
  return language ? language.name : lang;
};

const SCRIPT_LANG_CHARS =
  /[\p{Script=Hebrew}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const countMatches = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

// Untagged or `en` text switches to the language of its script only when that
// script carries most of the words: an English novel that types 一 for a dash
// must not have the paragraph read by a Chinese voice. A run of Latin or Hebrew
// letters is one word, and so is each CJK character.
export const inferLangFromScript = (text: string, lang: string): string => {
  if ((lang && lang !== 'en') || !SCRIPT_LANG_CHARS.test(text)) return lang;
  const latinWords = countMatches(text, /\p{Script=Latin}+/gu);
  if (countMatches(text, /\p{Script=Hebrew}+/gu) > latinWords) return 'he';
  const cjkChars = countMatches(
    text,
    /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu,
  );
  if (cjkChars <= latinWords) return lang;
  if (/\p{Script=Hangul}/u.test(text)) return 'ko';
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  return 'zh';
};

// How much text detectLanguage reads before stripping noise. Callers may pass a
// whole book, so the scan is capped; it is long enough to reach past a
// downloader's header of links (#7435).
export const LANGUAGE_SAMPLE_MAX_CHARS = 32768;

// URLs and long hex runs (hashed file names) are Latin letters that say nothing
// about the book's language. TXT files saved by downloader tools open with a
// header full of them, which pushed franc to guess Spanish, Italian or
// Portuguese for a Chinese book. See issue #7435.
// A URL ends at whitespace or CJK punctuation, so a Chinese path (`/封面图片`)
// goes with it but prose after `…/1.html，` is kept. The scheme length is capped
// so a long unbroken word is scanned in linear time. The hex run is delimited
// without a lookbehind, which older WebKit can't parse
// (`pnpm check:lookbehind-regex`). Whitespace is collapsed last so the gaps
// left by removed URLs don't fill the sample.
const stripLanguageNoise = (text: string): string =>
  text
    .replace(/[a-z][a-z\d+.-]{0,31}:\/\/[^\s\u3000-\u303f\uff00-\uffef]+/gi, ' ')
    .replace(/(^|[^\da-f])[\da-f]{16,}(?![\da-f])/gi, '$1 ')
    .replace(/\s+/g, ' ');

export const detectLanguage = (content: string): string => {
  try {
    const head = content.substring(0, LANGUAGE_SAMPLE_MAX_CHARS);
    const sample = stripLanguageNoise(head).substring(0, 1000);
    const iso6393Lang = franc(sample);
    const iso6391Lang = code6393to6391(iso6393Lang);
    if (iso6391Lang) return iso6391Lang;
    // franc returns "und" for short CJK text such as a TXT title line. Defaulting
    // to English there sends the caller down the wrong path (e.g. TXT chapter
    // detection never applies the Chinese regexps), so read the script instead.
    // See issue #6172.
    return inferLangFromScript(sample, '') || 'en';
  } catch {
    console.warn('Language detection failed, defaulting to en.');
    return 'en';
  }
};

// Keep the text of the script that carries the page. detectLanguage samples only
// the top of its text, and a journal page can open with an abstract in another
// script. On an English page, the sentences left out still get a voice of their
// own language from inferLangFromScript. Two CJK characters count as one word. A
// page with no CJK or Hebrew is returned as it is.
const keepMainScript = (text: string): string => {
  const latinWords = countMatches(text, /\p{Script=Latin}+/gu);
  const otherWords =
    countMatches(text, /\p{Script=Hebrew}+/gu) +
    countMatches(
      text,
      /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu,
    ) /
      2;
  if (!otherWords) return text;
  return text.replace(
    otherWords < latinWords ? new RegExp(SCRIPT_LANG_CHARS, 'gu') : /\p{Script=Latin}+/gu,
    ' ',
  );
};

// A PDF rarely declares a language, and its text layer is always tagged `en`, so
// Read Aloud picks the voice from the page being read. Short pages (a cover, a
// heading) go by their script alone: too little text to tell English from its
// neighbours.
// English is what an undeclared language falls back to, so it only counts when
// it was set for the book (`isLanguageSet`, see isBookLanguageSet).
export const getPDFSpeechLang = (
  primaryLang: string | undefined,
  pageText: string,
  isLanguageSet = false,
): string => {
  if (
    isValidLang(primaryLang) &&
    (isLanguageSet || !['en', 'eng'].includes(normalizedLangCode(primaryLang)))
  ) {
    return primaryLang!;
  }
  const text = pageText.replace(/\s+/g, ' ').trim();
  const prose = stripLanguageNoise(text);
  return text.length >= 100
    ? detectLanguage(keepMainScript(prose))
    : inferLangFromScript(prose, 'en');
};

export const getLanguageInfo = (lang: string) => {
  if (!lang) return {};
  try {
    const canonical = Intl.getCanonicalLocales(lang)[0]!;
    const locale = new Intl.Locale(canonical) as LocaleWithTextInfo;
    const isCJK = ['zh', 'ja', 'ko'].includes(locale.language);
    const direction = (locale.getTextInfo?.() ?? locale.textInfo)?.direction;
    return { canonical, locale, isCJK, direction };
  } catch (e) {
    console.warn(e);
    return {};
  }
};
