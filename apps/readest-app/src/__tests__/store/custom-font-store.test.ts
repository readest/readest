// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { unzipSync } from 'fflate';
import { afterEach, describe, test, expect, beforeEach, vi } from 'vitest';

vi.mock('@/services/sync/replicaPublish', () => ({
  publishReplicaDelete: vi.fn(),
  publishReplicaUpsert: vi.fn(),
}));
vi.mock('@/services/sync/replicaBinaryUpload', async () => {
  const actual = await vi.importActual<typeof import('@/services/sync/replicaBinaryUpload')>(
    '@/services/sync/replicaBinaryUpload',
  );
  return { ...actual, queueReplicaBinaryDelete: vi.fn() };
});
vi.mock('@/utils/misc', async () => {
  const actual = await vi.importActual<typeof import('@/utils/misc')>('@/utils/misc');
  return {
    ...actual,
    uniqueId: vi.fn(() => 'fresh-bundle-1'),
  };
});

import { useCustomFontStore, migrateLegacyFonts } from '@/store/customFontStore';
import { useSettingsStore } from '@/store/settingsStore';
import { FALLBACK_FONTS } from '@/services/constants';
import { CustomFont, mountCustomFont } from '@/styles/fonts';
import { ViewSettings } from '@/types/book';
import { SystemSettings } from '@/types/settings';
import { EnvConfigType } from '@/services/environment';
import type { AppService } from '@/types/system';
import { publishReplicaUpsert } from '@/services/sync/replicaPublish';
import { queueReplicaBinaryDelete } from '@/services/sync/replicaBinaryUpload';
import { computeFontContentId } from '@/services/fontService';
import { partialMD5 } from '@/utils/md5';

const mockPublishReplicaUpsert = vi.mocked(publishReplicaUpsert);

function makeFont(overrides: Partial<CustomFont> & { id: string; name: string }): CustomFont {
  return {
    path: `/fonts/${overrides.name}.ttf`,
    ...overrides,
  };
}

function createMockEnvConfig(): EnvConfigType {
  return {
    getAppService: vi.fn(),
  } as unknown as EnvConfigType;
}

beforeEach(() => {
  useCustomFontStore.setState({
    fonts: [],
    loading: false,
  });
  useSettingsStore.setState({
    settings: {} as SystemSettings,
  });
});

describe('customFontStore', () => {
  // ── setFonts ───────────────────────────────────────────────────
  describe('setFonts', () => {
    test('sets fonts array', () => {
      const fonts: CustomFont[] = [
        makeFont({ id: 'f1', name: 'Roboto', path: '/fonts/Roboto.ttf' }),
      ];
      useCustomFontStore.getState().setFonts(fonts);
      expect(useCustomFontStore.getState().fonts).toEqual(fonts);
    });

    test('overwrites existing fonts', () => {
      useCustomFontStore.getState().setFonts([makeFont({ id: 'a', name: 'A', path: '/a.ttf' })]);
      const newFonts = [makeFont({ id: 'b', name: 'B', path: '/b.ttf' })];
      useCustomFontStore.getState().setFonts(newFonts);
      expect(useCustomFontStore.getState().fonts).toHaveLength(1);
      expect(useCustomFontStore.getState().fonts[0]!.id).toBe('b');
    });
  });

  // ── addFont ────────────────────────────────────────────────────
  describe('addFont', () => {
    test('adds a new font from a path', () => {
      const font = useCustomFontStore.getState().addFont('/fonts/MyFont.ttf');
      expect(font).toBeDefined();
      expect(font.name).toBe('MyFont');
      expect(font.path).toBe('/fonts/MyFont.ttf');
      expect(useCustomFontStore.getState().fonts).toHaveLength(1);
    });

    test('sets downloadedAt on new font', () => {
      const before = Date.now();
      useCustomFontStore.getState().addFont('/fonts/Test.otf');
      const f = useCustomFontStore.getState().fonts[0]!;
      expect(f.downloadedAt).toBeGreaterThanOrEqual(before);
    });

    test('accepts options (family, style, weight, variable)', () => {
      const font = useCustomFontStore.getState().addFont('/fonts/Custom.woff2', {
        family: 'Custom Family',
        style: 'italic',
        weight: 700,
        variable: true,
      });
      expect(font.family).toBe('Custom Family');
      expect(font.style).toBe('italic');
      expect(font.weight).toBe(700);
      expect(font.variable).toBe(true);
    });

    test('returns existing font when adding duplicate path', () => {
      const first = useCustomFontStore.getState().addFont('/fonts/MyFont.ttf');
      const second = useCustomFontStore.getState().addFont('/fonts/MyFont.ttf');
      expect(second.id).toBe(first.id);
      expect(useCustomFontStore.getState().fonts).toHaveLength(1);
    });

    test('re-adding same font clears deletedAt', () => {
      useCustomFontStore.getState().addFont('/fonts/MyFont.ttf');
      useCustomFontStore.getState().removeFont(useCustomFontStore.getState().fonts[0]!.id);
      const deleted = useCustomFontStore.getState().fonts[0]!;
      expect(deleted.deletedAt).toBeDefined();

      useCustomFontStore.getState().addFont('/fonts/MyFont.ttf');
      const restored = useCustomFontStore.getState().fonts[0]!;
      expect(restored.deletedAt).toBeUndefined();
    });

    // ── weights that share one name (issue #7913) ──────────────────
    // In Chinese a font is listed under its family name alone, and some fonts
    // name every weight alike, so the name can't tell a family's files apart.

    const importSerif = (weight: number, style: CustomFont['style'] = 'normal', copy = 1) =>
      useCustomFontStore.getState().addFont(`bundle-${copy}/Serif-${weight}-${style}.otf`, {
        name: '思源宋体 CN',
        family: '思源宋体 CN',
        weight,
        style,
        contentId: `cid-${weight}-${style}-${copy}`,
      });

    test('importing the weights of a family keeps each of them', () => {
      const imported = [importSerif(300), importSerif(400), importSerif(700)];
      imported.push(importSerif(400, 'italic'));

      const { fonts } = useCustomFontStore.getState();
      expect(fonts.map((font) => `${font.weight} ${font.style}`)).toEqual([
        '300 normal',
        '400 normal',
        '700 normal',
        '400 italic',
      ]);
      expect(new Set(imported.map((font) => font.id)).size).toBe(4);
    });

    test('importing another file of a weight replaces that weight only', () => {
      importSerif(300);
      const bold = importSerif(700);

      expect(importSerif(700, 'normal', 2).id).toBe(bold.id);
      const { fonts } = useCustomFontStore.getState();
      expect(fonts.map((font) => font.path)).toEqual([
        'bundle-1/Serif-300-normal.otf',
        'bundle-2/Serif-700-normal.otf',
      ]);
    });

    test('importing a font again that was listed without its weight replaces it', () => {
      const { id } = useCustomFontStore.getState().addFont('Serif.otf', { name: '思源宋体 CN' });

      expect(importSerif(400).id).toBe(id);
      expect(useCustomFontStore.getState().fonts).toHaveLength(1);
    });

    // ── reincarnation on re-import (issue #4410) ───────────────────
    // Deleting a font writes a server-side tombstone. Under CRDT
    // remove-wins a plain re-upload can't revive it, so the next pull
    // re-applies the delete and the font silently disappears while
    // logged into cloud sync. Re-import must mint a reincarnation token.

    test('re-import after a local delete mints + publishes a reincarnation token', () => {
      useCustomFontStore.getState().addFont('/fonts/MyFont.ttf', { contentId: 'cid-1' });
      useCustomFontStore.getState().removeFont(useCustomFontStore.getState().fonts[0]!.id);
      mockPublishReplicaUpsert.mockClear();

      const revived = useCustomFontStore.getState().addFont('/fonts/MyFont.ttf', {
        contentId: 'cid-1',
      });

      expect(revived.deletedAt).toBeUndefined();
      expect(revived.reincarnation).toBeTruthy();
      expect(mockPublishReplicaUpsert).toHaveBeenCalledTimes(1);
      const call = mockPublishReplicaUpsert.mock.calls[0]!;
      expect(call[0]).toBe('font');
      expect(call[2]).toBe('cid-1');
      // 4th arg is the reincarnation token handed to publishReplicaUpsert.
      expect(call[3]).toBe(revived.reincarnation);
    });

    test('re-import of a still-live font with the same contentId mints a token (stale-local race)', () => {
      // Another device may have tombstoned the row while this device still
      // has the font live. Minting on live re-import lets the upsert win
      // remove-wins on every device's next pull. Mirrors dictionaryService.
      useCustomFontStore.getState().addFont('/fonts/MyFont.ttf', { contentId: 'cid-1' });
      expect(useCustomFontStore.getState().fonts[0]!.reincarnation).toBeUndefined();

      const reimported = useCustomFontStore.getState().addFont('/fonts/MyFont.ttf', {
        contentId: 'cid-1',
      });
      expect(reimported.deletedAt).toBeUndefined();
      expect(reimported.reincarnation).toBeTruthy();
    });

    test('re-import preserves an existing reincarnation token instead of churning a new one', () => {
      useCustomFontStore.getState().addFont('/fonts/MyFont.ttf', { contentId: 'cid-1' });
      useCustomFontStore.getState().removeFont(useCustomFontStore.getState().fonts[0]!.id);
      const firstToken = useCustomFontStore
        .getState()
        .addFont('/fonts/MyFont.ttf', { contentId: 'cid-1' }).reincarnation;
      expect(firstToken).toBeTruthy();

      const secondToken = useCustomFontStore
        .getState()
        .addFont('/fonts/MyFont.ttf', { contentId: 'cid-1' }).reincarnation;
      expect(secondToken).toBe(firstToken);
    });

    test('brand-new import does not mint a reincarnation token', () => {
      const fresh = useCustomFontStore.getState().addFont('/fonts/Brand-New.ttf', {
        contentId: 'cid-new',
      });
      expect(fresh.reincarnation).toBeUndefined();
    });

    // ── importing a font listed from another device (issue #9441) ──
    // A pulled font waits for its file under a random id, while an import is
    // keyed by the font's name, so only the contentId says they are the same.

    const cloudFont = (overrides: Partial<CustomFont> = {}) =>
      makeFont({
        id: 'bundle-1',
        name: 'Charis',
        path: 'bundle-1/Charis-Regular.ttf',
        bundleDir: 'bundle-1',
        contentId: 'cid-charis',
        unavailable: true,
        ...overrides,
      });
    const importCharis = () =>
      useCustomFontStore.getState().addFont('bundle-2/Charis-Regular.ttf', {
        name: 'Charis',
        bundleDir: 'bundle-2',
        contentId: 'cid-charis',
      });

    test('importing the file of a cloud-only font puts it on this device', () => {
      useCustomFontStore.getState().setFonts([cloudFont()]);

      const imported = importCharis();

      const { fonts } = useCustomFontStore.getState();
      expect(fonts).toHaveLength(1);
      expect(fonts[0]).toBe(imported);
      expect(imported.unavailable).toBeUndefined();
      expect(imported.path).toBe('bundle-2/Charis-Regular.ttf');
      expect(imported.bundleDir).toBe('bundle-2');
    });

    // Names are parsed in the UI language, so the same file can be named
    // differently on the device that shared it.
    test('importing the file of a listed font keeps it with the rest of its family', () => {
      const names = { name: '霞鹜文楷 常规', family: '霞鹜文楷' };
      useCustomFontStore.getState().setFonts([cloudFont(names)]);

      expect(importCharis()).toMatchObject({ id: 'bundle-1', ...names });
    });

    test('importing a font whose listed entry was deleted names it anew', () => {
      useCustomFontStore.getState().setFonts([cloudFont({ name: '霞鹜文楷', deletedAt: 1 })]);

      expect(importCharis().name).toBe('Charis');
    });

    test('importing over a cloud-only font that kept its local id clears the flag', () => {
      const { id } = importCharis();
      useCustomFontStore.getState().setFonts([cloudFont({ id })]);

      expect(importCharis().unavailable).toBeUndefined();
    });

    test('importing a font whose cloud-only entry was deleted mints a reincarnation token', () => {
      useCustomFontStore.getState().setFonts([cloudFont()]);
      useCustomFontStore.getState().removeFont('bundle-1');
      mockPublishReplicaUpsert.mockClear();

      const imported = importCharis();

      expect(imported.deletedAt).toBeUndefined();
      expect(imported.reincarnation).toBeTruthy();
      expect(mockPublishReplicaUpsert.mock.calls[0]![3]).toBe(imported.reincarnation);
    });
  });

  // ── removeFont ─────────────────────────────────────────────────
  describe('removeFont', () => {
    test('marks a font as deleted', () => {
      const font = useCustomFontStore.getState().addFont('/fonts/Test.ttf');
      const result = useCustomFontStore.getState().removeFont(font.id);
      expect(result).toBe(true);
      const removed = useCustomFontStore.getState().getFont(font.id);
      expect(removed?.deletedAt).toBeDefined();
    });

    test('returns false for non-existent id', () => {
      const result = useCustomFontStore.getState().removeFont('nonexistent');
      expect(result).toBe(false);
    });

    test('clears blobUrl and loaded state', () => {
      const font = useCustomFontStore.getState().addFont('/fonts/Test.ttf');
      useCustomFontStore.getState().updateFont(font.id, {
        blobUrl: 'blob:test',
        loaded: true,
      });
      useCustomFontStore.getState().removeFont(font.id);
      const removed = useCustomFontStore.getState().getFont(font.id);
      expect(removed?.blobUrl).toBeUndefined();
      expect(removed?.loaded).toBe(false);
    });

    test('queues deletion of the synced font file from the cloud', () => {
      const font = useCustomFontStore
        .getState()
        .addFont('bundle/Test.ttf', { contentId: 'font-hash', bundleDir: 'bundle' });
      useCustomFontStore.getState().removeFont(font.id);
      expect(vi.mocked(queueReplicaBinaryDelete)).toHaveBeenCalledWith(
        'font',
        expect.objectContaining({ id: font.id, contentId: 'font-hash' }),
      );
    });
  });

  // ── updateFont ─────────────────────────────────────────────────
  describe('updateFont', () => {
    test('updates fields on an existing font', () => {
      const font = useCustomFontStore.getState().addFont('/fonts/Test.woff');
      const result = useCustomFontStore.getState().updateFont(font.id, {
        loaded: true,
        blobUrl: 'blob:abc',
      });
      expect(result).toBe(true);
      const updated = useCustomFontStore.getState().getFont(font.id);
      expect(updated?.loaded).toBe(true);
      expect(updated?.blobUrl).toBe('blob:abc');
    });

    test('returns false for non-existent id', () => {
      const result = useCustomFontStore.getState().updateFont('missing', { loaded: true });
      expect(result).toBe(false);
    });
  });

  // ── getFont ────────────────────────────────────────────────────
  describe('getFont', () => {
    test('returns the font by id', () => {
      const font = useCustomFontStore.getState().addFont('/fonts/Lato.otf');
      const found = useCustomFontStore.getState().getFont(font.id);
      expect(found?.name).toBe('Lato');
    });

    test('returns undefined for unknown id', () => {
      expect(useCustomFontStore.getState().getFont('nope')).toBeUndefined();
    });
  });

  // ── getAllFonts ─────────────────────────────────────────────────
  describe('getAllFonts', () => {
    test('returns all fonts including deleted', () => {
      const f1 = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().addFont('/b.ttf');
      useCustomFontStore.getState().removeFont(f1.id);
      expect(useCustomFontStore.getState().getAllFonts()).toHaveLength(2);
    });
  });

  // ── getAvailableFonts ──────────────────────────────────────────
  describe('getAvailableFonts', () => {
    test('excludes deleted fonts', () => {
      const f1 = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().addFont('/b.ttf');
      useCustomFontStore.getState().removeFont(f1.id);
      const available = useCustomFontStore.getState().getAvailableFonts();
      expect(available).toHaveLength(1);
      expect(available[0]!.name).toBe('b');
    });

    test('returns empty array when all deleted', () => {
      const f1 = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().removeFont(f1.id);
      expect(useCustomFontStore.getState().getAvailableFonts()).toHaveLength(0);
    });
  });

  // ── clearAllFonts ──────────────────────────────────────────────
  describe('clearAllFonts', () => {
    test('removes all fonts', () => {
      useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().addFont('/b.ttf');
      useCustomFontStore.getState().clearAllFonts();
      expect(useCustomFontStore.getState().fonts).toHaveLength(0);
    });
  });

  // ── unloadFont ─────────────────────────────────────────────────
  describe('unloadFont', () => {
    test('clears loaded state and blobUrl', () => {
      const font = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().updateFont(font.id, {
        loaded: true,
        blobUrl: 'blob:test',
      });
      const result = useCustomFontStore.getState().unloadFont(font.id);
      expect(result).toBe(true);
      const f = useCustomFontStore.getState().getFont(font.id);
      expect(f?.loaded).toBe(false);
      expect(f?.blobUrl).toBeUndefined();
    });

    test('returns false for non-existent font', () => {
      const result = useCustomFontStore.getState().unloadFont('nope');
      expect(result).toBe(false);
    });
  });

  // ── unloadAllFonts ─────────────────────────────────────────────
  describe('unloadAllFonts', () => {
    test('unloads all fonts', () => {
      const f1 = useCustomFontStore.getState().addFont('/a.ttf');
      const f2 = useCustomFontStore.getState().addFont('/b.ttf');
      useCustomFontStore.getState().updateFont(f1.id, { loaded: true, blobUrl: 'blob:1' });
      useCustomFontStore.getState().updateFont(f2.id, { loaded: true, blobUrl: 'blob:2' });

      useCustomFontStore.getState().unloadAllFonts();

      for (const f of useCustomFontStore.getState().getAllFonts()) {
        expect(f.loaded).toBe(false);
        expect(f.blobUrl).toBeUndefined();
      }
    });
  });

  // ── getFontFamilies ────────────────────────────────────────────
  describe('getFontFamilies', () => {
    test('returns unique sorted families from loaded fonts', () => {
      const f1 = useCustomFontStore.getState().addFont('/fonts/Roboto.ttf', {
        family: 'Roboto',
      });
      const f2 = useCustomFontStore.getState().addFont('/fonts/Lato.ttf', {
        family: 'Lato',
      });
      const f3 = useCustomFontStore.getState().addFont('/fonts/RobotoBold.ttf', {
        name: 'RobotoBold',
        family: 'Roboto',
      });
      useCustomFontStore.getState().updateFont(f1.id, { loaded: true });
      useCustomFontStore.getState().updateFont(f2.id, { loaded: true });
      useCustomFontStore.getState().updateFont(f3.id, { loaded: true });

      const families = useCustomFontStore.getState().getFontFamilies();
      expect(families).toEqual(['Lato', 'Roboto']);
    });

    test('lists a font before a book loads it, but not one that is missing or broken', () => {
      const { addFont, updateFont } = useCustomFontStore.getState();
      addFont('/fonts/Unread.ttf', { family: 'Unread' });
      updateFont(addFont('/fonts/Bad.ttf', { family: 'Bad' }).id, { error: 'fail' });
      updateFont(addFont('/fonts/Cloud.ttf', { family: 'Cloud' }).id, { unavailable: true });

      expect(useCustomFontStore.getState().getFontFamilies()).toEqual(['Unread']);
    });

    test('falls back to name when family is not set', () => {
      const font = useCustomFontStore.getState().addFont('/fonts/NoFamily.ttf');
      useCustomFontStore.getState().updateFont(font.id, { loaded: true });
      const families = useCustomFontStore.getState().getFontFamilies();
      expect(families).toEqual(['NoFamily']);
    });
  });

  // ── getLoadedFonts / isFontLoaded ──────────────────────────────
  describe('getLoadedFonts', () => {
    test('returns only loaded non-deleted fonts', () => {
      const f1 = useCustomFontStore.getState().addFont('/a.ttf');
      const f2 = useCustomFontStore.getState().addFont('/b.ttf');
      useCustomFontStore.getState().updateFont(f1.id, { loaded: true });
      useCustomFontStore.getState().updateFont(f2.id, { loaded: false });
      const loaded = useCustomFontStore.getState().getLoadedFonts();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]!.id).toBe(f1.id);
    });

    test('excludes fonts with errors', () => {
      const f1 = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().updateFont(f1.id, { loaded: true, error: 'fail' });
      expect(useCustomFontStore.getState().getLoadedFonts()).toHaveLength(0);
    });
  });

  describe('isFontLoaded', () => {
    test('returns true for loaded font without error', () => {
      const font = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().updateFont(font.id, { loaded: true });
      expect(useCustomFontStore.getState().isFontLoaded(font.id)).toBe(true);
    });

    test('returns false for deleted font', () => {
      const font = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().updateFont(font.id, { loaded: true });
      useCustomFontStore.getState().removeFont(font.id);
      expect(useCustomFontStore.getState().isFontLoaded(font.id)).toBe(false);
    });

    test('returns false for font with error', () => {
      const font = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().updateFont(font.id, { loaded: true, error: 'err' });
      expect(useCustomFontStore.getState().isFontLoaded(font.id)).toBe(false);
    });

    test('returns false for unknown font', () => {
      expect(useCustomFontStore.getState().isFontLoaded('nope')).toBe(false);
    });
  });

  // ── loadFont ───────────────────────────────────────────────────
  describe('loadFont', () => {
    test('throws for non-existent font', async () => {
      const envConfig = createMockEnvConfig();
      await expect(
        useCustomFontStore.getState().loadFont(envConfig, 'nonexistent'),
      ).rejects.toThrow('not found');
    });

    test('throws for deleted font', async () => {
      const font = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().removeFont(font.id);
      const envConfig = createMockEnvConfig();
      await expect(useCustomFontStore.getState().loadFont(envConfig, font.id)).rejects.toThrow(
        'deleted',
      );
    });

    test('returns immediately if already loaded', async () => {
      const font = useCustomFontStore.getState().addFont('/a.ttf');
      useCustomFontStore.getState().updateFont(font.id, {
        loaded: true,
        blobUrl: 'blob:existing',
      });
      const envConfig = createMockEnvConfig();
      const result = await useCustomFontStore.getState().loadFont(envConfig, font.id);
      expect(result.blobUrl).toBe('blob:existing');
      expect(envConfig.getAppService).not.toHaveBeenCalled();
    });
  });

  describe('loadAllFonts', () => {
    test('skips cloud-only fonts that have not been downloaded', async () => {
      useCustomFontStore
        .getState()
        .setFonts([
          makeFont({ id: 'local', name: 'Local', path: 'local/Local.ttf' }),
          makeFont({ id: 'cloud', name: 'Cloud', path: 'cloud/Cloud.ttf', unavailable: true }),
        ]);
      const openFile = vi.fn().mockRejectedValue(new Error('read failed'));
      const envConfig = {
        getAppService: vi.fn().mockResolvedValue({ openFile }),
      } as unknown as EnvConfigType;

      await useCustomFontStore.getState().loadAllFonts(envConfig);

      expect(openFile).toHaveBeenCalledTimes(1);
      expect(openFile).toHaveBeenCalledWith('local/Local.ttf', 'Fonts');
    });
  });

  describe('loadCustomFonts and loadUsedFonts', () => {
    const families = ['Serif', 'Sans', 'Mono', 'CJK', 'Fallback', 'Book Css', 'My Css', 'Unused'];
    const globalViewSettings = {
      serifFont: 'Serif',
      sansSerifFont: 'Sans',
      monospaceFont: 'Mono',
      defaultCJKFont: 'CJK',
      fallbackFonts: ['Fallback'],
      userStylesheet: 'p { font-family: "my css" }',
    } as ViewSettings;
    const read: string[] = [];
    const openFile = vi.fn(async (path: string) => {
      read.push(path.replace('.ttf', ''));
      return new File(['font'], path);
    });
    const envConfig = {
      getAppService: async () => ({ openFile }),
    } as unknown as EnvConfigType;
    const open = async (platform: string) => {
      vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', platform);
      const customFonts = families.map((name) => makeFont({ id: name, name, path: `${name}.ttf` }));
      useSettingsStore.setState({
        settings: { customFonts, globalViewSettings } as SystemSettings,
      });
      await useCustomFontStore.getState().loadCustomFonts(envConfig);
    };
    const createChapter = () => {
      const doc = document.implementation.createHTMLDocument();
      doc.body.innerHTML = '<p style="font-family: \'Book Css\', serif">Text</p>';
      return doc;
    };

    beforeEach(() => {
      read.length = 0;
      openFile.mockClear();
      useCustomFontStore.setState({ folderFonts: {}, loadedFolderFonts: [] });
      document.head.replaceChildren();
    });
    afterEach(() => vi.unstubAllEnvs());

    test('the app reads the imported fonts that the settings use', async () => {
      await open('tauri');
      expect(read).toEqual(['Serif', 'Sans', 'Mono', 'CJK', 'Fallback', 'My Css']);
      expect(useCustomFontStore.getState().getFontFamilies()).toHaveLength(families.length);
      expect(document.getElementById('custom-font-Serif')).not.toBeNull();
      expect(document.getElementById('custom-font-Unused')).toBeNull();
    });

    test('the app reads a font once a chapter names it, and only once', async () => {
      await open('tauri');
      read.length = 0;
      const { loadUsedFonts } = useCustomFontStore.getState();
      // The paginator loads several chapters at once.
      const load = () => loadUsedFonts(envConfig, globalViewSettings, createChapter());
      await Promise.all([load(), load()]);
      await load();
      expect(read).toEqual(['Book Css']);
      expect(useCustomFontStore.getState().isFontLoaded('Book Css')).toBe(true);
    });

    test.each([
      ['a style sheet that another one imports', '@import', ''],
      ['a font element', '', '<font face="book css">Text</font>'],
      ['an SVG', '', '<svg><text font-family="Book Css">Text</text></svg>'],
      ['a variable', ':root { --body: "Book Css" } p { font-family: var(--body) }', ''],
      [
        'an inline variable',
        'p { font-family: var(--body) }',
        '<div style="--body: \'Book Css\'"><p>Text</p></div>',
      ],
      ['a font shorthand', '@media all { p { font: 1em "Book Css", serif } }', ''],
    ])('the app reads a font that %s names', async (_place, css, body) => {
      await open('tauri');
      read.length = 0;
      const doc = document.implementation.createHTMLDocument();
      doc.body.innerHTML = body;
      const readSheet = (text: string) => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(text);
        return sheet;
      };
      const imported = { styleSheet: readSheet('p { font-family: "Book Css" }') };
      const sheet = css === '@import' ? { cssRules: [imported] } : readSheet(css);
      Object.defineProperty(doc, 'styleSheets', { value: [sheet] });
      await useCustomFontStore.getState().loadUsedFonts(envConfig, globalViewSettings, doc);
      expect(read).toEqual(['Book Css']);
    });

    // CSS doesn't tell the case of a family name apart.
    test.each([
      FALLBACK_FONTS[0]!,
      FALLBACK_FONTS[0]!.toLowerCase(),
    ])('the app reads an imported font that every font list ends with: %s', async (name) => {
      families.push(name);
      await open('tauri');
      families.pop();
      expect(read).toContain(name);
    });

    test('whoever asks for a font that is being read gets it too', async () => {
      await open('tauri');
      read.length = 0;
      const { loadUsedFonts, loadFont, isFontLoaded } = useCustomFontStore.getState();
      const first = loadUsedFonts(envConfig, globalViewSettings, createChapter());
      // Such as a footnote opened meanwhile, or a download that has just ended.
      await loadUsedFonts(envConfig, globalViewSettings, createChapter());
      expect(isFontLoaded('Book Css')).toBe(true);
      await first;
      await Promise.all([loadFont(envConfig, 'Unused'), loadFont(envConfig, 'Unused')]);
      expect(read).toEqual(['Book Css', 'Unused']);
    });

    test('a font that cannot be read is not tried again for every chapter', async () => {
      openFile.mockRejectedValueOnce(new Error('read failed'));
      await open('tauri');
      const { loadUsedFonts, getFontFamilies } = useCustomFontStore.getState();
      expect(getFontFamilies()).not.toContain('Serif');
      openFile.mockClear();
      await loadUsedFonts(envConfig, globalViewSettings);
      expect(openFile).not.toHaveBeenCalled();

      // It is when the fonts are set up again, such as after a sync.
      await open('tauri');
      expect(getFontFamilies()).toContain('Serif');
    });

    test('the web app, whose lists have no previews, reads them all', async () => {
      await open('web');
      expect(read).toEqual(families);
    });
  });

  // ── saveCustomFonts ────────────────────────────────────────────
  describe('saveCustomFonts', () => {
    test('saves fonts to settings store (strips blobUrl/loaded/error)', async () => {
      useCustomFontStore.getState().addFont('/fonts/Test.ttf');
      const font = useCustomFontStore.getState().fonts[0]!;
      useCustomFontStore.getState().updateFont(font.id, {
        loaded: true,
        blobUrl: 'blob:test',
      });

      const mockSetSettings = vi.fn();
      const mockSaveSettings = vi.fn();
      useSettingsStore.setState({
        settings: {} as SystemSettings,
        setSettings: mockSetSettings,
        saveSettings: mockSaveSettings,
      });

      const envConfig = createMockEnvConfig();
      await useCustomFontStore.getState().saveCustomFonts(envConfig);

      expect(mockSetSettings).toHaveBeenCalledTimes(1);
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);

      const savedSettings = mockSetSettings.mock.calls[0]![0] as SystemSettings;
      const savedFonts = savedSettings.customFonts;
      expect(savedFonts).toBeDefined();
      expect(savedFonts).toHaveLength(1);
      expect(savedFonts![0]).not.toHaveProperty('blobUrl');
      expect(savedFonts![0]).not.toHaveProperty('loaded');
      expect(savedFonts![0]).not.toHaveProperty('error');
    });
  });

  describe('migrateLegacyFonts', () => {
    interface FakeAppService {
      exists: ReturnType<typeof vi.fn>;
      openFile: ReturnType<typeof vi.fn>;
      createDir: ReturnType<typeof vi.fn>;
      copyFile: ReturnType<typeof vi.fn>;
      deleteFile: ReturnType<typeof vi.fn>;
    }
    const buildEnv = (svc: FakeAppService): EnvConfigType =>
      ({ getAppService: vi.fn(async () => svc) }) as unknown as EnvConfigType;

    const fakeService = (): FakeAppService => ({
      exists: vi.fn(async () => true),
      openFile: vi.fn(async () => new File([new Uint8Array(1024)], 'Roboto.ttf')),
      createDir: vi.fn(async () => undefined),
      copyFile: vi.fn(async () => undefined),
      deleteFile: vi.fn(async () => undefined),
    });

    beforeEach(() => {
      mockPublishReplicaUpsert.mockClear();
      useSettingsStore.setState({
        settings: {} as SystemSettings,
        setSettings: vi.fn(),
        saveSettings: vi.fn().mockResolvedValue(undefined),
      });
    });

    test('matches the original font content ID and closes the source before copying it', async () => {
      const epub = await readFile(resolve(__dirname, '../fixtures/data/sample-table-layout.epub'));
      const path = 'OEBPS/Fonts/pronunciation.ttf';
      const bytes = unzipSync(epub, { filter: ({ name }) => name === path })[path]!;
      const closed = vi.fn();
      const font = Object.assign(new File([bytes], 'pronunciation.ttf'), {
        close: () => setImmediate().then(closed),
      });
      const expected = computeFontContentId(await partialMD5(font), font.size, font.name);
      useCustomFontStore.setState({
        fonts: [{ id: 'legacy-1', name: 'Source Han Sans', path: font.name }],
        loading: false,
      });
      const svc = fakeService();
      svc.openFile.mockResolvedValueOnce(font);
      await migrateLegacyFonts(buildEnv(svc));

      const after = useCustomFontStore.getState().fonts.find((f) => f.id === 'legacy-1')!;
      expect(after.contentId).toBe(expected);
      expect(after.bundleDir).toBe('fresh-bundle-1');
      expect(after.path).toBe(`fresh-bundle-1/${font.name}`);
      expect(after.byteSize).toBe(font.size);
      expect(closed).toHaveBeenCalledBefore(svc.copyFile);
      expect(svc.copyFile).toHaveBeenCalledWith(font.name, 'Fonts', after.path, 'Fonts');
      expect(svc.deleteFile).toHaveBeenCalledWith(font.name, 'Fonts');
    });

    test('publishes each migrated font (replica upsert)', async () => {
      useCustomFontStore.setState({
        fonts: [{ id: 'legacy-2', name: 'Inter', path: 'Inter.ttf' }],
        loading: false,
      });
      await migrateLegacyFonts(buildEnv(fakeService()));
      expect(mockPublishReplicaUpsert).toHaveBeenCalledOnce();
      expect(mockPublishReplicaUpsert.mock.calls[0]![0]).toBe('font');
    });

    test('skips fonts that already have a contentId (idempotent)', async () => {
      useCustomFontStore.setState({
        fonts: [
          {
            id: 'already-migrated',
            name: 'Inter',
            path: 'b/Inter.ttf',
            contentId: 'pre-existing',
            bundleDir: 'b',
          },
        ],
        loading: false,
      });
      const svc = fakeService();
      await migrateLegacyFonts(buildEnv(svc));
      expect(svc.copyFile).not.toHaveBeenCalled();
      expect(svc.deleteFile).not.toHaveBeenCalled();
      expect(mockPublishReplicaUpsert).not.toHaveBeenCalled();
    });

    test('skips fonts whose on-disk file is missing (re-flags via loadCustomFonts later)', async () => {
      useCustomFontStore.setState({
        fonts: [{ id: 'gone', name: 'Lost', path: 'Lost.ttf' }],
        loading: false,
      });
      const svc = fakeService();
      svc.exists.mockResolvedValueOnce(false);
      await migrateLegacyFonts(buildEnv(svc));
      const after = useCustomFontStore.getState().fonts.find((f) => f.id === 'gone')!;
      expect(after.contentId).toBeUndefined();
      expect(svc.copyFile).not.toHaveBeenCalled();
    });

    test('skips deleted fonts', async () => {
      useCustomFontStore.setState({
        fonts: [{ id: 'tombstoned', name: 'X', path: 'X.ttf', deletedAt: 100 }],
        loading: false,
      });
      const svc = fakeService();
      await migrateLegacyFonts(buildEnv(svc));
      expect(svc.copyFile).not.toHaveBeenCalled();
    });

    test('per-font failure is isolated; other fonts still migrate', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      useCustomFontStore.setState({
        fonts: [
          { id: 'a', name: 'A', path: 'A.ttf' },
          { id: 'b', name: 'B', path: 'B.ttf' },
        ],
        loading: false,
      });
      const svc = fakeService();
      svc.copyFile.mockRejectedValueOnce(new Error('disk full'));
      await migrateLegacyFonts(buildEnv(svc));
      const fonts = useCustomFontStore.getState().fonts;
      const aFont = fonts.find((f) => f.id === 'a')!;
      const bFont = fonts.find((f) => f.id === 'b')!;
      expect(aFont.contentId).toBeUndefined();
      expect(bFont.contentId).toBeDefined();
    });
  });
});

describe('fonts that no book uses any more (#9870)', () => {
  const folder = '/home/me/Fonts';
  const store = useCustomFontStore.getState;
  const loadedNames = () =>
    store()
      .getLoadedFonts()
      .map((font) => font.name);
  const mounted = () => Array.from(document.head.children, ({ id }) => id);
  const letters = ['A', 'B', 'C', 'D', 'E'];
  let run = 0;
  let openBooks: Record<string, ViewSettings>;
  const openFile = vi.fn(async (path: string) => new File(['font'], path));
  const appService = { openFile } as unknown as AppService;
  const envConfig = { getAppService: async () => appService } as unknown as EnvConfigType;
  /** What FoliateViewer does when a book opens or its settings change. */
  const pick = async (serifFont: string, book = 'book', ...chapters: Document[]) => {
    const viewSettings = { serifFont } as ViewSettings;
    // The open chapters also have the styles of Readest, which name the fonts in use.
    for (const chapter of chapters) {
      chapter.head.innerHTML = `<style>html { --serif: "${serifFont}", serif; }</style>`;
    }
    openBooks[book] = viewSettings;
    await Promise.all([
      store().loadFolderFonts(appService, [serifFont]),
      store().loadUsedFonts(envConfig, viewSettings, ...chapters),
    ]);
    store().letGoOfUnusedFonts(...Object.values(openBooks));
  };
  const createChapter = (style: string) => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = `<p style="${style}">Text</p>`;
    return doc;
  };

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
    vi.restoreAllMocks();
    openFile.mockClear();
    // The store remembers the fonts used last, so each test has its own.
    run++;
    const make = (name: string, path: string) => makeFont({ id: `${name}-${run}`, name, path });
    useCustomFontStore.setState({
      fonts: letters.map((name) => make(`Imported ${name}`, `Imported ${name}.ttf`)),
      folderFonts: { [folder]: letters.map((name) => make(name, `${folder}/${name}.ttf`)) },
      loadedFolderFonts: [],
    });
    openBooks = {};
    useSettingsStore.setState({
      settings: { fontFolders: [folder], globalViewSettings: {} } as SystemSettings,
    });
    document.head.replaceChildren();
  });
  afterEach(() => vi.unstubAllEnvs());

  test.each([
    ['A', 'B', 'C', 'D', 'E'],
    ['Imported A', 'Imported B', 'Imported C', 'Imported D', 'Imported E'],
    ['A', 'Imported B', 'C', 'Imported D', 'Serif'],
  ])('keeps the three fonts used before the last: %s, %s, %s, %s, %s', async (...names) => {
    const [first, second, third, fourth, fifth] = names;
    const chapter = createChapter('');
    for (const name of [first, second, third, fourth]) await pick(name, 'book', chapter);
    expect(loadedNames().sort()).toEqual([first, second, third, fourth].sort());
    const font = store()
      .getLoadedFonts()
      .find(({ name }) => name === first)!;
    mountCustomFont(document, font);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');

    await pick(fifth);
    const loaded = [second, third, fourth, fifth].filter((name) => name !== 'Serif');
    expect(loadedNames().sort()).toEqual(loaded.sort());
    expect(revoke.mock.calls).toEqual([[font.blobUrl]]);
    expect(mounted()).not.toContain(`custom-font-${font.id}`);

    // Going back and forth between them reads no file again.
    openFile.mockClear();
    for (const name of [second, fourth, second, third]) await pick(name);
    expect(openFile).not.toHaveBeenCalled();
    await pick(first);
    expect(loadedNames()).toContain(first);
  });

  test.each([
    ['A', 'B'],
    ['Imported A', 'Imported B'],
  ])('lets go of %s when it is still being read as %s is picked', async (first, second) => {
    let finish: (() => void) | undefined;
    openFile.mockImplementationOnce(
      (path) => new Promise((resolve) => (finish = () => resolve(new File(['font'], path)))),
    );
    const slow = pick(first);
    await vi.waitFor(() => expect(finish).toBeDefined());
    await pick(second);
    finish!();
    await slow;
    expect(loadedNames()).toEqual([second]);
  });

  test.each(['A', 'Imported A'])('keeps %s for another open book and for the app', async (name) => {
    const others = ['B', 'C', 'D', 'E', 'Serif'];
    await pick(name);
    await pick(name, 'other');
    for (const other of others) await pick(other);
    expect(loadedNames().sort()).toEqual([name, 'C', 'D', 'E'].sort());

    const { settings } = useSettingsStore.getState();
    const globalViewSettings = { serifFont: name } as ViewSettings;
    useSettingsStore.setState({ settings: { ...settings, globalViewSettings } });
    for (const other of others) await pick(other, 'other');
    expect(loadedNames().sort()).toEqual([name, 'C', 'D', 'E'].sort());
  });

  test('keeps an imported font that a chapter names or a book has got', async () => {
    await pick('Serif', 'book', createChapter("font-family: 'Imported A'"));
    // foliate-js holds on to the URL for the chapters to come.
    await store().loadFont(envConfig, `Imported B-${run}`, true);
    for (const name of ['A', 'B', 'C', 'D', 'E']) await pick(name);
    expect(loadedNames().sort()).toEqual(['B', 'C', 'D', 'E', 'Imported A', 'Imported B']);
  });

  test('keeps every imported font on the web, whose font lists show them', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
    await store().loadAllFonts(envConfig);
    await pick('Imported A');
    await pick('Serif');
    expect(loadedNames()).toEqual(letters.map((name) => `Imported ${name}`));
  });
});

describe('font folders', () => {
  const folder = '/home/me/Fonts';
  const sans = '../../packages/foliate-js/vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf';
  const store = useCustomFontStore.getState;
  const listed = (path = folder) => store().folderFonts[path]?.map((font) => font.path);

  const createFolderService = (files: Record<string, string[] | Error>) => {
    const sizes: Record<string, number> = {};
    const links: Record<string, string> = {};
    const openFile = vi.fn(
      async (path: string) => new File([await readFile(sans)], path.split('/').pop()!),
    );
    const appService = {
      allowPathsInScopes: vi.fn(async () => {}),
      readDirectory: vi.fn(async (path: string) => {
        const names = files[path];
        if (!Array.isArray(names)) throw names ?? new Error('missing');
        return names.map((name) => ({ path: name, size: sizes[name] ?? 1, target: links[name] }));
      }),
      isDirectory: vi.fn(async (path: string) => path !== '/Volumes/Unplugged'),
      openFile,
    } as unknown as AppService;
    return { appService, openFile, sizes, links };
  };

  const scan = (appService: AppService, folders: string[]) => {
    useSettingsStore.setState({ settings: { fontFolders: folders } as SystemSettings });
    return store().scanFontFolders(appService, folders);
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    useCustomFontStore.setState({ folderFonts: {}, loadedFolderFonts: [] });
    document.head.replaceChildren();
  });

  test('lists the fonts of a folder without loading or taking over their files', async () => {
    const { appService } = createFolderService({ [folder]: ['Liberation/Sans.ttf'] });
    await scan(appService, [folder]);

    expect(store().getFontFamilies()).toEqual(['Liberation Sans']);
    // No book uses it yet, and only imported fonts are saved, synced and deleted.
    expect(document.head.textContent).not.toContain('@font-face');
    expect(store().getLoadedFonts()).toEqual([]);
    expect(store().getAllFonts()).toEqual([]);
  });

  test('loads a family once a book uses it', async () => {
    const { appService, openFile } = createFolderService({ [folder]: ['A.ttf', 'B.ttf'] });
    await scan(appService, [folder]);
    openFile.mockClear();

    await store().loadFolderFonts(appService, ['Bitter']);
    expect(openFile).not.toHaveBeenCalled();

    // Two panes of a book ask at the same time.
    await Promise.all([
      store().loadFolderFonts(appService, ['Bitter', 'Liberation Sans']),
      store().loadFolderFonts(appService, ['Liberation Sans']),
    ]);
    expect(openFile).toHaveBeenCalledTimes(2);
    const loaded = store().getLoadedFonts();
    expect(loaded.map((font) => font.path)).toEqual([folder + '/A.ttf', folder + '/B.ttf']);
    // WebKit loads a file's own URL as a font only once, and each chapter is a
    // document of its own.
    expect(loaded.every((font) => font.blobUrl?.startsWith('blob:'))).toBe(true);

    await store().loadFolderFonts(appService, ['Liberation Sans']);
    expect(openFile).toHaveBeenCalledTimes(2);
  });

  test('does not load a font twice while a slower one of its family is read', async () => {
    const { appService, openFile } = createFolderService({ [folder]: ['A.ttf', 'B.ttf'] });
    await scan(appService, [folder]);
    openFile.mockClear();
    let finish!: (file: File) => void;
    openFile.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const loading = store().loadFolderFonts(appService, ['Liberation Sans']);
    await new Promise((resolve) => setTimeout(resolve, 20));

    await store().loadFolderFonts(appService, ['Liberation Sans']);
    finish(new File([await readFile(sans)], 'A.ttf'));
    await loading;
    expect(openFile).toHaveBeenCalledTimes(2);
    expect(store().getLoadedFonts()).toHaveLength(2);
  });

  test('keeps the other weights when one file cannot be read', async () => {
    const { appService, openFile } = createFolderService({ [folder]: ['A.ttf', 'B.ttf'] });
    await scan(appService, [folder]);
    openFile.mockRejectedValueOnce(new Error('gone'));
    await store().loadFolderFonts(appService, ['Liberation Sans']);
    expect(store().getLoadedFonts()).toHaveLength(1);

    // The next scan lists the file anew, which has the open books ask again.
    const before = store().folderFonts;
    await scan(appService, [folder]);
    expect(store().folderFonts).not.toBe(before);
    await store().loadFolderFonts(appService, ['Liberation Sans']);
    expect(store().getLoadedFonts()).toHaveLength(2);
  });

  test('reads a loaded font again once its file has changed', async () => {
    const { appService, sizes } = createFolderService({ [folder]: ['A.ttf', 'B.ttf'] });
    await scan(appService, [folder]);
    await store().loadFolderFonts(appService, ['Liberation Sans']);
    const [a, b] = store().getLoadedFonts();
    const revoke = vi.spyOn(URL, 'revokeObjectURL');

    sizes['A.ttf'] = 2;
    await scan(appService, [folder]);
    expect(store().getLoadedFonts()).toEqual([b]);
    expect(revoke.mock.calls).toEqual([[a!.blobUrl]]);

    await store().loadFolderFonts(appService, ['Liberation Sans']);
    expect(store().getLoadedFonts()).toEqual([b, expect.objectContaining({ byteSize: 2 })]);
  });

  test('drops a file that was replaced while it was loading', async () => {
    const { appService, openFile, sizes } = createFolderService({ [folder]: ['A.ttf'] });
    await scan(appService, [folder]);
    let finish!: (file: File) => void;
    openFile.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const loading = store().loadFolderFonts(appService, ['Liberation Sans']);
    sizes['A.ttf'] = 2;
    await scan(appService, [folder]);
    finish(new File([await readFile(sans)], 'A.ttf'));
    await loading;
    expect(store().getLoadedFonts()).toEqual([]);
    expect(document.head.textContent).not.toContain('@font-face');
  });

  test('reads a font that two folders list only once', async () => {
    const { appService, openFile } = createFolderService({
      [folder]: ['Sub/A.ttf'],
      [folder + '/Sub']: ['A.ttf'],
    });
    await scan(appService, [folder, folder + '/Sub']);
    openFile.mockClear();
    await store().loadFolderFonts(appService, ['Liberation Sans']);
    expect(openFile).toHaveBeenCalledOnce();
    expect(store().getLoadedFonts()).toHaveLength(1);

    // It stays while one of them still lists it.
    await scan(appService, [folder]);
    expect(store().getLoadedFonts()).toHaveLength(1);
  });

  test('keeps a book in its font while the drive is unplugged', async () => {
    const drive = '/Volumes/Unplugged';
    const files: Record<string, string[]> = { [drive]: ['A.ttf'], [folder]: ['B.ttf'] };
    const { appService } = createFolderService(files);
    await scan(appService, [drive, folder]);
    await store().loadFolderFonts(appService, ['Liberation Sans']);
    const loaded = store().getLoadedFonts();

    files[drive] = [];
    await scan(appService, [drive, folder]);
    expect(store().folderFonts[drive]).toBeNull();
    expect(store().getLoadedFonts()).toEqual(loaded);

    await scan(appService, [folder]);
    expect(store().getLoadedFonts()).toEqual(loaded.filter((font) => font.path.startsWith(folder)));
  });

  test('skips hidden files and folders and files that are not fonts', async () => {
    // The JS fallback of readDirectory ignores the extension filter.
    const { appService } = createFolderService({
      [folder]: ['._Sans.ttf', '.sync/Sans.ttf', 'OFL.txt', 'Sans.TTF'],
    });
    await scan(appService, [folder]);
    expect(listed()).toEqual([folder + '/Sans.TTF']);
  });

  // GNU Stow and Nix home-manager fill a folder with links (#9869).
  test('reads a linked font from the file the link leads to', async () => {
    const { appService, openFile, links } = createFolderService({
      [folder]: ['Sans.ttf', '.hidden/Sans.ttf', 'Own.ttf'],
    });
    links['Sans.ttf'] = '/home/me/.dotfiles/Sans.ttf';
    links['.hidden/Sans.ttf'] = '/nix/store/Sans.ttf';
    await scan(appService, [folder]);

    expect(appService.readDirectory).toHaveBeenCalledWith(folder, 'None', expect.any(Array), true);
    const paths = ['/home/me/.dotfiles/Sans.ttf', folder + '/Own.ttf'];
    expect(listed()).toEqual(paths);
    expect(openFile.mock.calls.map(([path]) => path)).toEqual(paths);

    // An update that links to another file is another font.
    links['Sans.ttf'] = '/home/me/.dotfiles/new/Sans.ttf';
    await scan(appService, [folder]);
    expect(listed()).toEqual(['/home/me/.dotfiles/new/Sans.ttf', folder + '/Own.ttf']);
  });

  test('lists a font once when several links lead to it', async () => {
    const { appService, openFile, links } = createFolderService({
      [folder]: ['a/Sans.ttf', 'b/Sans.ttf', 'Own.ttf', 'Alias.ttf'],
    });
    links['a/Sans.ttf'] = links['b/Sans.ttf'] = '/nix/store/Sans.ttf';
    links['Alias.ttf'] = folder + '/Own.ttf';
    await scan(appService, [folder]);

    expect(listed()).toEqual(['/nix/store/Sans.ttf', folder + '/Own.ttf']);
    expect(openFile).toHaveBeenCalledTimes(2);
  });

  test('lists two fonts whose short ids are the same', async () => {
    const { appService } = createFolderService({ '/fonts': ['Font3907.ttf', 'Font9687.ttf'] });
    await scan(appService, ['/fonts']);
    expect(listed('/fonts')).toEqual(['/fonts/Font3907.ttf', '/fonts/Font9687.ttf']);
  });

  test('marks a folder it cannot read and still lists the others', async () => {
    const { appService } = createFolderService({
      [folder]: ['Sans.ttf'],
      '/Empty': [],
      '/Denied': new Error('forbidden path'),
      // The native scan finds nothing in a folder that isn't there.
      '/Volumes/Unplugged': [],
    });
    await scan(appService, ['/Volumes/Unplugged', '/Denied', '/Empty', folder]);
    expect(store().folderFonts).toMatchObject({
      '/Volumes/Unplugged': null,
      '/Denied': null,
      '/Empty': [],
    });
    expect(listed()).toHaveLength(1);
  });

  test('reads only new files on a rescan, and follows deleted files', async () => {
    const files: Record<string, string[]> = { [folder]: ['A.ttf'] };
    const { appService, openFile } = createFolderService(files);
    await scan(appService, [folder]);
    const before = store().folderFonts;
    await scan(appService, [folder]);
    expect(store().folderFonts).toBe(before);

    files[folder] = ['A.ttf', 'B.ttf'];
    await scan(appService, [folder]);
    expect(openFile.mock.calls.map(([path]) => path)).toEqual([
      folder + '/A.ttf',
      folder + '/B.ttf',
    ]);
    // Each grant rewrites the saved scopes: once a session is enough (#5494).
    expect(appService.allowPathsInScopes).toHaveBeenCalledTimes(1);

    files[folder] = ['B.ttf'];
    await scan(appService, [folder]);
    expect(listed()).toEqual([folder + '/B.ttf']);
  });

  test('stops using the fonts of a removed folder', async () => {
    // The path of the folder that stays begins the path of the one that goes.
    const kept = '/home/me/Font';
    const { appService } = createFolderService({ [folder]: ['A.ttf'], [kept]: ['B.ttf'] });
    await scan(appService, [folder, kept]);
    await store().loadFolderFonts(appService, ['Liberation Sans']);
    const { blobUrl } = store().loadedFolderFonts.find((font) => font.path.startsWith(folder))!;
    expect(document.head.textContent).toContain(blobUrl);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await scan(appService, [kept]);
    expect(revoke.mock.calls).toEqual([[blobUrl]]);
    expect(document.head.textContent).not.toContain(blobUrl);
    expect(Object.keys(store().folderFonts)).toEqual([kept]);
    expect(
      store()
        .getLoadedFonts()
        .map((font) => font.path),
    ).toEqual([kept + '/B.ttf']);
  });

  test('does not bring back a font whose folder is removed while it loads', async () => {
    const { appService } = createFolderService({ [folder]: ['A.ttf'] });
    await scan(appService, [folder]);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const loading = store().loadFolderFonts(appService, ['Liberation Sans']);
    await scan(appService, []);
    await loading;
    expect(store().getLoadedFonts()).toEqual([]);
    expect(store().getFontFamilies()).toEqual([]);
    expect(revoke).toHaveBeenCalledOnce();
  });

  test('does not bring back a folder that is removed while it is read', async () => {
    const { appService } = createFolderService({ [folder]: ['A.ttf'] });
    const scanning = scan(appService, [folder]);
    useSettingsStore.setState({ settings: { fontFolders: [] as string[] } as SystemSettings });
    await scanning;
    expect(store().getFontFamilies()).toEqual([]);
  });
});
