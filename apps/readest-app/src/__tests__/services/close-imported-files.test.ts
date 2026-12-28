// @vitest-environment node
/**
 * On iOS `openFile` returns a file that holds a native handle until `close()`
 * is called, so a reader that doesn't close it leaves one open until the app
 * restarts (#9135).
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@/services/sync/replicaPublish', () => ({
  publishReplicaDelete: vi.fn(),
  publishReplicaUpsert: vi.fn(),
}));
vi.mock('@/services/sync/replicaBinaryUpload', () => ({
  queueReplicaBinaryDelete: vi.fn(),
  queueReplicaBinaryUpload: vi.fn(),
}));

import { importDictionaries } from '@/services/dictionaries/dictionaryService';
import { importFont } from '@/services/fontService';
import { importImage } from '@/services/imageService';
import { migrateLegacyFonts, useCustomFontStore } from '@/store/customFontStore';
import { useCustomTextureStore } from '@/store/customTextureStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { EnvConfigType } from '@/services/environment';
import type { SystemSettings } from '@/types/settings';
import type { AppService, FileSystem } from '@/types/system';

const createFs = (failRead = false) => {
  const opened: string[] = [];
  const closed: string[] = [];
  const discarded: string[] = [];
  const fs = {
    openFile: vi.fn(async (path: string) => {
      opened.push(path);
      const file = Object.assign(new File([`bytes of ${path}`], path), {
        close: async () => void closed.push(path),
        discardTemporaryCopy: async () => void discarded.push(path),
      });
      if (failRead) file.arrayBuffer = () => Promise.reject(new Error('read failed'));
      return file;
    }),
    exists: vi.fn(async () => true),
    writeFile: vi.fn(async () => {}),
    copyFile: vi.fn(async () => {}),
    deleteFile: vi.fn(async () => {}),
    createDir: vi.fn(async () => {}),
    removeDir: vi.fn(async () => {}),
  };
  return { fs: fs as unknown as FileSystem & AppService, opened, closed, discarded };
};

const envOf = (appService: AppService) =>
  ({ getAppService: async () => appService }) as unknown as EnvConfigType;

beforeEach(() => {
  useSettingsStore.setState({
    settings: {} as SystemSettings,
    setSettings: vi.fn(),
    saveSettings: vi.fn(async () => {}),
  });
  useCustomFontStore.setState({ fonts: [{ id: 'f1', name: 'Roboto', path: 'Roboto.ttf' }] });
  useCustomTextureStore.setState({
    textures: [{ id: 't1', name: 'Paper', path: 'Paper.png' }],
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('files are closed after they are read (#9135)', () => {
  const readers: Record<string, (fs: FileSystem & AppService) => Promise<unknown>> = {
    'importing a font': (fs) => importFont(fs, '/picked/Roboto.ttf'),
    'importing an image': (fs) => importImage(fs, '/picked/Paper.png'),
    'loading a font': (fs) => useCustomFontStore.getState().loadFont(envOf(fs), 'f1'),
    'loading an image': (fs) => useCustomTextureStore.getState().loadTexture(envOf(fs), 't1'),
    'migrating a font': (fs) => migrateLegacyFonts(envOf(fs)),
  };

  test.each(Object.keys(readers))('%s', async (name) => {
    const { fs, opened, closed } = createFs();
    await readers[name]!(fs);
    expect(opened).toHaveLength(1);
    expect(closed).toEqual(opened);
  });

  test.each(Object.keys(readers))('%s, when the read fails', async (name) => {
    const { fs, opened, closed } = createFs(true);
    await readers[name]!(fs).catch(() => {});
    expect(opened).toHaveLength(1);
    expect(closed).toEqual(opened);
  });
});

// A pick that can't be read in place is read from a copy in the cache.
describe('the temporary copy of a pick is deleted after the import (#9889)', () => {
  const imports: Record<string, (fs: FileSystem & AppService) => Promise<unknown>> = {
    'a font': (fs) => importFont(fs, '/picked/Roboto.ttf'),
    'a background image': (fs) => importImage(fs, '/picked/Paper.png'),
    'a dictionary': (fs) => importDictionaries(fs, [{ path: '/picked/a.mdx', name: 'a.mdx' }]),
  };

  test.each(Object.keys(imports))('%s', async (name) => {
    const { fs, opened, discarded } = createFs();
    await imports[name]!(fs);
    expect(opened).toHaveLength(1);
    expect(discarded).toEqual(opened);
  });

  test.each(['a font', 'a background image'])('%s that fails to read', async (name) => {
    const { fs, opened, discarded } = createFs(true);
    await expect(imports[name]!(fs)).rejects.toThrow('read failed');
    expect(opened).toHaveLength(1);
    expect(discarded).toEqual(opened);
  });
});

describe('dictionary files are closed after the import (#9135)', () => {
  const picked = (names: string[]) => names.map((name) => ({ path: `/picked/${name}`, name }));

  test.each([
    { kind: 'stardict', names: ['a.ifo', 'a.idx', 'a.dict', 'a.syn'] },
    { kind: 'mdict', names: ['a.mdx', 'a.mdd', 'a.css'] },
    { kind: 'dict', names: ['a.index', 'a.dict'] },
    { kind: 'slob', names: ['a.slob'] },
    { kind: 'bgl', names: ['a.bgl'] },
  ])('$kind', async ({ kind, names }) => {
    const { fs, opened, closed } = createFs();
    const { imported } = await importDictionaries(fs, picked(names));
    expect(imported[0]!.kind).toBe(kind);
    expect(opened).toHaveLength(names.length);
    expect([...closed].sort()).toEqual([...opened].sort());
  });

  test('a file copied straight from an Android pick', async () => {
    const { fs, opened, closed } = createFs();
    await importDictionaries(fs, [{ path: 'content://picked/a.mdx', name: 'a.mdx' }]);
    expect(opened).toHaveLength(1);
    expect(closed).toEqual(opened);
  });

  test('when storing one of them fails', async () => {
    const { fs, opened, closed } = createFs();
    vi.mocked(fs.writeFile).mockImplementation(async (path) => {
      if (path.endsWith('.mdd')) throw new Error('No space left on device');
    });
    await expect(importDictionaries(fs, picked(['a.mdx', 'a.mdd']))).rejects.toThrow(
      'No space left on device',
    );
    expect(opened).toHaveLength(2);
    expect(closed).toEqual(opened);
  });
});
