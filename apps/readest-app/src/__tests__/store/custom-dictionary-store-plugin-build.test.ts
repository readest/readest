import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvConfigType } from '@/services/environment';
import type { ImportedDictionary } from '@/services/dictionaries/types';
import type { SystemSettings } from '@/types/settings';

const { materialize } = vi.hoisted(() => ({ materialize: vi.fn() }));
vi.mock('@/services/dictionaries/plugins/controlService', () => ({
  getDictionaryPluginControlStore: async () => ({ getActiveGeneration: async () => undefined }),
}));
vi.mock('@/services/dictionaries/plugins/materialize', () => ({
  materializePluginDictionary: materialize,
}));

import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useSettingsStore } from '@/store/settingsStore';

const dict = (id: string, extra: Partial<ImportedDictionary>) =>
  ({
    id,
    contentId: id,
    name: id,
    bundleDir: id,
    files: {},
    addedAt: 1,
    ...extra,
  }) as ImportedDictionary;
const env = {
  getAppService: async () => ({ exists: async () => true }),
} as unknown as EnvConfigType;
const usable = () =>
  useCustomDictionaryStore
    .getState()
    .dictionaries.filter((d) => !d.unavailable)
    .map((d) => d.id);

describe('loadCustomDictionaries while a plugin index is being built (#10007)', () => {
  const settings = useSettingsStore.getState().settings;
  let fail: (error: Error) => void;
  let finish: () => void;

  beforeEach(() => {
    materialize.mockReset().mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    useCustomDictionaryStore.setState({ dictionaries: [] });
    useSettingsStore.setState({
      settings: {
        customDictionaries: [
          dict('yomitan', {
            kind: 'plugin',
            plugin: {
              pluginId: 'readest.yomitan',
              indexVersion: 2,
            } as ImportedDictionary['plugin'],
          }),
          dict('collins', { kind: 'mdict' }),
        ],
      } as unknown as SystemSettings,
    });
  });
  afterEach(() => {
    useCustomDictionaryStore.setState({ dictionaries: [] });
    useSettingsStore.setState({ settings });
  });

  it('returns with every dictionary in the store before the build ends', async () => {
    await expect(useCustomDictionaryStore.getState().loadCustomDictionaries(env)).resolves.toBe(
      true,
    );
    expect(usable()).toEqual(['yomitan', 'collins']);
    await vi.waitFor(() => expect(materialize).toHaveBeenCalledTimes(1));
  });

  it('marks a dictionary unavailable once its build fails, and keeps later changes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await useCustomDictionaryStore.getState().loadCustomDictionaries(env);
    await vi.waitFor(() => expect(materialize).toHaveBeenCalled());

    useCustomDictionaryStore.getState().addDictionary(dict('oxford', { kind: 'mdict' }));
    fail(new Error('SHA-256 mismatch'));
    await vi.waitFor(() => expect(usable()).toEqual(['collins', 'oxford']));
  });

  it('keeps a dictionary imported again when the build of the old copy fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await useCustomDictionaryStore.getState().loadCustomDictionaries(env);
    await vi.waitFor(() => expect(materialize).toHaveBeenCalled());

    const again = dict('yomitan', { kind: 'plugin', bundleDir: 'imported-again' });
    useCustomDictionaryStore.getState().replaceDictionaries(['yomitan'], again);
    fail(new Error('File not found'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(usable()).toEqual(['collins', 'yomitan']);
  });

  it('has a dictionary available again once the build of a second load succeeds', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const load = () => useCustomDictionaryStore.getState().loadCustomDictionaries(env);
    await load();
    await vi.waitFor(() => expect(materialize).toHaveBeenCalledTimes(1));
    const failFirst = fail;
    await load();
    await vi.waitFor(() => expect(materialize).toHaveBeenCalledTimes(2));

    failFirst(new Error('The disk is full'));
    await vi.waitFor(() => expect(usable()).toEqual(['collins']));
    finish();
    await vi.waitFor(() => expect(usable()).toEqual(['yomitan', 'collins']));
  });
});
