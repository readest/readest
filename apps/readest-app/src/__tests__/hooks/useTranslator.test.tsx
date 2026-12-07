// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const { generateTextMock, getFromCacheMock, storeInCacheMock, isTauriMock, auth, destinations } =
  vi.hoisted(() => ({
    generateTextMock: vi.fn(),
    destinations: vi.fn(),
    getFromCacheMock: vi.fn(),
    storeInCacheMock: vi.fn(),
    isTauriMock: vi.fn(() => false),
    auth: { token: null as string | null },
  }));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: generateTextMock,
}));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => vi.fn() }));
vi.mock('@/services/translators/cache', () => ({
  getFromCache: getFromCacheMock,
  storeInCache: storeInCacheMock,
  getCacheKey: (...parts: string[]) => parts.join(':'),
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: isTauriMock,
}));
vi.mock('@/utils/supabase', () => ({ supabase: { auth: {}, from: vi.fn() } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: auth.token }) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => ({}) } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/services/sync/replicaPublish', () => ({
  publishReplicaUpsert: vi.fn(),
  publishReplicaDelete: vi.fn(),
}));

vi.mock('@/services/sync/bookData/destinationsFor', () => ({
  getBookDataDestinations: destinations,
}));

import { useSettingsStore } from '@/store/settingsStore';
import { createBookTranslationSync } from '@/services/translators/bookTranslationSync';
import { useTranslator } from '@/hooks/useTranslator';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import {
  getTranslatorDisplayLabel,
  getTranslators,
  isTranslatorAvailable,
} from '@/services/translators';
import type { CustomTranslator } from '@/types/translation';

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
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, syncBookTranslations: false },
    });
    destinations.mockReset().mockResolvedValue([]);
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

  it('reuses a different device’s saved translation without calling the provider', async () => {
    const files = new Map<string, ArrayBuffer>();
    const destination = {
      id: 'webdav',
      list: vi.fn(async () => new Set(files.keys())),
      read: async (_book: string, _kind: string, name: string) => files.get(name) ?? null,
      write: async (_book: string, _kind: string, name: string, body: ArrayBuffer) => {
        files.set(name, body);
      },
    };
    generateTextMock.mockResolvedValue({ text: 'Bonjour' });
    const { result } = renderHook(() =>
      useTranslator({ provider: 'custom:llm', targetLang: 'fr', bookHash: 'book' }),
    );
    await waitFor(() => expect(result.current.translator?.name).toBe('custom:llm'));
    await act(async () => {
      await result.current.translate(['Hello']);
    });
    expect(destinations).not.toHaveBeenCalled();
    const providerKey = storeInCacheMock.mock.calls[0]![4] as string;
    await createBookTranslationSync('book', async () => [destination]).write(
      ['Hello', 'AUTO', 'fr', providerKey].join(':'),
      'Salut',
    );
    destinations.mockResolvedValue([destination]);
    destination.list.mockClear();
    act(() => {
      const { settings, setSettings } = useSettingsStore.getState();
      settings.syncBookTranslations = true;
      setSettings(settings);
    });
    generateTextMock.mockClear();
    await act(async () => {
      expect(await result.current.translate(['Hello'])).toEqual(['Salut']);
      expect(await result.current.translate(['Hello'])).toEqual(['Salut']);
    });
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(destination.list).toHaveBeenCalledTimes(1);
    act(() => {
      const { settings, setSettings } = useSettingsStore.getState();
      settings.syncBookTranslations = false;
      setSettings(settings);
    });
    await act(async () => {
      expect(await result.current.translate(['Hello'])).toEqual(['Bonjour']);
    });
    expect(generateTextMock).toHaveBeenCalledOnce();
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
