// @vitest-environment happy-dom
/**
 * The vocabulary list opened from the library (#9981), where no book and no
 * dictionary settings have loaded the imported dictionaries yet.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { DictionaryProvider } from '@/services/dictionaries/types';
import type { SystemSettings } from '@/types/settings';
import { DropdownProvider } from '@/context/DropdownContext';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useVocabularyStore } from '@/store/vocabularyStore';

const env = vi.hoisted(() => {
  const appService = { exists: vi.fn(async () => true), isAndroidApp: false };
  return { appService, envConfig: { getAppService: async () => appService } };
});
vi.mock('@/context/EnvContext', () => ({ useEnv: () => env }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (value: number) => value }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null, token: null }) }));
vi.mock('@/hooks/useQuotaStats', () => ({ useQuotaStats: () => ({}) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@/services/tts/wordPronouncer', () => ({
  pronounceWord: vi.fn().mockResolvedValue(undefined),
  warmWordAudio: vi.fn(),
  cancelWordPronounce: vi.fn(),
}));
// The enabled dictionaries, as the registry lists them, without their files.
vi.mock('@/services/dictionaries/registry', async (importOriginal) => {
  const registry = await importOriginal<typeof import('@/services/dictionaries/registry')>();
  return {
    ...registry,
    getEnabledProviders: (args: Parameters<typeof registry.getEnabledProviders>[0]) =>
      registry.getEnabledProviders(args).map(
        ({ id, kind, label }): DictionaryProvider => ({
          id,
          kind,
          label,
          lookup: async (word, ctx) => {
            ctx.container.innerHTML = `<p>${label} on ${word}</p>`;
            return { ok: true, headword: word };
          },
        }),
      ),
  };
});

import VocabularyView from '@/components/vocabulary/VocabularyView';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(() => {
  useVocabularyStore.setState({
    entries: {
      'en:spice': {
        id: 'en:spice',
        lang: 'en',
        key: 'spice',
        word: 'spice',
        state: 'none',
        occurrences: [],
        createdAt: 1,
        modifiedAt: 1,
        deletedAt: null,
      },
    },
    loaded: true,
    version: 1,
  });
  useSettingsStore.setState({
    settings: {
      customDictionaries: [
        {
          id: 'mdict:collins',
          kind: 'mdict',
          name: 'Collins',
          bundleDir: 'collins',
          files: { mdx: 'collins.mdx' },
          addedAt: 1,
        },
      ],
      dictionarySettings: {
        providerOrder: ['mdict:collins', 'builtin:wiktionary', 'builtin:wikipedia'],
        providerEnabled: {
          'mdict:collins': true,
          'builtin:wiktionary': true,
          'builtin:wikipedia': false,
        },
      },
    } as unknown as SystemSettings,
  });
  useCustomDictionaryStore.setState(useCustomDictionaryStore.getInitialState(), true);
});
afterEach(() => cleanup());

const openWord = () => {
  render(
    <DropdownProvider>
      <VocabularyView />
    </DropdownProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'spice' }));
};

describe('the vocabulary list opened from the library', () => {
  it("looks a word up in the reader's own dictionaries, and in no other", async () => {
    openWord();
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
    await screen.findByText('Collins on spice');
    await waitFor(() =>
      expect(screen.getAllByText(/ on spice$/).map((el) => el.textContent)).toEqual([
        'Collins on spice',
        'Wiktionary on spice',
      ]),
    );
  });

  it('fills a hint from an imported dictionary that is still loading', async () => {
    env.appService.exists.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(true), 50)),
    );
    openWord();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Hint' }));
    fireEvent.click(screen.getByRole('button', { name: 'From Dictionary' }));
    await screen.findByRole('button', { name: 'From Dictionary' });
    expect((screen.getByRole('textbox', { name: 'Hint' }) as HTMLInputElement).value).toBe(
      'Collins on spice',
    );
  });
});
