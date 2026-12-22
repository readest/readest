import { stubTranslation as _ } from '@/utils/misc';
import { normalizeToShortLang } from '@/utils/lang';
import { isTauriAppPlatform } from '@/services/environment';
import { bufferedTauriFetch } from '@/services/sync/providers/bufferedFetch';
import { TranslationProvider } from '../types';

/**
 * The unofficial endpoint behind Google's own translate clients. It needs no
 * key, but Google decides per caller whether the traffic looks automated and
 * answers HTTP 429 with "your computer or network may be sending automated
 * queries" when it does. A few things keep us on the right side of that:
 *
 * - we ask as the Chrome dictionary extension (`client=dict-chrome-ex`). Google
 *   now refuses the widget's `client=gtx` after a few requests (#9057): Chrome
 *   got a CORS-less 429 on its third, curl on its first, and the Android and
 *   iOS apps failed with it. The same endpoint kept answering `dict-chrome-ex`
 *   to Chrome, Firefox, curl and the Android app with the same JSON, inline
 *   tags included. It answers an occasional request with a 500 page, so a
 *   server error is retried once;
 * - the request goes out through the webview's own network stack, not the
 *   Tauri HTTP plugin. Google refused the Rust client with `gtx`: measured on
 *   an Android device, `window.fetch` answered 200 five times in a row while
 *   `tauriFetch` answered 429 for the same URL in the same run, and the block
 *   on the Rust client outlasted a restart. The endpoint sends permissive CORS headers so
 *   the response is readable cross-origin, and `translate.googleapis.com` is
 *   already in the app's `connect-src` CSP, so this works on every platform.
 *   Only when the webview can't read an answer does the app try the plugin:
 *   Google's 429 page has no CORS headers, so the webview reports it, like a
 *   network error, as a bare "Failed to fetch" (#9057). The plugin isn't bound
 *   by CORS and has its own network stack, so it gets either the translation
 *   or a status the reader can act on;
 * - the fan-out is capped. Google translates one text per request, so a page of
 *   paragraphs used to go out all at once, which is what earns the 429 in the
 *   first place.
 */
const TRANSLATE_URL = 'https://translate.googleapis.com/translate_a/single';
// Deliberately conservative: the endpoint is unofficial, its threshold is
// undocumented, and being flagged costs minutes rather than one failed request.
const MAX_CONCURRENT_REQUESTS = 4;

let activeRequests = 0;
const requestQueue: Array<() => void> = [];

/**
 * Caps outbound requests across every concurrent `translate()` call — the
 * counter is module-level because Google judges the caller, not the call.
 */
async function withRequestLimit<T>(task: () => Promise<T>): Promise<T> {
  if (activeRequests < MAX_CONCURRENT_REQUESTS) {
    activeRequests++;
  } else {
    await new Promise<void>((resolve) => requestQueue.push(resolve));
  }
  try {
    return await task();
  } finally {
    const next = requestQueue.shift();
    // Hand the occupied slot straight over; leaving activeRequests untouched
    // makes the transfer atomic with respect to fresh callers.
    if (next) next();
    else activeRequests--;
  }
}

const fetchTranslation = async (url: string): Promise<Response> => {
  try {
    return await window.fetch(url);
  } catch (error) {
    if (!isTauriAppPlatform() || !(error instanceof TypeError)) throw error;
    return bufferedTauriFetch(url);
  }
};

const buildUrl = (line: string, sourceLang: string, targetLang: string) => {
  const url = new URL(TRANSLATE_URL);
  url.searchParams.append('client', 'dict-chrome-ex');
  // No `format=html` — adding it makes the endpoint strip inline tags instead
  // of keeping them on the semantically matching words.
  url.searchParams.append('dt', 't');
  url.searchParams.append('sl', normalizeToShortLang(sourceLang).toLowerCase() || 'auto');
  url.searchParams.append('tl', normalizeToShortLang(targetLang).toLowerCase());
  url.searchParams.append('q', line);
  return url.toString();
};

export const googleProvider: TranslationProvider = {
  name: 'google',
  label: _('Google Translate'),
  // Verified against the live endpoint with the exact request built above:
  // inline tags come back on the semantically matching words even when the
  // sentence reorders, including nested tags, class and href attributes, and
  // non-Latin targets.
  preservesMarkup: true,
  translate: async (text: string[], sourceLang: string, targetLang: string): Promise<string[]> => {
    if (!text.length) return [];

    const results: string[] = [];

    const translationPromises = text.map(async (line, index) => {
      if (!line?.trim().length) {
        results[index] = line;
        return;
      }

      const url = buildUrl(line, sourceLang, targetLang);
      const response = await withRequestLimit(async () => {
        const first = await fetchTranslation(url);
        return first.status >= 500 ? fetchTranslation(url) : first;
      });

      if (!response.ok) {
        throw new Error(`Translation failed with status ${response.status}`);
      }

      const data = await response.json();
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const translatedText = data[0]
          .filter((segment) => Array.isArray(segment) && segment[0])
          .map((segment) => segment[0])
          .join('');

        results[index] = translatedText || line;
      } else {
        results[index] = line;
      }
    });

    await Promise.all(translationPromises);

    return results;
  },
};
