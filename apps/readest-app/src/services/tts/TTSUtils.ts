import { EDGE_RETIRED_VOICES } from '@/libs/edgeTTSRetiredVoices';
import { speechLangCode } from '@/utils/lang';
import { MULTILINGUAL_LANG, TTSVoice } from './types';

export class TTSUtils {
  private static readonly LOCAL_STORAGE_KEY = 'ttsPreferredVoices';
  private static readonly PREFERRED_CLIENT_KEY = 'preferredClient';
  private static readonly FAVORITE_VOICES_KEY = 'ttsFavoriteVoices';
  private static readonly EDGE_ENGINE = 'edge-tts';

  // An Edge voice saved before Microsoft retired it reads back as its successor.
  private static upgradeEdgeVoiceId(voiceId: string): string {
    return EDGE_RETIRED_VOICES[voiceId] ?? voiceId;
  }

  private static normalizeLanguage(language: string): string {
    if (!language) return 'n/a';
    return speechLangCode(language).slice(0, 2);
  }

  // The engine is remembered globally, and per language when one is given: a
  // language's own engine wins over the global one (see getPreferredClient).
  static setPreferredClient(engine: string, language?: string): void {
    if (!engine) return;
    const preferences = this.getPreferences();
    preferences[this.PREFERRED_CLIENT_KEY] = engine;
    if (language) {
      preferences[`${this.PREFERRED_CLIENT_KEY}-${this.normalizeLanguage(language)}`] = engine;
    }
    localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
  }

  static setPreferredVoice(engine: string, language: string, voiceId: string): void {
    if (!engine || !language || !voiceId) return;
    const preferences = this.getPreferences();
    const lang = this.normalizeLanguage(language);
    preferences[`${engine}-${lang}`] = voiceId;
    localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
  }

  static getPreferredClient(language?: string): string | null {
    const preferences = this.getPreferences();
    return (
      (language && this.getPreferredClientForLang(language)) ||
      preferences[this.PREFERRED_CLIENT_KEY] ||
      null
    );
  }

  static getPreferredClientForLang(language: string): string | null {
    const preferences = this.getPreferences();
    return preferences[`${this.PREFERRED_CLIENT_KEY}-${this.normalizeLanguage(language)}`] || null;
  }

  static getPreferredVoice(engine: string, language: string): string | null {
    const preferences = this.getPreferences();
    const lang = this.normalizeLanguage(language);
    return preferences[`${engine}-${lang}`] || null;
  }

  // A language's default voice, set in Settings: its engine for that language
  // only, leaving the other languages and the global engine as they are.
  static setDefaultVoice(engine: string, language: string, voiceId: string): void {
    if (!engine || !language || !voiceId) return;
    const preferences = this.getPreferences();
    const lang = this.normalizeLanguage(language);
    preferences[`${this.PREFERRED_CLIENT_KEY}-${lang}`] = engine;
    preferences[`${engine}-${lang}`] = voiceId;
    localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(preferences));
  }

  // The voice a language is read with when one was chosen: the language's
  // engine (else the global one) and its voice for the language, or the
  // multilingual voice it reads every language with.
  static getDefaultVoice(language: string): { engine: string; voiceId: string } | null {
    const engine = this.getPreferredClient(language);
    if (!engine) return null;
    const voiceId =
      this.getPreferredVoice(engine, language) ?? this.getPreferredVoice(engine, MULTILINGUAL_LANG);
    return voiceId ? { engine, voiceId } : null;
  }

  // A system voice's language as the engine reports it, made comparable with a
  // book's: Chrome on Android writes en_US (#7683), espeak-ng tags Mandarin
  // `cmn`, and ColorOS's TTS Accessibility Engine tags Chinese `chn` (#9193).
  static normalizeVoiceLang(lang: string): string {
    return lang.replace(/_/g, '-').replace(/^(chn|cmn)(?=-|$)/i, 'zh');
  }

  // A voice id is only unique within its engine, so a favorite is kept as
  // "engine:voiceId".
  static favoriteVoiceKey(engine: string, voiceId: string): string {
    return `${engine}:${voiceId}`;
  }

  static getFavoriteVoices(): string[] {
    try {
      const stored = JSON.parse(localStorage.getItem(this.FAVORITE_VOICES_KEY) ?? '[]');
      if (!Array.isArray(stored)) return [];
      const edgePrefix = this.favoriteVoiceKey(this.EDGE_ENGINE, '');
      const keys = stored
        .filter((key): key is string => typeof key === 'string')
        .map((key) =>
          key.startsWith(edgePrefix)
            ? edgePrefix + this.upgradeEdgeVoiceId(key.slice(edgePrefix.length))
            : key,
        );
      return [...new Set(keys)];
    } catch {
      return [];
    }
  }

  // Returns whether the voice is a favorite afterwards.
  static toggleFavoriteVoice(engine: string, voiceId: string): boolean {
    const key = this.favoriteVoiceKey(engine, voiceId);
    const favorites = this.getFavoriteVoices();
    const isFavorite = !favorites.includes(key);
    const next = isFavorite ? [...favorites, key] : favorites.filter((k) => k !== key);
    try {
      localStorage.setItem(this.FAVORITE_VOICES_KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked: nothing changed.
      return !isFavorite;
    }
    return isFavorite;
  }

  private static getPreferences(): Record<string, string> {
    const storedPreferences = localStorage.getItem(this.LOCAL_STORAGE_KEY);
    const preferences: Record<string, string> = storedPreferences
      ? JSON.parse(storedPreferences)
      : {};
    // Older versions stored both languages under fi. A voice identifier that
    // names its fil locale tells us the saved choice was Filipino.
    for (const [key, voiceId] of Object.entries(preferences)) {
      const engine = key.endsWith('-fi') ? key.slice(0, -3) : '';
      if (!engine || engine === this.PREFERRED_CLIENT_KEY) continue;
      if (!/(^|[^a-z])fil[-_]/i.test(voiceId)) continue;
      preferences[`${engine}-tl`] ??= voiceId;
      delete preferences[key];
      if (preferences['preferredClient-fi'] === engine) {
        preferences['preferredClient-tl'] ??= engine;
        delete preferences['preferredClient-fi'];
      }
    }
    for (const [key, value] of Object.entries(preferences)) {
      if (key.startsWith(`${this.EDGE_ENGINE}-`)) preferences[key] = this.upgradeEdgeVoiceId(value);
    }
    return preferences;
  }

  // Sorts voices matching the given locale (e.g. 'en-GB') before the rest,
  // falling back to sortVoicesFunc, so region-relevant voices stay on top
  // while the overall voice set remains the same for every region variant.
  static sortVoicesPreferLocaleFunc(locale: string): (a: TTSVoice, b: TTSVoice) => number {
    const normalizedLocale = locale.toLowerCase();
    return (a: TTSVoice, b: TTSVoice): number => {
      if (normalizedLocale) {
        const aMatches = a.lang.toLowerCase().startsWith(normalizedLocale);
        const bMatches = b.lang.toLowerCase().startsWith(normalizedLocale);
        if (aMatches !== bMatches) return aMatches ? -1 : 1;
      }
      return TTSUtils.sortVoicesFunc(a, b);
    };
  }

  static sortVoicesFunc(a: TTSVoice, b: TTSVoice): number {
    const aRegion = a.lang.split('-')[1] || '';
    const bRegion = b.lang.split('-')[1] || '';
    if (aRegion === bRegion) {
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    }
    if (aRegion === 'CN') return -1;
    if (bRegion === 'CN') return 1;
    if (aRegion === 'TW') return -1;
    if (bRegion === 'TW') return 1;
    if (aRegion === 'HK') return -1;
    if (bRegion === 'HK') return 1;
    if (aRegion === 'US') return -1;
    if (bRegion === 'US') return 1;
    if (aRegion === 'GB') return -1;
    if (bRegion === 'GB') return 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  }
}
