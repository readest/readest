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
  let finish: () => void;
  let fail: (error: Error) => void;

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

  it('has every dictionary in the store before the build ends', async () => {
    const loading = useCustomDictionaryStore.getState().loadCustomDictionaries(env);
    await vi.waitFor(() => expect(materialize).toHaveBeenCalled());

    expect(usable()).toEqual(['yomitan', 'collins']);
    finish();
    await loading;
    expect(usable()).toEqual(['yomitan', 'collins']);
  });

  it('marks a dictionary unavailable once its build fails, and keeps later changes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loading = useCustomDictionaryStore.getState().loadCustomDictionaries(env);
    await vi.waitFor(() => expect(materialize).toHaveBeenCalled());

    useCustomDictionaryStore.getState().addDictionary(dict('oxford', { kind: 'mdict' }));
    fail(new Error('SHA-256 mismatch'));
    await loading;
    expect(usable()).toEqual(['collins', 'oxford']);
  });
});
