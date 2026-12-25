// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AniListSettings, SystemSettings } from '@/types/settings';

vi.mock('@/utils/settingsSync', () => ({ broadcastGlobalSettings: vi.fn() }));
vi.mock('@/services/sync/dataFlow/log', () => ({ recordFlow: vi.fn() }));

import { AniListAuthError, connectAniList, syncFinishedChapters } from '@/services/anilist';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { SETTINGS_WHITELIST } from '@/services/sync/adapters/settings';
import type { EnvConfigType } from '@/services/environment';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';

const SAGA = 30642;
const BERSERK = 30002;
const envConfig = {
  getAppService: async () => ({ saveSettings: async () => {} }),
} as unknown as EnvConfigType;

const comic = (series: string, file: string, position: string, book: Partial<Book> = {}): Book => ({
  hash: file,
  format: 'CBZ',
  title: file,
  author: '',
  createdAt: 1,
  updatedAt: 1,
  originalFilename: file,
  readingStatus: 'finished',
  metadata: {
    title: file,
    author: '',
    language: 'en',
    series,
    seriesIndex: parseFloat(position),
    belongsTo: { series: { name: series, position } },
  },
  ...book,
});
const saga = (position: string, book?: Partial<Book>) =>
  comic('Vinland Saga', `Vinland Saga c${position.padStart(3, '0')}.cbz`, position, book);

/** A stand-in for AniList: the reader's list, and what a request does to it. */
const anilist = {
  list: {} as Record<number, { progress: number; status: string }>,
  /** How many chapters a manga has: AniList knows only once it has ended. */
  chapters: null as number | null,
  gone: [] as number[],
  requests: 0,
  saves: [] as { mediaId: number; chapter: number; status: string }[],
  before: undefined as undefined | (() => void | Promise<void>),
  tokens: ['token'],
};
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const refuse = (status: number, message: string) =>
  answer(status, { data: null, errors: [{ message, status }] });

const setUp = (settings: Partial<AniListSettings>, library: Book[]) => {
  useSettingsStore.setState({
    settings: {
      anilist: {
        enabled: true,
        accessToken: 'token',
        username: 'reader',
        series: { 'Vinland Saga': { mediaId: SAGA, title: 'Vinland Saga', progress: 0 } },
        lastSyncedAt: 0,
        ...settings,
      },
    } as unknown as SystemSettings,
  });
  useLibraryStore.getState().setLibrary(library);
};
const stored = () => useSettingsStore.getState().settings.anilist;

beforeEach(() => {
  Object.assign(anilist, {
    list: {},
    chapters: null,
    gone: [],
    requests: 0,
    saves: [],
    before: undefined,
    tokens: ['token'],
  });
  vi.mocked(recordFlow).mockClear();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url !== 'https://graphql.anilist.co') return answer(200, { enabled: true });
    anilist.requests++;
    await anilist.before?.();
    const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '');
    if (!anilist.tokens.includes(token!)) return refuse(400, 'Invalid token');
    const { query, variables } = JSON.parse(String(init?.body));
    if (query.includes('Viewer')) return answer(200, { data: { Viewer: { name: token } } });
    const { mediaId, chapter, status } = variables;
    if (anilist.gone.includes(mediaId)) return refuse(404, 'Not Found.');
    if (query.startsWith('mutation')) {
      anilist.saves.push({ mediaId, chapter, status });
      anilist.list[mediaId] = { progress: chapter, status };
      return answer(200, { data: { SaveMediaListEntry: { progress: chapter } } });
    }
    const { chapters, list } = anilist;
    return answer(200, { data: { Media: { chapters, mediaListEntry: list[mediaId] ?? null } } });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('which chapter goes out', () => {
  it('sends the last finished one, once', async () => {
    setUp({}, [saga('1'), saga('2'), saga('3', { readingStatus: undefined })]);
    expect(await syncFinishedChapters(envConfig)).toEqual([
      { series: 'Vinland Saga', title: 'Vinland Saga', progress: 2, updated: true },
    ]);
    expect(anilist.saves).toEqual([{ mediaId: SAGA, chapter: 2, status: 'CURRENT' }]);

    // Reopening the book, or a second pane showing it, asks AniList nothing.
    anilist.requests = 0;
    expect(await syncFinishedChapters(envConfig)).toEqual([]);
    expect(anilist.requests).toBe(0);
  });

  it('goes on past chapters the library lacks, and counts an extra as the chapter before it', async () => {
    setUp({}, [saga('5'), saga('9'), saga('9.5')]);
    await syncFinishedChapters(envConfig);
    expect(anilist.saves.map((save) => save.chapter)).toEqual([9]);
  });

  it('takes a number in the file name as a chapter, a volume and other books never', async () => {
    setUp({}, [
      comic('Vinland Saga', 'Vinland Saga 004.cbz', '4'),
      comic('Vinland Saga', 'Vinland Saga v07.cbz', '7'),
      // Imported before file names were kept.
      comic('Vinland Saga', 'Vinland Saga v06.cbz', '6', { originalFilename: undefined }),
      comic('Vinland Saga', 'Vinland Saga 8.epub', '8', { format: 'EPUB' }),
      comic('Berserk', 'Berserk c012.cbz', '12'),
    ]);
    await syncFinishedChapters(envConfig);
    expect(anilist.saves).toEqual([{ mediaId: SAGA, chapter: 4, status: 'CURRENT' }]);
  });

  it('never moves the list back', async () => {
    anilist.list[SAGA] = { progress: 60, status: 'CURRENT' };
    setUp({}, [saga('12')]);
    expect(await syncFinishedChapters(envConfig)).toEqual([
      { series: 'Vinland Saga', title: 'Vinland Saga', progress: 60, updated: false },
    ]);
    expect(anilist.saves).toEqual([]);
  });

  it.each([
    ['PLANNING', ['CURRENT']],
    ['PAUSED', ['CURRENT']],
    ['REPEATING', ['REPEATING']],
    ['COMPLETED', []],
  ])('a manga marked %s is saved as %j', async (status, saved) => {
    anilist.list[SAGA] = { progress: 1, status };
    setUp({}, [saga('2')]);
    await syncFinishedChapters(envConfig);
    expect(anilist.saves.map((save) => save.status)).toEqual(saved);
  });

  it.each([
    ['its last chapter', '11', 'CURRENT', 'COMPLETED'],
    ['a bonus chapter after it', '12', 'CURRENT', 'COMPLETED'],
    ['the chapter before', '10', 'CURRENT', 'CURRENT'],
    ['its last chapter again', '11', 'REPEATING', 'REPEATING'],
  ])('a manga of 11 chapters, after %s', async (_name, chapter, status, saved) => {
    anilist.chapters = 11;
    anilist.list[SAGA] = { progress: 1, status };
    setUp({}, [saga(chapter)]);
    await syncFinishedChapters(envConfig);
    expect(anilist.saves.map((save) => save.status)).toEqual([saved]);
  });

  it('completes a manga that was not on the list yet', async () => {
    anilist.chapters = 1;
    setUp({}, [saga('1')]);
    await syncFinishedChapters(envConfig);
    expect(anilist.saves).toEqual([{ mediaId: SAGA, chapter: 1, status: 'COMPLETED' }]);
  });

  it('sends nothing for a series that is not linked, or while sync is off', async () => {
    setUp({ series: {} }, [saga('2')]);
    await syncFinishedChapters(envConfig);
    setUp({ enabled: false }, [saga('2')]);
    await syncFinishedChapters(envConfig);
    expect(anilist.requests).toBe(0);
  });

  it('sends a chapter that is not on the shelf: opened from a file, streamed or removed', async () => {
    setUp({}, [saga('2'), saga('3', { deletedAt: 1 })]);
    await syncFinishedChapters(envConfig);
    expect(anilist.saves.map((save) => save.chapter)).toEqual([3]);
  });
});

describe('when a request fails', () => {
  it('sends a chapter finished offline with the next run', async () => {
    setUp({}, [saga('2')]);
    anilist.before = () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(syncFinishedChapters(envConfig)).rejects.toThrow('Failed to fetch');
    expect(recordFlow).toHaveBeenLastCalledWith(
      expect.objectContaining({ connector: 'anilist', error: 'Failed to fetch' }),
    );

    anilist.before = undefined;
    await syncFinishedChapters(envConfig);
    expect(anilist.saves.map((save) => save.chapter)).toEqual([2]);
  });

  it('forgets a refused token but not the links, and checks them all after signing in again', async () => {
    setUp({}, [saga('2')]);
    await syncFinishedChapters(envConfig);
    useLibraryStore.getState().setLibrary([saga('2'), saga('3')]);
    anilist.tokens = ['other'];
    await expect(syncFinishedChapters(envConfig)).rejects.toThrow(AniListAuthError);
    expect(stored()).toMatchObject({
      accessToken: '',
      series: { 'Vinland Saga': { progress: 2 } },
    });

    // Another account: chapter 2 is not on its list, though this device sent it before.
    anilist.list = {};
    useLibraryStore.getState().setLibrary([saga('2')]);
    await connectAniList(envConfig, 'other');
    expect(stored()).toMatchObject({ enabled: true, accessToken: 'other', username: 'other' });
    anilist.saves = [];
    await syncFinishedChapters(envConfig);
    expect(anilist.saves.map((save) => save.chapter)).toEqual([2]);
  });

  it('keeps a token the reader signed in with while the old one was being refused', async () => {
    setUp({}, [saga('2')]);
    anilist.tokens = ['new'];
    anilist.before = () => {
      const { settings } = useSettingsStore.getState();
      const anilistSettings = { ...settings.anilist, accessToken: 'new' };
      useSettingsStore.setState({ settings: { ...settings, anilist: anilistSettings } });
    };
    await expect(syncFinishedChapters(envConfig)).rejects.toThrow(AniListAuthError);
    expect(stored().accessToken).toBe('new');
  });

  it.each([
    ['signs out', { accessToken: '', series: {} }],
    ['turns sync off', { enabled: false }],
    ['unlinks the next series', { series: {} }],
  ])('sends no more once the reader %s', async (_name, patch) => {
    const berserk = { mediaId: 30002, title: 'Berserk', progress: 0 };
    const link = { mediaId: SAGA, title: 'Vinland Saga', progress: 0 };
    setUp({ series: { 'Vinland Saga': link, Berserk: berserk } }, [
      saga('2'),
      comic('Berserk', 'Berserk c012.cbz', '12'),
    ]);
    anilist.before = () => {
      const { settings } = useSettingsStore.getState();
      useSettingsStore.setState({
        settings: { ...settings, anilist: { ...settings.anilist, ...patch } },
      });
    };
    await syncFinishedChapters(envConfig);
    expect(anilist.saves.map((save) => save.mediaId)).toEqual([SAGA]);
  });

  it('goes on to the other series when one manga is gone from AniList', async () => {
    anilist.gone = [SAGA];
    setUp(
      {
        series: {
          'Vinland Saga': { mediaId: SAGA, title: 'Vinland Saga', progress: 0 },
          Berserk: { mediaId: BERSERK, title: 'Berserk', progress: 0 },
        },
      },
      [saga('2'), comic('Berserk', 'Berserk c012.cbz', '12')],
    );
    await syncFinishedChapters(envConfig);
    expect(anilist.saves).toEqual([{ mediaId: BERSERK, chapter: 12, status: 'CURRENT' }]);
    // Asked for from the book menu, it is an answer.
    await expect(syncFinishedChapters(envConfig, 'Vinland Saga')).rejects.toThrow('no longer');
  });
});

it('leaves a series linked to another manga meanwhile as the reader linked it', async () => {
  const relinked = { mediaId: BERSERK, title: 'Berserk', progress: 0 };
  setUp({}, [saga('2')]);
  anilist.before = () => {
    const { settings } = useSettingsStore.getState();
    const anilistSettings = { ...settings.anilist, series: { 'Vinland Saga': relinked } };
    useSettingsStore.setState({ settings: { ...settings, anilist: anilistSettings } });
  };
  await syncFinishedChapters(envConfig);
  expect(stored().series['Vinland Saga']).toEqual(relinked);
});

it('keeps what went to one account off the links of another', async () => {
  setUp({}, [saga('2')]);
  anilist.before = () => {
    const { settings } = useSettingsStore.getState();
    const anilistSettings = { ...settings.anilist, accessToken: 'other' };
    useSettingsStore.setState({ settings: { ...settings, anilist: anilistSettings } });
  };
  await syncFinishedChapters(envConfig);
  expect(stored().series['Vinland Saga']!.progress).toBe(0);
});

it('stays on this device: Readest’s settings sync carries nothing of it', () => {
  expect(SETTINGS_WHITELIST.filter((path) => path.startsWith('anilist'))).toEqual([]);
});
