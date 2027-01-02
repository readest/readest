// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const { generateTextMock, getFromCacheMock, storeInCacheMock, isTauriMock, auth, h } = vi.hoisted(
  () => ({
    generateTextMock: vi.fn(),
    getFromCacheMock: vi.fn(),
    storeInCacheMock: vi.fn(),
    isTauriMock: vi.fn(() => false),
    auth: { token: null as string | null },
    h: { appService: {} as unknown, destinations: [] as unknown[] },
  }),
);

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: generateTextMock,
}));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => vi.fn() }));
vi.mock('@/services/translators/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/translators/cache')>()),
  getFromCache: getFromCacheMock,
  storeInCache: storeInCacheMock,
}));
vi.mock('@/services/sync/bookData/destinationsFor', () => ({
  getBookDataDestinations: async () => h.destinations,
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: isTauriMock,
}));
vi.mock('@/utils/supabase', () => ({ supabase: { auth: {}, from: vi.fn() } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: auth.token }) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => h.appService } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/services/sync/replicaPublish', () => ({
  publishReplicaUpsert: vi.fn(),
  publishReplicaDelete: vi.fn(),
}));

import { useTranslator } from '@/hooks/useTranslator';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import { eventDispatcher } from '@/utils/event';
import {
  ErrorCodes,
  getTranslator,
  getTranslatorDisplayLabel,
  getTranslators,
  isTranslatorAvailable,
} from '@/services/translators';
import type { CustomTranslator } from '@/types/translation';
import { cloud, device } from '../services/translators/bookSyncFakes';

const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
const sessionToken = (claims: object) => `${encode({ alg: 'none' })}.${encode(claims)}.sig`;

const llm: CustomTranslator = {
  id: 'llm',
  type: 'openai-compatible',
  name: 'My LLM',
  baseUrl: 'https://llm.example.com/v1',
  model: 'm1',
  addedAt: 1,
  updatedAt: 1,
};
const deepl: CustomTranslator = {
  id: 'dl',
  type: 'deepl',
  name: 'My DeepL',
  apiKey: 'k:fx',
  addedAt: 1,
  updatedAt: 1,
};

describe('custom translators in the registry and useTranslator', () => {
  beforeEach(() => {
    generateTextMock.mockReset();
    getFromCacheMock.mockReset().mockResolvedValue(null);
    storeInCacheMock.mockReset().mockResolvedValue(undefined);
    isTauriMock.mockReturnValue(false);
    auth.token = sessionToken({ plan: 'plus' });
    useCustomTranslatorStore.setState({ translators: [llm, deepl], prompts: [], loaded: true });
  });

  it('lists custom translators after the built-ins', () => {
    const names = getTranslators().map((t) => t.name);
    expect(names.slice(-2)).toEqual(['custom:llm', 'custom:dl']);
  });

  it('greys out the DeepL type on web and enables it in the app', () => {
    const web = getTranslators().find((t) => t.name === 'custom:dl')!;
    expect(web.disabled).toBe(true);
    expect(getTranslatorDisplayLabel(web, true, true, (s) => s)).toBe('My DeepL (App only)');
    isTauriMock.mockReturnValue(true);
    useCustomTranslatorStore.setState({ translators: [llm, { ...deepl, updatedAt: 2 }] });
    expect(getTranslators().find((t) => t.name === 'custom:dl')!.disabled).toBe(false);
  });

  it('returns the translator it switched to when DeepL is past its daily quota', async () => {
    const fetchMock = vi
      .spyOn(window, 'fetch')
      .mockResolvedValue(
        Response.json({ error: ErrorCodes.DAILY_QUOTA_EXCEEDED }, { status: 429 }),
      );
    const { result } = renderHook(() => useTranslator({ provider: 'deepl', targetLang: 'fr' }));
    expect(result.current.translator?.name).toBe('deepl');
    await act(async () => {
      await expect(result.current.translate(['Hello'])).rejects.toThrow(
        ErrorCodes.DAILY_QUOTA_EXCEEDED,
      );
    });
    fetchMock.mockRestore();
    getTranslator('deepl')!.quotaExceeded = false;
    expect(result.current.translator?.name).toBe('azure');
  });

  it('caches custom translations under a prompt-aware key and forwards the book context', async () => {
    generateTextMock.mockResolvedValue({ text: 'Bonjour' });
    const { result } = renderHook(() =>
      useTranslator({ provider: 'custom:llm', targetLang: 'fr', bookTitle: 'Candide' }),
    );
    await waitFor(() => expect(result.current.translator?.name).toBe('custom:llm'));
    let out: string[] = [];
    await act(async () => {
      out = await result.current.translate(['Hello']);
    });
    expect(out).toEqual(['Bonjour']);
    expect(generateTextMock.mock.calls[0]![0].system).toContain('Candide');
    const cacheKey = storeInCacheMock.mock.calls[0]![4] as string;
    expect(cacheKey).toMatch(/^custom:llm#/);
  });

  it('returns translations it could not save, and warns once', async () => {
    generateTextMock.mockResolvedValue({ text: 'Bonjour' });
    storeInCacheMock.mockResolvedValue(false);
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    // The popup mounts the hook again for every lookup.
    for (const text of ['Hello', 'Hi']) {
      const { result, unmount } = renderHook(() =>
        useTranslator({ provider: 'custom:llm', targetLang: 'fr' }),
      );
      await waitFor(() => expect(result.current.translator?.name).toBe('custom:llm'));
      let out: string[] = [];
      await act(async () => {
        out = await result.current.translate([text]);
      });
      expect(out).toEqual(['Bonjour']);
      expect(result.current.loading).toBe(false);
      unmount();
    }
    const warnings = dispatch.mock.calls.filter(([event]) => event === 'toast');
    dispatch.mockRestore();
    expect(warnings).toEqual([
      ['toast', { message: 'Could not save translations to the local cache.', type: 'warning' }],
    ]);
  });

  it('falls back to a built-in translator when the custom one is missing', async () => {
    const { result } = renderHook(() => useTranslator({ provider: 'custom:gone' }));
    await waitFor(() => expect(result.current.translator).toBeDefined());
    expect(result.current.translator!.name.startsWith('custom:')).toBe(false);
  });

  it('marks custom translators premium-only and keeps them from free users', () => {
    const custom = getTranslators().find((t) => t.name === 'custom:llm')!;
    expect(custom.premiumRequired).toBe(true);
    expect(isTranslatorAvailable(custom, true, true)).toBe(true);
    expect(isTranslatorAvailable(custom, true, false)).toBe(false);
    expect(getTranslatorDisplayLabel(custom, true, false, (s) => s)).toBe('My LLM (Premium)');
    const builtIn = getTranslators().find((t) => t.name === 'google')!;
    expect(isTranslatorAvailable(builtIn, true, false)).toBe(true);
  });

  it('falls back to a built-in translator for a free user who picked a custom one', async () => {
    auth.token = sessionToken({ plan: 'free' });
    const { result } = renderHook(() => useTranslator({ provider: 'custom:llm' }));
    await waitFor(() => expect(result.current.translator).toBeDefined());
    expect(result.current.translator!.name.startsWith('custom:')).toBe(false);
  });

  it('falls back to a built-in translator when signed out', async () => {
    auth.token = null;
    const { result } = renderHook(() => useTranslator({ provider: 'custom:llm' }));
    await waitFor(() => expect(result.current.translator).toBeDefined());
    expect(result.current.translator!.name.startsWith('custom:')).toBe(false);
  });
});

describe('translations of a book synced with Book Data', () => {
  const options = { provider: 'custom:llm', targetLang: 'fr', bookHash: 'book-1' } as const;
  // Each device has its own translation cache.
  const translateOn = async (app: ReturnType<typeof device>) => {
    const cache = new Map<string, string>();
    getFromCacheMock.mockImplementation(async (...key: string[]) => cache.get(key.join()) ?? null);
    storeInCacheMock.mockImplementation(async (text: string, value: string, ...rest: string[]) => {
      cache.set([text, ...rest].join(), value);
    });
    h.appService = app;
    const hook = renderHook(() => useTranslator(options));
    await waitFor(() => expect(hook.result.current.translator?.name).toBe('custom:llm'));
    let out: string[] = [];
    await act(async () => {
      out = await hook.result.current.translate(['Hello']);
    });
    return { hook, out };
  };

  beforeEach(() => {
    generateTextMock.mockReset();
    getFromCacheMock.mockReset().mockResolvedValue(null);
    storeInCacheMock.mockReset().mockResolvedValue(undefined);
    auth.token = sessionToken({ plan: 'plus' });
    useCustomTranslatorStore.setState({ translators: [llm], prompts: [], loaded: true });
  });

  it('carries a translation to another device, which does not ask the translator again', async () => {
    const dest = cloud();
    h.destinations = [dest];
    generateTextMock.mockResolvedValue({ text: 'Bonjour' });
    const first = await translateOn(device());
    expect(first.out).toEqual(['Bonjour']);
    first.hook.unmount();
    await vi.waitFor(() => expect(dest.files.size).toBe(1));

    generateTextMock.mockReset();
    const second = await translateOn(device());
    expect(second.out).toEqual(['Bonjour']);
    expect(generateTextMock).not.toHaveBeenCalled();
    second.hook.unmount();
  });

  it('syncs what was translated when the app goes to the background', async () => {
    const dest = cloud();
    h.destinations = [dest];
    generateTextMock.mockResolvedValue({ text: 'Bonjour' });
    const { hook } = await translateOn(device());
    expect(dest.files.size).toBe(0);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(dest.files.size).toBe(1));
    visibility.mockRestore();
    hook.unmount();
  });

  it('keeps one sync for the book while another view of it stays open', async () => {
    const dest = cloud();
    h.destinations = [dest];
    generateTextMock.mockResolvedValue({ text: 'Bonjour' });
    const { hook: page } = await translateOn(device());
    // The table of contents translates the same book, then its tab closes.
    const toc = renderHook(() => useTranslator(options));
    toc.unmount();
    await act(async () => {
      await page.result.current.translate(['World']);
    });
    page.unmount();
    await vi.waitFor(() => expect(dest.files.size).toBe(1));
    expect(dest.lists).toBe(1);
  });

  it('does not ask again with Book Data off once the shared cache let a translation go', async () => {
    h.destinations = [];
    generateTextMock.mockResolvedValue({ text: 'Bonjour' });
    const app = device();
    const first = await translateOn(app);
    expect(first.out).toEqual(['Bonjour']);
    first.hook.unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));

    generateTextMock.mockReset();
    // Starts with an empty shared cache.
    const later = await translateOn(app);
    expect(later.out).toEqual(['Bonjour']);
    expect(generateTextMock).not.toHaveBeenCalled();
    later.hook.unmount();
  });
});
