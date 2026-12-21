// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import { initSimpleCC, runSimpleCC } from '@/utils/simplecc';

// Mock environment module
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: vi.fn(() => false),
  getAPIBaseUrl: vi.fn(() => 'https://api.example.com'),
}));

vi.mock('@/utils/misc', () => ({
  stubTranslation: (s: string) => s,
}));

// @/utils/lang is deliberately NOT mocked: the providers' language-code
// handling against the real normalizers is part of what these tests verify.
// A hand-rolled lang mock previously hid that normalizeToFullLang maximizes
// bare subtags ('en' -> 'en-US'), which Bing rejects with statusCode 400.

// Mock Tauri HTTP plugin
vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: vi.fn(),
}));

// Stub Supabase so importing the full providers registry (which pulls in
// deepl.ts → @/utils/access → @/utils/supabase) doesn't instantiate a real
// GoTrueClient on every `vi.resetModules()` round. Without this, each test
// that dynamically imports the registry logs a "Multiple GoTrueClient
// instances" warning from the real Supabase client.
vi.mock('@/utils/supabase', () => ({
  supabase: {
    auth: { getSession: vi.fn().mockResolvedValue({ data: { session: null } }) },
    from: vi.fn(),
  },
}));

vi.mock('@/utils/simplecc', () => ({
  initSimpleCC: vi.fn(async () => {}),
  // Stand-in for the real OpenCC conversion; the assertions only need to see
  // that the Simplified reply was routed through it with the right variant.
  runSimpleCC: vi.fn((text: string) => text.replace(/只/g, '隻').replace(/过/g, '過')),
}));

vi.mock('@/utils/access', () => ({
  getSubscriptionPlan: vi.fn(() => 'free'),
  getTranslationQuota: vi.fn(() => 1000),
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ---------------------------------------------------------------------------
// Google Translate Provider
// ---------------------------------------------------------------------------
describe('googleProvider', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.mocked(tauriFetch).mockReset();
    // Other suites flip the platform mock to Tauri; google must behave the same
    // either way, so start each test from the default.
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    // The provider keeps a module-level concurrency counter, so each test needs
    // a fresh module.
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns empty array for empty input', async () => {
    const { googleProvider } = await import('@/services/translators/providers/google');
    const result = await googleProvider.translate([], 'en', 'fr');
    expect(result).toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('translates text array', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [[['Bonjour', 'Hello']]],
    });

    const { googleProvider } = await import('@/services/translators/providers/google');
    const result = await googleProvider.translate(['Hello'], 'en', 'fr');
    expect(result).toEqual(['Bonjour']);
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it('preserves empty strings in input', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [[['translated', 'original']]],
    });

    const { googleProvider } = await import('@/services/translators/providers/google');
    const result = await googleProvider.translate(['', 'Hello'], 'en', 'fr');
    expect(result[0]).toBe('');
    expect(result[1]).toBe('translated');
  });

  it('throws on non-OK response', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
    });

    const { googleProvider } = await import('@/services/translators/providers/google');
    await expect(googleProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'Translation failed with status 500',
    );
  });

  it('asks as the Chrome dictionary client, which Google still serves (#9057)', async () => {
    // Google now refuses `client=gtx` after a few requests (429, no CORS
    // headers) in Chrome, the Android and iOS apps, and to curl, while the same
    // endpoint answers `client=dict-chrome-ex` with the same JSON.
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [[['Hallo', 'Hello']]],
    });

    const { googleProvider } = await import('@/services/translators/providers/google');
    await googleProvider.translate(['Hello'], 'en', 'de');

    const url = new URL(String(mockFetch.mock.calls[0]![0]));
    expect(url.origin + url.pathname).toBe('https://translate.googleapis.com/translate_a/single');
    expect(url.searchParams.get('client')).toBe('dict-chrome-ex');
  });

  it('retries a server error once', async () => {
    // Google answers an occasional request for this client with a 500 "Server
    // Error" page; the next request for the same text succeeds.
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [[['Hallo', 'Hello']]] });

    const { googleProvider } = await import('@/services/translators/providers/google');
    await expect(googleProvider.translate(['Hello'], 'en', 'de')).resolves.toEqual(['Hallo']);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry a refusal', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 429 });

    const { googleProvider } = await import('@/services/translators/providers/google');
    await expect(googleProvider.translate(['Hello'], 'en', 'de')).rejects.toThrow(
      'Translation failed with status 429',
    );
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it('falls back to original text when response format is unexpected', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });

    const { googleProvider } = await import('@/services/translators/providers/google');
    const result = await googleProvider.translate(['Hello'], 'en', 'fr');
    expect(result).toEqual(['Hello']);
  });

  it('caps concurrent requests instead of fanning out over the whole page', async () => {
    // The endpoint is unofficial and Google throttles it per client bucket. An
    // unbounded fan-out over a page of paragraphs is what earns the 429 page
    // ("your computer or network may be sending automated queries"), and the
    // block outlives the burst by many minutes.
    let inFlight = 0;
    let peakInFlight = 0;
    mockFetch.mockImplementation(async () => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return { ok: true, status: 200, json: async () => [[['translated', 'original']]] };
    });

    const { googleProvider } = await import('@/services/translators/providers/google');
    const lines = Array.from({ length: 24 }, (_, index) => `line ${index}`);
    const result = await googleProvider.translate(lines, 'en', 'zh-CN');

    expect(result).toHaveLength(24);
    expect(result.every((line) => line === 'translated')).toBe(true);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(4);
    // Throttling must not drop work.
    expect(mockFetch).toHaveBeenCalledTimes(24);
  });

  it('goes through the webview stack even on Tauri when it answers', async () => {
    // Google refuses the Tauri HTTP plugin's requests: measured on an Android
    // device, window.fetch answered 200 five times in a row while tauriFetch
    // answered 429 for the same URL in the same run, and the block on the Rust
    // client outlived a restart. The endpoint is CORS-open and already in the
    // app's connect-src CSP, so the webview stack works on every platform.
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [[['你好', 'Hello']]],
    });

    const { googleProvider } = await import('@/services/translators/providers/google');
    const result = await googleProvider.translate(['Hello'], 'en', 'zh-CN');

    expect(result).toEqual(['你好']);
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(vi.mocked(tauriFetch)).not.toHaveBeenCalled();
  });

  it('on Tauri, retries through the Rust HTTP plugin when the webview fetch fails (#9057)', async () => {
    // Google's 429 page carries no CORS headers, so the webview can't read it
    // and rejects with "Failed to fetch", as it does for a network error.
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    vi.mocked(tauriFetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [[['Некоторые люди думали', 'Some people thought']]],
    } as unknown as Response);

    const { googleProvider } = await import('@/services/translators/providers/google');
    await expect(googleProvider.translate(['Some people thought'], 'auto', 'ru')).resolves.toEqual([
      'Некоторые люди думали',
    ]);
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(vi.mocked(tauriFetch)).toHaveBeenCalledOnce();
    expect(String(vi.mocked(tauriFetch).mock.calls[0]![0])).toBe(
      String(mockFetch.mock.calls[0]![0]),
    );
  });

  it('on Tauri, reports the status the Rust HTTP plugin got instead of "Failed to fetch"', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    vi.mocked(tauriFetch).mockResolvedValue({ ok: false, status: 429 } as unknown as Response);

    const { googleProvider } = await import('@/services/translators/providers/google');
    await expect(googleProvider.translate(['Hello'], 'en', 'ru')).rejects.toThrow(
      'Translation failed with status 429',
    );
  });

  it('on the web, has no second route: the webview error stands', async () => {
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

    const { googleProvider } = await import('@/services/translators/providers/google');
    await expect(googleProvider.translate(['Hello'], 'en', 'ru')).rejects.toThrow(
      'Failed to fetch',
    );
    expect(vi.mocked(tauriFetch)).not.toHaveBeenCalled();
  });

  it('surfaces a rate-limit rather than echoing the source text back', async () => {
    // A 429 means Google decided the traffic looks automated. Returning the
    // untranslated line would render as a silently untranslated paragraph.
    mockFetch.mockResolvedValue({ ok: false, status: 429 });

    const { googleProvider } = await import('@/services/translators/providers/google');
    await expect(googleProvider.translate(['Hello'], 'en', 'zh-CN')).rejects.toThrow(
      'Translation failed with status 429',
    );
  });

  it('has correct provider metadata', async () => {
    const { googleProvider } = await import('@/services/translators/providers/google');
    expect(googleProvider.name).toBe('google');
    expect(googleProvider.label).toBe('Google Translate');
  });
});

// ---------------------------------------------------------------------------
// Yandex Translate Provider
// ---------------------------------------------------------------------------
describe('yandexProvider', () => {
  const mockTauriFetch = vi.mocked(tauriFetch);

  const sessionResponse = () => ({
    ok: true,
    status: 200,
    json: async () => ({
      session: {
        id: 'test-session-id',
        creationTimestamp: Math.floor(Date.now() / 1000),
        maxAge: 604800,
      },
    }),
  });

  const translateCalls = () =>
    mockTauriFetch.mock.calls.filter(([url]) => String(url).includes('/tr.json/translate'));
  const sessionCalls = () =>
    mockTauriFetch.mock.calls.filter(([url]) => String(url).includes('/sessions'));

  /** Routes session and translate requests to the given mock responses. */
  function mockYandexFlow(translateJson: (text: string) => unknown) {
    mockTauriFetch.mockImplementation(async (url, init) => {
      if (String(url).includes('/sessions')) return sessionResponse() as unknown as Response;
      const text = new URLSearchParams((init?.body as string) ?? '').get('text') ?? '';
      return {
        ok: true,
        status: 200,
        json: async () => translateJson(text),
      } as unknown as Response;
    });
  }

  beforeEach(() => {
    mockTauriFetch.mockReset();
    mockFetch.mockReset();
    // The simplecc mocks are module-level, so they survive vi.resetModules()
    // and would carry call counts across tests.
    vi.mocked(initSimpleCC).mockClear();
    vi.mocked(runSimpleCC).mockClear();
    // The provider calls Yandex directly on Tauri and via the same-origin
    // proxy on web — default to the Tauri path in these tests
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    // Reset the module-level session cache between tests by re-importing
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('returns empty array for empty input', async () => {
    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const result = await yandexProvider.translate([], 'en', 'fr');
    expect(result).toEqual([]);
    expect(mockTauriFetch).not.toHaveBeenCalled();
  });

  it('does not abort completed native requests when the caller cancels later', async () => {
    mockYandexFlow(() => ({ code: 200, text: ['Bonjour'] }));
    const caller = new AbortController();
    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate(['Hello'], 'en', 'fr', null, false, caller.signal);
    caller.abort();
    expect(mockTauriFetch.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([
      false,
      false,
    ]);
  });

  it('clears native deadlines after session and translation bodies finish', async () => {
    vi.useFakeTimers();
    // Model the platform timeout with a controllable clock.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((delay) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), delay);
      return controller.signal;
    });
    mockYandexFlow(() => ({ code: 200, text: ['Bonjour'] }));
    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate(['Hello'], 'en', 'fr');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(mockTauriFetch.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([
      false,
      false,
    ]);
  });

  it('consumes an unsuccessful session response before disposing its deadline', async () => {
    const response = new Response('Service unavailable', { status: 503 });
    mockTauriFetch.mockResolvedValueOnce(response);
    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'yandex session request failed with status 503',
    );
    expect(response.bodyUsed).toBe(true);
  });

  it.each([
    'session',
    'translation',
  ])('cleans up cancellation after a failed %s request', async (stage) => {
    vi.useFakeTimers();
    const caller = new AbortController();
    mockTauriFetch.mockImplementation(async (url) => {
      if (stage === 'translation' && String(url).includes('/sessions')) {
        return sessionResponse() as unknown as Response;
      }
      throw new Error('Connection interrupted');
    });
    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(
      yandexProvider.translate(['Hello'], 'en', 'fr', null, false, caller.signal),
    ).rejects.toThrow('Connection interrupted');
    expect(vi.getTimerCount()).toBe(0);
    caller.abort();
    expect(mockTauriFetch.mock.calls.every(([, init]) => !init?.signal?.aborted)).toBe(true);
  });

  it.each([
    'caller',
    'timeout',
  ])('keeps %s cancellation active while reading the body', async (cause) => {
    vi.useFakeTimers();
    const caller = new AbortController();
    let bodyStarted!: () => void;
    const readingBody = new Promise<void>((resolve) => {
      bodyStarted = resolve;
    });
    mockTauriFetch.mockImplementation(async (url, init) => {
      if (String(url).includes('/sessions')) return sessionResponse() as unknown as Response;
      return {
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), {
              once: true,
            });
            bodyStarted();
          }),
      } as unknown as Response;
    });
    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const result = yandexProvider.translate(['Hello'], 'en', 'fr', null, false, caller.signal);
    const rejection = expect(result).rejects.toThrow();
    await readingBody;
    if (cause === 'caller') caller.abort();
    else await vi.advanceTimersByTimeAsync(15_000);
    await rejection;
    expect(translateCalls()[0]![1]!.signal!.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('translates without a Readest token via the direct yandex API', async () => {
    mockYandexFlow(() => ({ code: 200, lang: 'en-fr', text: ['Bonjour'] }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const result = await yandexProvider.translate(['Hello'], 'en', 'fr');
    expect(result).toEqual(['Bonjour']);

    // Verify session + translate request format
    expect(sessionCalls()).toHaveLength(1);
    expect(String(sessionCalls()[0]![0])).toContain('https://translate.yandex.ru/');

    expect(translateCalls()).toHaveLength(1);
    const [url, opts] = translateCalls()[0]!;
    expect(String(url)).toContain('https://translate.yandex.net/api/v1/tr.json/translate');
    const query = new URLSearchParams(String(url).split('?')[1]);
    expect(query.get('source_lang')).toBe('en');
    expect(query.get('target_lang')).toBe('fr');
    expect(query.get('sid')).toBe('test-session-id-5-0');
    expect(opts?.method).toBe('POST');
    expect((opts?.headers as Record<string, string>)['Authorization']).toBeUndefined();
    const body = new URLSearchParams(opts?.body as string);
    expect(body.get('text')).toBe('Hello');
    expect(opts?.signal).toBeInstanceOf(AbortSignal);
  });

  it('routes requests through the same-origin proxy in web builds', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    mockFetch.mockImplementation(async (url: string, init?: { body?: string }) => {
      if (String(url).includes('endpoint=session')) {
        return sessionResponse();
      }
      const text = new URLSearchParams(init?.body ?? '').get('text') ?? '';
      return { ok: true, json: async () => ({ code: 200, lang: 'en-fr', text: [`<${text}>`] }) };
    });

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const result = await yandexProvider.translate(['Hello'], 'en', 'fr', 'readest-access-token');
    expect(result).toEqual(['<Hello>']);

    for (const [, init] of mockFetch.mock.calls) {
      expect(init.headers['Authorization']).toBe('Bearer readest-access-token');
    }
    const urls = mockFetch.mock.calls.map(([url]) => String(url));
    expect(urls[0]).toContain('/api/yandex-translate?endpoint=session');
    expect(urls[1]).toContain('/api/yandex-translate?endpoint=translate');
    expect(urls[1]).toContain('source_lang=en');
    expect(urls[1]).toContain('target_lang=fr');
    // the browser must not try to set the Referer — the proxy attaches it
    expect(mockTauriFetch).not.toHaveBeenCalled();
  });

  it('rejects web requests without a Readest token before fetching', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'yandex translate requires authentication in web builds',
    );
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockTauriFetch).not.toHaveBeenCalled();
  });

  it('omits source_lang for automatic detection when source language is AUTO', async () => {
    mockYandexFlow(() => ({ code: 200, lang: 'en-fr', text: ['Bonjour'] }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate(['Hello'], 'AUTO', 'fr');

    const query = new URLSearchParams(String(translateCalls()[0]![0]).split('?')[1]);
    expect(query.has('source_lang')).toBe(false);
  });

  it.each(['zh-Hans', 'zh-Hant'])('normalizes Chinese locale %s to zh', async (targetLang) => {
    mockYandexFlow(() => ({ code: 200, text: ['你好'] }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate(['Hello'], 'en', targetLang);

    const query = new URLSearchParams(String(translateCalls()[0]![0]).split('?')[1]);
    expect(query.get('target_lang')).toBe('zh');
  });

  it('reuses the yandex session across calls', async () => {
    mockYandexFlow(() => ({ code: 200, lang: 'en-fr', text: ['Bonjour'] }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate(['Hello'], 'en', 'fr');
    await yandexProvider.translate(['World'], 'en', 'fr');

    expect(sessionCalls()).toHaveLength(1);
    expect(translateCalls()).toHaveLength(2);
  });

  it('throws when the session request fails', async () => {
    mockTauriFetch.mockResolvedValue(new Response('Forbidden', { status: 403 }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'yandex session request failed with status 403',
    );
  });

  it('retries once with a fresh session after a session-specific error', async () => {
    let sessionNumber = 0;
    mockTauriFetch.mockImplementation(async (url) => {
      if (String(url).includes('/sessions')) {
        sessionNumber++;
        const response = sessionResponse();
        return {
          ...response,
          json: async () => ({
            session: {
              id: `test-session-${sessionNumber}`,
              creationTimestamp: Math.floor(Date.now() / 1000),
              maxAge: 604800,
            },
          }),
        } as unknown as Response;
      }
      if (translateCalls().length === 1) {
        return {
          ok: false,
          status: 403,
          json: async () => ({ code: 403, message: 'Invalid session' }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 200, text: ['Bonjour'] }),
      } as unknown as Response;
    });

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).resolves.toEqual(['Bonjour']);
    expect(sessionCalls()).toHaveLength(2);
    expect(translateCalls()).toHaveLength(2);
  });

  it('does not retry a proxy 403 without a Yandex session error code', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    mockFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('endpoint=session')) return sessionResponse();
      return {
        ok: false,
        status: 403,
        json: async () => ({ error: 'Forbidden' }),
      };
    });

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(
      yandexProvider.translate(['Hello'], 'en', 'fr', 'readest-access-token'),
    ).rejects.toThrow('yandex translate failed with status 403: Forbidden');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('throws on non-session translate errors without dropping the session', async () => {
    mockTauriFetch.mockImplementation(async (url) => {
      if (String(url).includes('/sessions')) return sessionResponse() as unknown as Response;
      return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
    });

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'yandex translate failed with status 500',
    );

    mockYandexFlow(() => ({ code: 200, lang: 'en-fr', text: ['Bonjour'] }));
    const result = await yandexProvider.translate(['Hello'], 'en', 'fr');
    expect(result).toEqual(['Bonjour']);
    expect(sessionCalls()).toHaveLength(1);
  });

  it('throws when the translate response shape is unexpected', async () => {
    mockYandexFlow(() => ({ code: 200, text: 'Bonjour' }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'yandex translate failed: malformed response',
    );
  });

  it('throws a malformed-response error for a 200 non-JSON response', async () => {
    mockTauriFetch.mockImplementation(async (url) => {
      if (String(url).includes('/sessions')) return sessionResponse() as unknown as Response;
      return {
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token');
        },
      } as unknown as Response;
    });

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'yandex translate failed: malformed response',
    );
  });

  it('rejects a session response with an invalid lifetime', async () => {
    mockTauriFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ session: { id: 'test-session-id' } }),
    } as unknown as Response);

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'yandex session request failed: malformed response',
    );
  });

  it('has correct provider metadata', async () => {
    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    expect(yandexProvider.name).toBe('yandex');
    expect(yandexProvider.label).toBe('Yandex Translate');
    expect(yandexProvider.authRequired).toBe(false);
  });

  it('translates multiple texts in parallel', async () => {
    mockYandexFlow(() => ({ code: 200, lang: 'en-fr', text: ['Translated'] }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const result = await yandexProvider.translate(['Hello', 'World'], 'en', 'fr');
    expect(result).toEqual(['Translated', 'Translated']);
    expect(translateCalls()).toHaveLength(2);
    expect(sessionCalls()).toHaveLength(1);
  });

  it('shares a single in-flight session creation across concurrent calls', async () => {
    mockYandexFlow(() => ({ code: 200, lang: 'en-fr', text: ['Translated'] }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    // two concurrent calls on a cold session cache: without sharing the
    // in-flight creation, each would open its own session
    const [hello, world] = await Promise.all([
      yandexProvider.translate(['Hello'], 'en', 'fr'),
      yandexProvider.translate(['World'], 'en', 'fr'),
    ]);
    expect(hello).toEqual(['Translated']);
    expect(world).toEqual(['Translated']);
    expect(sessionCalls()).toHaveLength(1);
  });

  it('sends a text under the request limit in a single request', async () => {
    mockYandexFlow(() => ({ code: 200, lang: 'en-fr', text: ['Translated'] }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const result = await yandexProvider.translate(['a'.repeat(599)], 'en', 'fr');
    expect(result).toEqual(['Translated']);
    expect(translateCalls()).toHaveLength(1);
  });

  it('splits an oversized text into chunks within the request limit', async () => {
    mockYandexFlow((text) => ({ code: 200, lang: 'en-fr', text: [`<${text.length}>`] }));

    // ~3k chars of sentence-like content, no sentence boundary at the exact cut
    const sentence = 'This is a fairly long sentence used for chunking tests. ';
    const text = sentence.repeat(60);
    expect(text.length).toBeGreaterThan(600);

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const result = await yandexProvider.translate([text], 'en', 'fr');

    expect(result).toHaveLength(1);
    expect(translateCalls().length).toBeGreaterThan(1);
    const sentTexts = translateCalls().map(
      (call) => new URLSearchParams(call[1]?.body as string).get('text') ?? '',
    );
    for (const sent of sentTexts) {
      expect(sent.length).toBeLessThanOrEqual(600);
    }
    // chunks are reassembled into a single output in request order
    expect(sentTexts.join('')).toBe(text);
    expect(result[0]).toBe(sentTexts.map((sent) => `<${sent.length}>`).join(''));
  });

  it('does not exceed the chunk limit at an exact whitespace boundary', async () => {
    mockYandexFlow((text) => ({ code: 200, text: [text] }));
    const text = `${'x'.repeat(600)} ${'y'.repeat(10)}`;

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate([text], 'en', 'fr');

    const sentTexts = translateCalls().map(
      (call) => new URLSearchParams(call[1]?.body as string).get('text') ?? '',
    );
    expect(Math.max(...sentTexts.map((sent) => sent.length))).toBe(600);
    expect(sentTexts.join('')).toBe(text);
  });

  it('does not split a Unicode grapheme cluster at the chunk boundary', async () => {
    mockYandexFlow((text) => ({ code: 200, text: [text] }));
    const grapheme = '👩‍👩‍👧‍👦';
    const text = `${'x'.repeat(595)}${grapheme}tail`;

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate([text], 'en', 'fr');

    const sentTexts = translateCalls().map(
      (call) => new URLSearchParams(call[1]?.body as string).get('text') ?? '',
    );
    expect(sentTexts[0]).toHaveLength(595);
    expect(sentTexts[1]!.startsWith(grapheme)).toBe(true);
    expect(sentTexts.join('')).toBe(text);
  });

  it('rejects input that would exceed the proxy request budget before fetching', async () => {
    const { yandexProvider } = await import('@/services/translators/providers/yandex');

    await expect(yandexProvider.translate(['x'.repeat(600 * 60)], 'en', 'fr')).rejects.toThrow(
      'maximum is 29',
    );
    expect(mockTauriFetch).not.toHaveBeenCalled();
  });

  it('converts the reply to Traditional when the target is zh-Hant', async () => {
    // Yandex only speaks `zh` (Simplified) -- `normalizeLang` collapses every
    // zh variant onto it -- so a zh-TW reader silently got Simplified back.
    // Convert the Simplified reply locally instead of mislabelling it.
    mockYandexFlow(() => ({ code: 200, lang: 'en-zh', text: ['那只敏捷的狐狸跳过了狗。'] }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const result = await yandexProvider.translate(['The quick fox.'], 'en', 'zh-TW');

    expect(initSimpleCC).toHaveBeenCalled();
    expect(vi.mocked(runSimpleCC).mock.calls[0]![1]).toBe('s2t');
    expect(result).toEqual(['那隻敏捷的狐狸跳過了狗。']);
    // The request itself still goes out as plain `zh`.
    expect(String(translateCalls()[0]![0])).toContain('target_lang=zh');
  });

  it('leaves a Simplified target untouched', async () => {
    mockYandexFlow(() => ({ code: 200, lang: 'en-zh', text: ['那只敏捷的狐狸跳过了狗。'] }));

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const result = await yandexProvider.translate(['The quick fox.'], 'en', 'zh-CN');

    expect(runSimpleCC).not.toHaveBeenCalled();
    expect(result).toEqual(['那只敏捷的狐狸跳过了狗。']);
  });

  it('limits concurrent chunk requests', async () => {
    let active = 0;
    let peak = 0;
    mockTauriFetch.mockImplementation(async (url, init) => {
      if (String(url).includes('/sessions')) return sessionResponse() as unknown as Response;
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      const text = new URLSearchParams((init?.body as string) ?? '').get('text') ?? '';
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 200, text: [text] }),
      } as unknown as Response;
    });

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate(['x'.repeat(6000)], 'en', 'fr');

    expect(peak).toBe(3);
  });

  it('splits on sentence boundaries rather than mid-sentence when possible', async () => {
    mockYandexFlow(() => ({ code: 200, lang: 'en-fr', text: ['Translated'] }));

    const text = `${'x'.repeat(500)}. ${'y'.repeat(200)}`;

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate([text], 'en', 'fr');

    expect(translateCalls()).toHaveLength(2);
    const firstBody = new URLSearchParams(translateCalls()[0]![1]?.body as string);
    expect(firstBody.get('text')!.endsWith('.')).toBe(true);
  });

  it('splits a long single sentence at the clause boundary near its middle', async () => {
    mockYandexFlow((text) => ({ code: 200, text: [text] }));
    const text =
      'And it was no small sign of arrogance when the Ritschl school counterposed this Jesus image as a purely historical portrait of him to the Jesus image of the churches and cried out through Wernle: “Christianity had for thousands of years forgotten who its Master was,” as if over against all sorts of sects the churches had not done their utmost to confess no other Christ than the Christ depicted before their eyes in the Scriptures.';

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const [result] = await yandexProvider.translate([text], 'en', 'ru');

    const sent = translateCalls().map(
      (call) => new URLSearchParams(call[1]?.body as string).get('text') ?? '',
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]!.trimEnd().endsWith('was,”')).toBe(true);
    expect(sent[1]!.startsWith('as if over against')).toBe(true);
    expect(sent.join('')).toBe(text);
    expect(result).toBe(text);
  });

  const rateLimited = (retryAfter: string) =>
    ({
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': retryAfter }),
      json: async () => ({ error: 'Too many requests' }),
    }) as unknown as Response;

  it('retries a rate-limited chunk after the Retry-After delay', async () => {
    mockTauriFetch.mockImplementation(async (url) => {
      if (String(url).includes('/sessions')) return sessionResponse() as unknown as Response;
      if (translateCalls().length === 1) return rateLimited('0');
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 200, text: ['Bonjour'] }),
      } as unknown as Response;
    });

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).resolves.toEqual(['Bonjour']);
    expect(translateCalls()).toHaveLength(2);
    expect(sessionCalls()).toHaveLength(1);
  });

  it('honours an HTTP-date Retry-After value', async () => {
    mockTauriFetch.mockImplementation(async (url) => {
      if (String(url).includes('/sessions')) return sessionResponse() as unknown as Response;
      if (translateCalls().length === 1) {
        return rateLimited(new Date(Date.now() + 1000).toUTCString());
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 200, text: ['Bonjour'] }),
      } as unknown as Response;
    });

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const startedAt = Date.now();
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).resolves.toEqual(['Bonjour']);
    // The date is at most a second away, so the 5 s fallback delay was not used.
    expect(Date.now() - startedAt).toBeLessThan(4000);
    expect(translateCalls()).toHaveLength(2);
  });

  it('keeps a long run of short clauses within the request budget', async () => {
    mockYandexFlow((text) => ({ code: 200, text: [text] }));
    const text = 'word, '.repeat(1000);

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const [result] = await yandexProvider.translate([text], 'en', 'ru');

    const sent = translateCalls().map(
      (call) => new URLSearchParams(call[1]?.body as string).get('text') ?? '',
    );
    expect(sent.length).toBeLessThanOrEqual(29);
    expect(sent.join('')).toBe(text);
    expect(result).toBe(text);
  });

  it('gives up after a bounded number of rate-limit retries', async () => {
    mockTauriFetch.mockImplementation(async (url) => {
      if (String(url).includes('/sessions')) return sessionResponse() as unknown as Response;
      return rateLimited('0');
    });

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await expect(yandexProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'yandex translate failed with status 429: Too many requests',
    );
    expect(translateCalls()).toHaveLength(4);
  });

  it('does not split short sentences at commas', async () => {
    mockYandexFlow((text) => ({ code: 200, text: [text] }));
    const text = 'One, two, and three are numbers, as everyone knows. '.repeat(10);
    expect(text.length).toBeLessThanOrEqual(600);

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    await yandexProvider.translate([text], 'en', 'ru');

    expect(translateCalls()).toHaveLength(1);
  });

  it('keeps the request count of a long paragraph close to the plain chunking', async () => {
    mockYandexFlow((text) => ({ code: 200, text: [text] }));
    const long =
      'And it was no small sign of arrogance when the Ritschl school counterposed this image, as a purely historical portrait of him, to the image of the churches and cried out through Wernle. ';
    const short = 'This is a short sentence, with a comma. ';
    const text = `${short.repeat(5)}${long}${short.repeat(5)}`;

    const { yandexProvider } = await import('@/services/translators/providers/yandex');
    const [result] = await yandexProvider.translate([text], 'en', 'ru');

    const sent = translateCalls().map(
      (call) => new URLSearchParams(call[1]?.body as string).get('text') ?? '',
    );
    expect(sent.every((part) => part.length <= 600)).toBe(true);
    expect(sent.length).toBeLessThanOrEqual(3);
    expect(sent.join('')).toBe(text);
    expect(result).toBe(text);
  });
});

// ---------------------------------------------------------------------------
// Azure Translator Provider
// ---------------------------------------------------------------------------
describe('parseBingAuthParams', () => {
  it('extracts the auth material from the translator page', async () => {
    const { parseBingAuthParams } = await import('@/services/translators/providers/azureShared');
    const params = parseBingAuthParams(BING_PAGE, 1_000_000);
    expect(params.ig).toBe('01CE353230DE4BFD8A44466FDD91401A');
    expect(params.iid).toBe('translator.5025');
    expect(params.key).toBe('1786092445798');
    expect(params.token).toBe('page-token');
    // one hour TTL less the 60s safety margin
    expect(params.expiresAt).toBe(1_000_000 + 3_600_000 - 60_000);
  });

  it('stamps expiry against the supplied clock, not the page timestamp', async () => {
    const { parseBingAuthParams } = await import('@/services/translators/providers/azureShared');
    // The page's own `key` timestamp is far in the past; a skewed client must
    // still get an expiry relative to when it actually fetched the page.
    expect(parseBingAuthParams(BING_PAGE, 5_000).expiresAt).toBe(5_000 + 3_600_000 - 60_000);
  });

  it('throws when the page markup no longer carries the auth params', async () => {
    const { parseBingAuthParams } = await import('@/services/translators/providers/azureShared');
    expect(() => parseBingAuthParams('<html>nothing here</html>', 0)).toThrow(
      'could not parse the translator page',
    );
  });
});

// ---------------------------------------------------------------------------
// DeepL Provider
// ---------------------------------------------------------------------------
describe('deeplProvider', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ok = (text: string) => ({
    ok: true,
    status: 200,
    json: async () => ({ translations: [{ text }] }),
  });

  const sentBody = () => JSON.parse(String(mockFetch.mock.calls[0]![1].body));

  it('sends the script subtag in canonical case, not upper-cased', async () => {
    // The service 500s on `ZH-HANT` and on `ZH-TW`, but answers 200 with real
    // Traditional Chinese for `ZH-Hant` — verified against the live endpoint.
    // `normalizeToShortLang` already yields the canonical `zh-Hant`, so only the
    // primary subtag may be upper-cased; upper-casing the whole code is what
    // turned every zh-TW/zh-HK/zh-MO translation into a hard failure.
    mockFetch.mockResolvedValue(ok('那隻敏捷的棕色狐狸。'));

    const { deeplProvider } = await import('@/services/translators/providers/deepl');
    await deeplProvider.translate(['The quick brown fox.'], 'en', 'zh-TW', 'user-token');

    expect(sentBody().target_lang).toBe('ZH-Hant');
  });

  it('keeps the simplified target working', async () => {
    mockFetch.mockResolvedValue(ok('那只敏捷的棕色狐狸。'));

    const { deeplProvider } = await import('@/services/translators/providers/deepl');
    await deeplProvider.translate(['The quick brown fox.'], 'en', 'zh-CN', 'user-token');

    expect(sentBody().target_lang).toBe('ZH-Hans');
  });

  it('applies the same casing to a Chinese source language', async () => {
    // `source_lang: ZH-HANT` 500s just like the target does.
    mockFetch.mockResolvedValue(ok('The quick brown fox.'));

    const { deeplProvider } = await import('@/services/translators/providers/deepl');
    await deeplProvider.translate(['那隻敏捷的棕色狐狸。'], 'zh-TW', 'en', 'user-token');

    expect(sentBody().source_lang).toBe('ZH-Hant');
    expect(sentBody().target_lang).toBe('EN');
  });

  it('still upper-cases languages that have no script subtag', async () => {
    mockFetch.mockResolvedValue(ok('Der schnelle braune Fuchs.'));

    const { deeplProvider } = await import('@/services/translators/providers/deepl');
    await deeplProvider.translate(['The quick brown fox.'], 'en', 'de', 'user-token');

    const body = sentBody();
    expect(body.source_lang).toBe('EN');
    expect(body.target_lang).toBe('DE');
  });

  it('omits source_lang when the source is AUTO', async () => {
    mockFetch.mockResolvedValue(ok('那只敏捷的棕色狐狸。'));

    const { deeplProvider } = await import('@/services/translators/providers/deepl');
    await deeplProvider.translate(['The quick brown fox.'], 'AUTO', 'zh-CN', 'user-token');

    expect(sentBody()).not.toHaveProperty('source_lang');
  });
});

// ---------------------------------------------------------------------------
// Azure Translator Provider (backed by the Bing Translator web API)
// ---------------------------------------------------------------------------
const BING_PAGE = `
  <html><script>var IG:"01CE353230DE4BFD8A44466FDD91401A";</script>
  <div data-iid="translator.5025"></div>
  <script>var params_AbusePreventionHelper = [1786092445798,"page-token",3600000];</script>
  </html>
`;

describe('azureProvider', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.mocked(tauriFetch).mockReset();
    // The yandex suite above flips the platform mock to Tauri; azure uses
    // window.fetch off Tauri, so restore the default for these tests
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    // Suppress expected error noise from auth failure tests.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Reset the module-level auth cache between tests by re-importing
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const translationBody = (text: string) => ({
    ok: true,
    status: 200,
    json: async () => [{ translations: [{ text }] }],
  });

  /** Web path: proxy returns parsed auth params as JSON, then a translation. */
  function mockProxyAuthAndTranslation(text: string) {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ig: 'IG1',
          iid: 'translator.5025',
          key: '1786092445798',
          token: 'proxy-token',
          expiresAt: Date.now() + 3_600_000,
        }),
      })
      .mockResolvedValueOnce(translationBody(text));
  }

  it('returns empty array for empty input', async () => {
    const { azureProvider } = await import('@/services/translators/providers/azure');
    const result = await azureProvider.translate([], 'en', 'fr');
    expect(result).toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('translates text through the same-origin proxy in web builds', async () => {
    mockProxyAuthAndTranslation('Bonjour');

    const { azureProvider } = await import('@/services/translators/providers/azure');
    const result = await azureProvider.translate(['Hello'], 'en', 'fr', 'user-token');
    expect(result).toEqual(['Bonjour']);

    const urls = mockFetch.mock.calls.map((call) => String(call[0]));
    expect(urls[0]).toContain('/api/azure-translate?endpoint=auth');
    expect(urls[1]).toContain('/api/azure-translate?endpoint=translate');
    // The browser must never be asked to fetch bing.com directly — it has no
    // CORS headers, so such a request would be blocked.
    expect(urls.some((url) => url.includes('bing.com'))).toBe(false);
  });

  it('requires authentication only in web builds', async () => {
    const { azureProvider } = await import('@/services/translators/providers/azure');
    expect(azureProvider.authRequired).toBe(true);

    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    expect(azureProvider.authRequired).toBe(false);
  });

  it('splits texts over the 1000 character limit and rejoins them', async () => {
    // Bing answers `statusCode: 400` above 1000 characters, so a long
    // paragraph must go out in chunks rather than fail outright.
    const sentTexts: string[] = [];
    mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('endpoint=auth')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ig: 'IG1',
            iid: 'translator.5025',
            key: '1',
            token: 't',
            expiresAt: Date.now() + 3_600_000,
          }),
        };
      }
      const text = new URLSearchParams(init.body as string).get('text')!;
      sentTexts.push(text);
      return {
        ok: true,
        status: 200,
        json: async () => [{ translations: [{ text: `<${text}>` }] }],
      };
    });

    const sentence = 'The quick brown fox jumps over the lazy dog. ';
    const long = sentence.repeat(60); // ~2640 chars
    const { azureProvider } = await import('@/services/translators/providers/azure');
    const [result] = await azureProvider.translate([long], 'en', 'fr', 'user-token');

    expect(sentTexts.length).toBeGreaterThan(1);
    expect(sentTexts.every((text) => text.length <= 1000)).toBe(true);
    // Nothing may be dropped or reordered when the pieces are stitched back.
    expect(sentTexts.join('')).toBe(long);
    expect(result).toBe(sentTexts.map((text) => `<${text}>`).join(''));
  });

  it('cuts a long text between sentences, not at the A. of A. D. (#8462)', async () => {
    const sentTexts: string[] = [];
    mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('endpoint=auth')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ig: 'IG1',
            iid: 'translator.5025',
            key: '1',
            token: 't',
            expiresAt: Date.now() + 3_600_000,
          }),
        };
      }
      sentTexts.push(new URLSearchParams(init.body as string).get('text')!);
      return { ok: true, status: 200, json: async () => [{ translations: [{ text: 'x' }] }] };
    });

    // The last ". " within the first 1000 characters is the one after "century A".
    const filler = 'The quick brown fox jumps over the lazy dog. '.repeat(17);
    const sentence =
      'There has been greater agreement as to the probability that the third portion of the Hebrew Bible, the Writings, did not attain to full canonicity prior to the end of the first century A. D., though it is not clear whether this occurred at the rabbinic Council of Jamnia (A. D. 90).';
    const { azureProvider } = await import('@/services/translators/providers/azure');
    await azureProvider.translate([filler + sentence], 'en', 'fr', 'user-token');

    expect(sentTexts).toEqual([filler, sentence]);
  });

  it('never exceeds the concurrency the proxy allows', async () => {
    // Bing translates one text per request, so an unbounded fan-out over a
    // page of paragraphs gets the surplus rejected with 429 by the proxy.
    let inFlight = 0;
    let peakInFlight = 0;
    mockFetch.mockImplementation(async (url: string) => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return String(url).includes('endpoint=auth')
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              ig: 'IG1',
              iid: 'translator.5025',
              key: '1',
              token: 't',
              expiresAt: Date.now() + 3_600_000,
            }),
          }
        : translationBody('translated');
    });

    const { azureProvider } = await import('@/services/translators/providers/azure');
    const lines = Array.from({ length: 24 }, (_, index) => `line ${index}`);
    const result = await azureProvider.translate(lines, 'en', 'fr', 'user-token');

    expect(result).toHaveLength(24);
    expect(result.every((line) => line === 'translated')).toBe(true);
    expect(peakInFlight).toBeLessThanOrEqual(3);
    // All 24 lines still go out — the cap throttles, it must not drop work.
    const translateCalls = mockFetch.mock.calls.filter((call) =>
      String(call[0]).includes('endpoint=translate'),
    );
    expect(translateCalls).toHaveLength(24);
  });

  it('fans out wider than the proxy cap on Tauri, where no proxy is in the path', async () => {
    // The cap of 3 exists to stay inside the web proxy's per-user budget. On
    // Tauri the requests go straight to bing.com with no proxy in between, and
    // bing itself does not rate-limit this fan-out (verified against the live
    // endpoint: 12 concurrent translate calls all answered 200). Holding the
    // native path at 3 just serialises a page of paragraphs behind an endpoint
    // that takes seconds per request.
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    let inFlight = 0;
    let peakInFlight = 0;
    vi.mocked(tauriFetch).mockImplementation(async (url: string | Request | URL) => {
      if (String(url).includes('/translator')) {
        return { ok: true, status: 200, text: async () => BING_PAGE } as Response;
      }
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return translationBody('translated') as unknown as Response;
    });

    const { azureProvider } = await import('@/services/translators/providers/azure');
    const lines = Array.from({ length: 24 }, (_, index) => `line ${index}`);
    const result = await azureProvider.translate(lines, 'en', 'fr');

    expect(result).toHaveLength(24);
    expect(result.every((line) => line === 'translated')).toBe(true);
    expect(peakInFlight).toBeGreaterThan(3);
    expect(peakInFlight).toBeLessThanOrEqual(10);
    // Throttling must still not drop work.
    const translateCalls = vi
      .mocked(tauriFetch)
      .mock.calls.filter((call) => String(call[0]).includes('ttranslatev3'));
    expect(translateCalls).toHaveLength(24);
  });

  it('rejects in web builds when there is no user token', async () => {
    const { azureProvider } = await import('@/services/translators/providers/azure');
    await expect(azureProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'azure translate requires authentication in web builds',
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('scrapes bing directly on Tauri, bypassing the proxy', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    vi.mocked(tauriFetch)
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => BING_PAGE } as Response)
      .mockResolvedValueOnce(translationBody('Bonjour') as unknown as Response);

    const { azureProvider } = await import('@/services/translators/providers/azure');
    const result = await azureProvider.translate(['Hello'], 'en', 'fr');
    expect(result).toEqual(['Bonjour']);

    const urls = vi.mocked(tauriFetch).mock.calls.map((call) => String(call[0]));
    expect(urls[0]).toBe('https://www.bing.com/translator');
    expect(urls[1]).toContain('https://www.bing.com/ttranslatev3');
    // IG/IID are mandatory — the endpoint answers statusCode 400 without them.
    expect(urls[1]).toContain('IG=01CE353230DE4BFD8A44466FDD91401A');
    expect(urls[1]).toContain('IID=translator.5025');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('is not refused by bing as an Edge browser without client hints', async () => {
    // Bing answers 403 to a translate call whose User-Agent says Edge when no
    // sec-ch-ua header comes with it (#9057).
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    vi.mocked(tauriFetch).mockImplementation(async (input, init) => {
      if (!String(input).includes('ttranslatev3')) {
        return { ok: true, status: 200, text: async () => BING_PAGE } as Response;
      }
      const headers = new Headers(init?.headers);
      const refused = headers.get('User-Agent')?.includes('Edg/') && !headers.has('sec-ch-ua');
      return refused
        ? ({ ok: false, status: 403 } as Response)
        : (translationBody('Bonjour') as unknown as Response);
    });

    const { azureProvider } = await import('@/services/translators/providers/azure');
    await expect(azureProvider.translate(['Hello'], 'en', 'fr')).resolves.toEqual(['Bonjour']);
  });

  it('posts translations to the bing host that served the translator page', async () => {
    // From some networks (mainland China) www.bing.com answers a 302 to a
    // regional host for the page and for the translate POST alike. The client
    // follows the page redirect, but a followed POST redirect turns into a
    // bodiless GET that comes back empty, so the translate call has to go to
    // the host the page actually came from.
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    vi.mocked(tauriFetch)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: 'https://cn.bing.com/translator',
        text: async () => BING_PAGE,
      } as Response)
      .mockResolvedValueOnce(translationBody('你好') as unknown as Response);

    const { azureProvider } = await import('@/services/translators/providers/azure');
    const result = await azureProvider.translate(['Hello'], 'en', 'zh-CN');
    expect(result).toEqual(['你好']);

    const urls = vi.mocked(tauriFetch).mock.calls.map((call) => String(call[0]));
    expect(urls[0]).toBe('https://www.bing.com/translator');
    expect(urls[1]).toMatch(/^https:\/\/cn\.bing\.com\/ttranslatev3\?/);
  });

  it('throws a malformed-response error for a 200 non-JSON translate body', async () => {
    // The empty reply of a followed POST redirect (or any HTML interstitial)
    // used to be treated as "no translation" and the source text was echoed
    // back as if it had been translated.
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    vi.mocked(tauriFetch)
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => BING_PAGE } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        },
      } as unknown as Response);

    const { azureProvider } = await import('@/services/translators/providers/azure');
    await expect(azureProvider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      'bing translate failed: malformed response',
    );
  });

  it('sends Bing language codes rather than maximized culture codes', async () => {
    // Bing's ttranslatev3 answers `statusCode: 400` for region-maximized
    // codes like en-US or de-DE (verified live 2026-08-11); it only accepts
    // its own list — bare subtags plus script variants like zh-Hans. The
    // retired api-edge endpoint tolerated full culture codes, so the
    // migration must not keep maximizing.
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    const sentBodies: URLSearchParams[] = [];
    vi.mocked(tauriFetch).mockImplementation(async (url, init) => {
      if (String(url).includes('/translator')) {
        return { ok: true, status: 200, text: async () => BING_PAGE } as Response;
      }
      sentBodies.push(new URLSearchParams(String(init?.body ?? '')));
      return translationBody('translated') as unknown as Response;
    });

    const { azureProvider } = await import('@/services/translators/providers/azure');
    await azureProvider.translate(['Hello'], 'AUTO', 'en');
    await azureProvider.translate(['Hello'], 'en', 'zh-CN');

    expect(sentBodies[0]!.get('fromLang')).toBe('auto-detect');
    expect(sentBodies[0]!.get('to')).toBe('en');
    expect(sentBodies[1]!.get('fromLang')).toBe('en');
    // Bing spells simplified Chinese zh-Hans, never zh-CN.
    expect(sentBodies[1]!.get('to')).toBe('zh-Hans');
  });

  it('reuses cached auth params across calls', async () => {
    mockProxyAuthAndTranslation('Bonjour');
    mockFetch.mockResolvedValueOnce(translationBody('Monde'));

    const { azureProvider } = await import('@/services/translators/providers/azure');
    await azureProvider.translate(['Hello'], 'en', 'fr', 'user-token');
    await azureProvider.translate(['World'], 'en', 'fr', 'user-token');

    const authCalls = mockFetch.mock.calls.filter((call) =>
      String(call[0]).includes('endpoint=auth'),
    );
    expect(authCalls).toHaveLength(1);
  });

  it('re-authenticates once when the token is rejected with statusCode 205', async () => {
    // Bing signals an expired token inside an HTTP 200 body, so a plain
    // response.ok check would silently return no translation.
    mockProxyAuthAndTranslation('unused');
    mockFetch.mockReset();
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ig: 'IG1',
          iid: 'translator.5025',
          key: '1',
          token: 'stale',
          expiresAt: Date.now() + 3_600_000,
        }),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ statusCode: 205 }) })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ig: 'IG1',
          iid: 'translator.5025',
          key: '2',
          token: 'fresh',
          expiresAt: Date.now() + 3_600_000,
        }),
      })
      .mockResolvedValueOnce(translationBody('Bonjour'));

    const { azureProvider } = await import('@/services/translators/providers/azure');
    const result = await azureProvider.translate(['Hello'], 'en', 'fr', 'user-token');
    expect(result).toEqual(['Bonjour']);

    const authCalls = mockFetch.mock.calls.filter((call) =>
      String(call[0]).includes('endpoint=auth'),
    );
    expect(authCalls).toHaveLength(2);
  });

  it('throws rather than looping when re-authentication still fails', async () => {
    const authResponse = {
      ok: true,
      status: 200,
      json: async () => ({
        ig: 'IG1',
        iid: 'translator.5025',
        key: '1',
        token: 'stale',
        expiresAt: Date.now() + 3_600_000,
      }),
    };
    const rejected = { ok: true, status: 200, json: async () => ({ statusCode: 205 }) };
    mockFetch
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(rejected)
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(rejected);

    const { azureProvider } = await import('@/services/translators/providers/azure');
    await expect(azureProvider.translate(['Hello'], 'en', 'fr', 'user-token')).rejects.toThrow(
      'bing translate failed with status 205',
    );
  });

  it('preserves empty strings', async () => {
    mockProxyAuthAndTranslation('Monde');

    const { azureProvider } = await import('@/services/translators/providers/azure');
    const result = await azureProvider.translate(['', 'World'], 'en', 'fr', 'user-token');
    expect(result[0]).toBe('');
    expect(result[1]).toBe('Monde');
  });

  it('throws when the auth request fails', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({}) });

    const { azureProvider } = await import('@/services/translators/providers/azure');
    await expect(azureProvider.translate(['Hello'], 'en', 'fr', 'user-token')).rejects.toThrow(
      'bing translate auth failed with status 403',
    );
  });

  it('throws when translation request fails', async () => {
    mockProxyAuthAndTranslation('unused');
    mockFetch.mockReset();
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ig: 'IG1',
          iid: 'translator.5025',
          key: '1',
          token: 't',
          expiresAt: Date.now() + 3_600_000,
        }),
      })
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });

    const { azureProvider } = await import('@/services/translators/providers/azure');
    await expect(azureProvider.translate(['Hello'], 'en', 'fr', 'user-token')).rejects.toThrow(
      'bing translate failed with status 500',
    );
  });

  it('falls back to original text when response format is unexpected', async () => {
    mockProxyAuthAndTranslation('unused');
    mockFetch.mockReset();
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ig: 'IG1',
          iid: 'translator.5025',
          key: '1',
          token: 't',
          expiresAt: Date.now() + 3_600_000,
        }),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [] });

    const { azureProvider } = await import('@/services/translators/providers/azure');
    const result = await azureProvider.translate(['Hello'], 'en', 'fr', 'user-token');
    expect(result).toEqual(['Hello']);
  });

  it('has correct provider metadata', async () => {
    const { azureProvider } = await import('@/services/translators/providers/azure');
    expect(azureProvider.name).toBe('azure');
    expect(azureProvider.label).toBe('Azure Translator');
  });
});

// ---------------------------------------------------------------------------
// Provider registry — availability rules
// ---------------------------------------------------------------------------
describe('provider registry availability handling', () => {
  // No `vi.resetModules()` here — these tests only inspect static provider
  // metadata, so resolving the registry once is enough. Resetting between
  // each test would re-evaluate the full import chain and churn module
  // state for no benefit.

  it('keeps yandex in getTranslators() so the UI can render it', async () => {
    const { getTranslators } = await import('@/services/translators/providers');
    const names = getTranslators().map((t) => t.name);
    expect(names).toContain('yandex');
  });

  it('requires authentication for yandex only in web builds', async () => {
    const { getTranslator, isTranslatorAvailable } = await import(
      '@/services/translators/providers'
    );
    const yandex = getTranslator('yandex')!;

    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    expect(isTranslatorAvailable(yandex, false, false)).toBe(false);
    expect(isTranslatorAvailable(yandex, true, false)).toBe(true);

    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    expect(isTranslatorAvailable(yandex, false, false)).toBe(true);
  });

  it('isTranslatorAvailable returns false for disabled providers', async () => {
    const { isTranslatorAvailable } = await import('@/services/translators/providers');
    const disabled = { name: 'x', label: 'X', disabled: true, translate: async () => [] };
    expect(isTranslatorAvailable(disabled, true, true)).toBe(false);
    expect(isTranslatorAvailable(disabled, false, false)).toBe(false);
  });

  it('isTranslatorAvailable returns false for authRequired without token', async () => {
    const { isTranslatorAvailable } = await import('@/services/translators/providers');
    const authed = { name: 'x', label: 'X', authRequired: true, translate: async () => [] };
    expect(isTranslatorAvailable(authed, false, false)).toBe(false);
    expect(isTranslatorAvailable(authed, true, false)).toBe(true);
  });

  it('isTranslatorAvailable returns false when quota is exceeded', async () => {
    const { isTranslatorAvailable } = await import('@/services/translators/providers');
    const exhausted = { name: 'x', label: 'X', quotaExceeded: true, translate: async () => [] };
    expect(isTranslatorAvailable(exhausted, true, false)).toBe(false);
  });

  it('getTranslatorDisplayLabel returns the plain label for healthy providers', async () => {
    const { getTranslator, getTranslatorDisplayLabel } = await import(
      '@/services/translators/providers'
    );
    const google = getTranslator('google')!;
    expect(getTranslatorDisplayLabel(google, true, false, (s) => s)).toBe('Google Translate');
  });
});

// ---------------------------------------------------------------------------
// Inline-markup capability (#1582)
// ---------------------------------------------------------------------------
describe('preservesMarkup capability', () => {
  it('is enabled only for providers verified against their live API', async () => {
    const { getTranslators } = await import('@/services/translators');
    const capable = getTranslators()
      .filter((translator) => translator.preservesMarkup)
      .map((translator) => translator.name)
      .sort();
    // Bing/Azure and Google both reposition inline tags onto the matching
    // words. DeepL must stay out: it drops <em> outright and empties <b> when a
    // sentence also carries <i>, so markup would claim formatting that is not
    // there. Yandex is simply unverified.
    expect(capable).toEqual(['azure', 'google']);
  });
});
