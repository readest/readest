// @vitest-environment happy-dom
import { describe, test, expect, beforeEach } from 'vitest';
import { TTSUtils } from '@/services/tts/TTSUtils';

describe('TTSUtils', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('setPreferredClient / getPreferredClient', () => {
    test('returns null when no client set', () => {
      expect(TTSUtils.getPreferredClient()).toBeNull();
    });

    test('stores and retrieves preferred client', () => {
      TTSUtils.setPreferredClient('edge');
      expect(TTSUtils.getPreferredClient()).toBe('edge');
    });

    test('overwrites previous client', () => {
      TTSUtils.setPreferredClient('edge');
      TTSUtils.setPreferredClient('web');
      expect(TTSUtils.getPreferredClient()).toBe('web');
    });

    test('does nothing for empty engine', () => {
      TTSUtils.setPreferredClient('');
      expect(TTSUtils.getPreferredClient()).toBeNull();
    });

    test('a client chosen for a language is that language’s, and the global one', () => {
      TTSUtils.setPreferredClient('edge-tts');
      TTSUtils.setPreferredClient('readest-tts', 'en-US');
      expect(TTSUtils.getPreferredClient('en-GB')).toBe('readest-tts');
      expect(TTSUtils.getPreferredClient()).toBe('readest-tts');
      expect(TTSUtils.getPreferredClientForLang('de')).toBeNull();
      expect(TTSUtils.getPreferredClient('de')).toBe('readest-tts');
    });
  });

  describe('setDefaultVoice / getDefaultVoice', () => {
    test('a language’s default leaves other languages and the global client alone', () => {
      TTSUtils.setPreferredClient('edge-tts');
      TTSUtils.setDefaultVoice('readest-tts', 'fr', 'kokoro:ff_siwis');
      expect(TTSUtils.getDefaultVoice('fr-FR')).toEqual({
        engine: 'readest-tts',
        voiceId: 'kokoro:ff_siwis',
      });
      expect(TTSUtils.getPreferredClient()).toBe('edge-tts');
      expect(TTSUtils.getPreferredClientForLang('en')).toBeNull();
    });

    test('falls back to the global client and a multilingual voice', () => {
      TTSUtils.setPreferredClient('custom-tts');
      TTSUtils.setPreferredVoice('custom-tts', 'mul', 's1:nova');
      expect(TTSUtils.getDefaultVoice('de')).toEqual({ engine: 'custom-tts', voiceId: 's1:nova' });
    });

    test('is null until a voice was chosen for the language', () => {
      expect(TTSUtils.getDefaultVoice('en')).toBeNull();
      TTSUtils.setPreferredClient('edge-tts');
      expect(TTSUtils.getDefaultVoice('en')).toBeNull();
    });
  });

  // Microsoft retired Edge voices and answers each old id with a successor;
  // a voice saved under an old id must read back as that successor.
  describe('Edge voices Microsoft retired', () => {
    test('a saved voice reads back as the voice Edge now speaks it with', () => {
      localStorage.setItem(
        'ttsPreferredVoices',
        JSON.stringify({
          preferredClient: 'edge-tts',
          'edge-tts-en': 'en-GB-RyanNeural',
          'edge-tts-fr': 'fr-FR-DeniseNeural',
          'edge-tts-de': 'de-DE-SeraphinaMultilingualNeural',
        }),
      );
      expect(TTSUtils.getPreferredVoice('edge-tts', 'en-GB')).toBe('en-GB-OliverNeural');
      expect(TTSUtils.getDefaultVoice('fr')).toEqual({
        engine: 'edge-tts',
        voiceId: 'fr-FR-YvetteNeural',
      });
      expect(TTSUtils.getPreferredVoice('edge-tts', 'de')).toBe('de-DE-TanjaNeural');
    });

    test('keeps the successor once another language’s voice is saved', () => {
      localStorage.setItem(
        'ttsPreferredVoices',
        JSON.stringify({ 'edge-tts-en': 'en-GB-SoniaNeural' }),
      );
      TTSUtils.setPreferredVoice('edge-tts', 'it', 'it-IT-DiegoNeural');
      expect(JSON.parse(localStorage.getItem('ttsPreferredVoices')!)).toEqual({
        'edge-tts-en': 'en-GB-HollieNeural',
        'edge-tts-it': 'it-IT-DiegoNeural',
      });
    });

    test('another engine keeps a voice id that matches a retired Edge voice', () => {
      TTSUtils.setPreferredVoice('custom-tts', 'en', 'en-GB-RyanNeural');
      expect(TTSUtils.getPreferredVoice('custom-tts', 'en')).toBe('en-GB-RyanNeural');
    });

    test('a favorite becomes its successor, listed once', () => {
      localStorage.setItem(
        'ttsFavoriteVoices',
        JSON.stringify([
          'edge-tts:en-GB-RyanNeural',
          'custom-tts:en-GB-RyanNeural',
          'edge-tts:en-GB-ThomasNeural',
          'edge-tts:en-US-AriaNeural',
        ]),
      );
      expect(TTSUtils.getFavoriteVoices()).toEqual([
        'edge-tts:en-GB-OliverNeural',
        'custom-tts:en-GB-RyanNeural',
        'edge-tts:en-US-AriaNeural',
      ]);
    });
  });

  describe('Filipino choices older versions saved under fi', () => {
    test.each([
      ['custom-tts', 'svc:fil-PH-BlessicaNeural'],
      ['native-tts', 'fil-ph-x-fie-local'],
    ])('a %s Filipino voice moves to Tagalog with its engine', (engine, voiceId) => {
      localStorage.setItem(
        'ttsPreferredVoices',
        JSON.stringify({
          preferredClient: 'edge-tts',
          'preferredClient-fi': engine,
          [`${engine}-fi`]: voiceId,
          'web-speech-fi': 'fi-FI-Satu',
        }),
      );
      expect(TTSUtils.getDefaultVoice('fil-PH')).toEqual({ engine, voiceId });
      expect(TTSUtils.getPreferredVoice('web-speech', 'fi')).toBe('fi-FI-Satu');
      expect(TTSUtils.getPreferredClient('fi')).toBe('edge-tts');
    });
  });

  describe('setPreferredVoice / getPreferredVoice', () => {
    test('returns null when no voice set', () => {
      expect(TTSUtils.getPreferredVoice('edge', 'en')).toBeNull();
    });

    test('stores and retrieves preferred voice', () => {
      TTSUtils.setPreferredVoice('edge', 'en-US', 'voice-1');
      expect(TTSUtils.getPreferredVoice('edge', 'en-US')).toBe('voice-1');
    });

    test('normalizes language to two-letter code', () => {
      TTSUtils.setPreferredVoice('edge', 'en-US', 'voice-1');
      // Retrieve with different regional code should match
      expect(TTSUtils.getPreferredVoice('edge', 'en-GB')).toBe('voice-1');
    });

    test('stores voices per engine independently', () => {
      TTSUtils.setPreferredVoice('edge', 'en', 'edge-v');
      TTSUtils.setPreferredVoice('web', 'en', 'web-v');
      expect(TTSUtils.getPreferredVoice('edge', 'en')).toBe('edge-v');
      expect(TTSUtils.getPreferredVoice('web', 'en')).toBe('web-v');
    });

    test('does nothing for empty engine', () => {
      TTSUtils.setPreferredVoice('', 'en', 'v');
      expect(TTSUtils.getPreferredVoice('', 'en')).toBeNull();
    });

    test('does nothing for empty language', () => {
      TTSUtils.setPreferredVoice('edge', '', 'v');
      expect(TTSUtils.getPreferredVoice('edge', '')).toBeNull();
    });

    test('does nothing for empty voiceId', () => {
      TTSUtils.setPreferredVoice('edge', 'en', '');
      expect(TTSUtils.getPreferredVoice('edge', 'en')).toBeNull();
    });

    test('normalizes empty language to n/a', () => {
      // Internal: normalizeLanguage('') => 'n/a'
      // Calling getPreferredVoice with empty lang should check 'n/a' key
      TTSUtils.setPreferredVoice('edge', 'en', 'v1');
      expect(TTSUtils.getPreferredVoice('edge', '')).toBeNull();
    });
  });

  describe('sortVoicesFunc', () => {
    test('sorts CN region first', () => {
      const a = { id: '1', name: 'A', lang: 'zh-CN' };
      const b = { id: '2', name: 'B', lang: 'zh-TW' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(-1);
    });

    test('sorts TW region before HK', () => {
      const a = { id: '1', name: 'A', lang: 'zh-TW' };
      const b = { id: '2', name: 'B', lang: 'zh-HK' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(-1);
    });

    test('sorts HK region before US', () => {
      const a = { id: '1', name: 'A', lang: 'zh-HK' };
      const b = { id: '2', name: 'B', lang: 'en-US' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(-1);
    });

    test('sorts US region before GB', () => {
      const a = { id: '1', name: 'A', lang: 'en-US' };
      const b = { id: '2', name: 'B', lang: 'en-GB' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(-1);
    });

    test('sorts GB region before other', () => {
      const a = { id: '1', name: 'A', lang: 'en-GB' };
      const b = { id: '2', name: 'B', lang: 'en-AU' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(-1);
    });

    test('sorts by name when same region', () => {
      const a = { id: '1', name: 'Alpha', lang: 'en-US' };
      const b = { id: '2', name: 'Beta', lang: 'en-US' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(-1);
    });

    test('returns 0 for identical names and regions', () => {
      const a = { id: '1', name: 'Same', lang: 'en-US' };
      const b = { id: '2', name: 'Same', lang: 'en-US' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(0);
    });

    test('sorts by name when no region', () => {
      const a = { id: '1', name: 'Alpha', lang: 'en' };
      const b = { id: '2', name: 'Beta', lang: 'en' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(-1);
    });

    test('returns 1 when b name comes before a name in same region', () => {
      const a = { id: '1', name: 'Zeta', lang: 'en-US' };
      const b = { id: '2', name: 'Alpha', lang: 'en-US' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(1);
    });

    test('sorts by name for non-special regions', () => {
      const a = { id: '1', name: 'Alpha', lang: 'en-AU' };
      const b = { id: '2', name: 'Beta', lang: 'en-NZ' };
      expect(TTSUtils.sortVoicesFunc(a, b)).toBe(-1);
    });

    test('CN beats everything', () => {
      expect(
        TTSUtils.sortVoicesFunc(
          { id: '1', name: 'Z', lang: 'zh-CN' },
          { id: '2', name: 'A', lang: 'en-US' },
        ),
      ).toBe(-1);
    });

    test('US beats non-special regions from b side', () => {
      expect(
        TTSUtils.sortVoicesFunc(
          { id: '1', name: 'A', lang: 'en-AU' },
          { id: '2', name: 'B', lang: 'en-US' },
        ),
      ).toBe(1);
    });

    test('GB beats non-special from a side', () => {
      expect(
        TTSUtils.sortVoicesFunc(
          { id: '1', name: 'A', lang: 'en-GB' },
          { id: '2', name: 'B', lang: 'en-AU' },
        ),
      ).toBe(-1);
    });

    test('b is CN, a is not', () => {
      expect(
        TTSUtils.sortVoicesFunc(
          { id: '1', name: 'A', lang: 'en-US' },
          { id: '2', name: 'B', lang: 'zh-CN' },
        ),
      ).toBe(1);
    });

    test('b is TW, a is not CN', () => {
      expect(
        TTSUtils.sortVoicesFunc(
          { id: '1', name: 'A', lang: 'en-US' },
          { id: '2', name: 'B', lang: 'zh-TW' },
        ),
      ).toBe(1);
    });

    test('b is HK, a is not CN/TW', () => {
      expect(
        TTSUtils.sortVoicesFunc(
          { id: '1', name: 'A', lang: 'en-US' },
          { id: '2', name: 'B', lang: 'zh-HK' },
        ),
      ).toBe(1);
    });

    test('b is GB, a is not CN/TW/HK/US', () => {
      expect(
        TTSUtils.sortVoicesFunc(
          { id: '1', name: 'A', lang: 'en-AU' },
          { id: '2', name: 'B', lang: 'en-GB' },
        ),
      ).toBe(1);
    });
  });

  describe('sortVoicesPreferLocaleFunc', () => {
    const aria = { id: 'en-US-AriaNeural', name: 'Aria', lang: 'en-US' };
    const sonia = { id: 'en-GB-SoniaNeural', name: 'Sonia', lang: 'en-GB' };
    const natasha = { id: 'en-AU-NatashaNeural', name: 'Natasha', lang: 'en-AU' };

    test('voices matching the locale sort first', () => {
      const sorted = [aria, natasha, sonia].sort(TTSUtils.sortVoicesPreferLocaleFunc('en-GB'));
      expect(sorted.map((v) => v.id)).toEqual([
        'en-GB-SoniaNeural',
        'en-US-AriaNeural',
        'en-AU-NatashaNeural',
      ]);
    });

    test('falls back to sortVoicesFunc when no voice matches the locale', () => {
      const sorted = [natasha, sonia, aria].sort(TTSUtils.sortVoicesPreferLocaleFunc('en-NZ'));
      expect(sorted.map((v) => v.id)).toEqual([
        'en-US-AriaNeural',
        'en-GB-SoniaNeural',
        'en-AU-NatashaNeural',
      ]);
    });

    test('locale match is case-insensitive', () => {
      const sorted = [aria, sonia].sort(TTSUtils.sortVoicesPreferLocaleFunc('en-gb'));
      expect(sorted[0]).toBe(sonia);
    });

    test('empty locale keeps sortVoicesFunc order', () => {
      const sorted = [natasha, sonia, aria].sort(TTSUtils.sortVoicesPreferLocaleFunc(''));
      expect(sorted.map((v) => v.id)).toEqual([
        'en-US-AriaNeural',
        'en-GB-SoniaNeural',
        'en-AU-NatashaNeural',
      ]);
    });
  });

  describe('persistence', () => {
    test('preferences survive across calls', () => {
      TTSUtils.setPreferredClient('edge');
      TTSUtils.setPreferredVoice('edge', 'en', 'v1');
      TTSUtils.setPreferredVoice('web', 'fr', 'v2');

      expect(TTSUtils.getPreferredClient()).toBe('edge');
      expect(TTSUtils.getPreferredVoice('edge', 'en')).toBe('v1');
      expect(TTSUtils.getPreferredVoice('web', 'fr')).toBe('v2');
    });
  });
});
