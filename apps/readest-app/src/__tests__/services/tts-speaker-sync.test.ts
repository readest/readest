import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import type { AppService } from '@/types/system';

const BOOK = 'book';
const PATH = `${BOOK}/speakers.json`;

// Each device runs its own copy of the app, on its own files.
const device = async () => {
  vi.resetModules();
  const { addSpeakers, pickSpeaker } = await import('@/services/tts/speakerStore');
  const { syncSpeakers } = await import('@/services/tts/speakerSync');
  const files = new Map<string, string>();
  const writes = vi.fn();
  const appService = {
    exists: async (path: string) => files.has(path),
    readFile: async (path: string) => files.get(path)!,
    writeFile: async (path: string, _base: string, content: string) => {
      writes();
      files.set(path, content);
    },
  } as unknown as AppService;
  const listings = new Map<string, Set<string> | null>();
  return {
    appService,
    files,
    writes,
    known: () => JSON.parse(files.get(PATH) ?? '{}'),
    find: (section: number, found: Record<string, (string | null)[]>) =>
      addSpeakers(appService, BOOK, section, found),
    pick: (section: number, paragraph: string, quotes: number[], id: string) =>
      pickSpeaker(appService, BOOK, section, paragraph, quotes, id),
    open: (...cloud: BookDataDestination[]) =>
      syncSpeakers(appService, BOOK, cloud, listings, true),
    leave: (...cloud: BookDataDestination[]) =>
      syncSpeakers(appService, BOOK, cloud, listings, false),
  };
};

const store = (id = 'webdav') => {
  const files = new Map<string, ArrayBuffer>();
  const dest = {
    id,
    list: vi.fn(async () => new Set(files.keys()) as Set<string> | null),
    read: vi.fn(async (_book: string, _kind: string, name: string) => files.get(name) ?? null),
    write: vi.fn(async (_book: string, _kind: string, name: string, body: unknown) => {
      files.set(name, body as ArrayBuffer);
    }),
  } satisfies BookDataDestination;
  return { ...dest, files };
};

let now = 0;
beforeEach(() => {
  now = 1000;
  vi.spyOn(Date, 'now').mockImplementation(() => now++);
});

const destinations = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/services/sync/bookData/destinationsFor', () => ({
  getBookDataDestinations: destinations.get,
}));

describe('who speaks in a book, on every device', () => {
  test('what was found and picked on one device is there on a new one', async () => {
    const cloud = store();
    const phone = await device();
    await phone.find(3, { p1: ['tom', null], p2: ['anna'] });
    await phone.pick(3, 'p1', [1], 'anna');
    await phone.pick(3, 'p2', [0], '');
    expect(await phone.open(cloud)).toBe(false);

    const tablet = await device();
    expect(await tablet.open(cloud)).toBe(true);
    expect(tablet.known()[3]).toEqual({ p1: ['tom', null], p2: ['anna'] });
    expect(tablet.known().picked[3]).toEqual({ p1: [null, 'anna'], p2: [''] });
  });

  test('both keep what the other found, and nobody known gives way to somebody', async () => {
    const cloud = store();
    const [phone, tablet] = [await device(), await device()];
    await phone.find(1, { p1: ['tom'], p2: [null, 'anna'] });
    await tablet.find(1, { p2: ['tom', null], p3: [null] });
    await tablet.find(40, { q: ['anna'] });
    await phone.open(cloud);
    await tablet.open(cloud);
    await phone.open(cloud);
    for (const { known } of [phone, tablet]) {
      expect(known()[1]).toEqual({ p1: ['tom'], p2: ['tom', 'anna'], p3: [null] });
      expect(known()[40]).toEqual({ q: ['anna'] });
    }
    // They agree by now: nothing more to send or to read.
    const sent = cloud.write.mock.calls.length;
    const read = cloud.read.mock.calls.length;
    expect(await tablet.open(cloud)).toBe(false);
    expect(await phone.open(cloud)).toBe(false);
    expect(cloud.write).toHaveBeenCalledTimes(sent);
    expect(cloud.read).toHaveBeenCalledTimes(read);
  });

  test('a later search says who it is where the two differ', async () => {
    const cloud = store();
    const [phone, tablet] = [await device(), await device()];
    await phone.find(1, { p: ['tom'] });
    await phone.open(cloud);
    await tablet.open(cloud);
    await tablet.find(1, { p: ['anna'] });
    await tablet.leave(cloud);
    await phone.open(cloud);
    expect(phone.known()[1]).toEqual({ p: ['anna'] });
    // The one that was behind doesn't bring its answer back.
    await tablet.open(cloud);
    expect(tablet.known()[1]).toEqual({ p: ['anna'] });
  });

  test('the last pick wins on both, quote by quote, whichever syncs first', async () => {
    const cloud = store();
    const [phone, tablet] = [await device(), await device()];
    await phone.pick(1, 'p', [0, 1], 'tom');
    await tablet.pick(1, 'p', [0], '');
    await phone.pick(1, 'p', [2], 'anna');
    await tablet.open(cloud);
    await phone.open(cloud);
    await tablet.open(cloud);
    for (const { known } of [phone, tablet]) {
      expect(known().picked[1]).toEqual({ p: ['', 'tom', 'anna'] });
    }
  });

  test('a pick made before they had a time goes along, and gives way to one that has', async () => {
    const cloud = store();
    const [phone, tablet, laptop] = [await device(), await device(), await device()];
    phone.files.set(PATH, '{"1":{"p":["tom"]},"picked":{"1":{"p":["anna",null,"tom"]}}}');
    await phone.open(cloud);
    await tablet.open(cloud);
    expect(tablet.known()[1]).toEqual({ p: ['tom'] });
    expect(tablet.known().picked[1]).toEqual({ p: ['anna', null, 'tom'] });

    await laptop.pick(1, 'p', [0], '');
    await laptop.open(cloud);
    await phone.open(cloud);
    expect(phone.known().picked[1]).toEqual({ p: ['', null, 'tom'] });
    expect(laptop.known().picked[1]).toEqual({ p: ['', null, 'tom'] });
  });

  test('two that differ and can’t say when still end up the same', async () => {
    const cloud = store();
    const [phone, tablet] = [await device(), await device()];
    phone.files.set(PATH, '{"1":{"p":["tom"]},"picked":{"1":{"p":[""]}}}');
    tablet.files.set(PATH, '{"1":{"p":["anna"]},"picked":{"1":{"p":["anna"]}}}');
    await phone.open(cloud);
    await tablet.open(cloud);
    await phone.open(cloud);
    expect(phone.known()[1]).toEqual(tablet.known()[1]);
    expect(phone.known().picked).toEqual(tablet.known().picked);
  });

  test('a search that found nobody doesn’t make an earlier answer later than it is', async () => {
    const cloud = store();
    const [phone, tablet, laptop] = [await device(), await device(), await device()];
    await phone.find(1, { p: ['tom'] });
    await tablet.find(1, { p: ['anna'] });
    await laptop.find(1, { p: [null] });
    await phone.open(cloud);
    await laptop.open(cloud);
    await tablet.open(cloud);
    expect(tablet.known()[1]).toEqual({ p: ['anna'] });
  });

  test('a new pick wins over one from a device whose clock is ahead', async () => {
    const cloud = store();
    const [phone, tablet] = [await device(), await device()];
    now = 9000;
    await phone.pick(1, 'p', [0], 'tom');
    await phone.find(1, { q: ['tom'] });
    await phone.open(cloud);
    now = 1000;
    await tablet.open(cloud);
    await tablet.pick(1, 'p', [0], 'anna');
    await tablet.find(1, { q: ['anna'] });
    await tablet.leave(cloud);
    await phone.open(cloud);
    expect(phone.known().picked[1]).toEqual({ p: ['anna'] });
    expect(phone.known()[1]).toMatchObject({ q: ['anna'] });
  });

  test('a new device reads the latest file, not each one it came from', async () => {
    const cloud = store();
    const phone = await device();
    await phone.open(cloud);
    for (let i = 0; i < 6; i++) {
      await phone.find(1, { [`p${i}`]: ['tom'] });
      await phone.leave(cloud);
    }
    expect(cloud.files.size).toBe(6);
    const tablet = await device();
    await tablet.open(cloud);
    expect(cloud.read).toHaveBeenCalledTimes(1);
    expect(Object.keys(tablet.known()[1])).toHaveLength(6);
    await tablet.open(cloud);
    expect(cloud.read).toHaveBeenCalledTimes(1);
    expect(cloud.files.size).toBe(6);
  });

  test('sends only the part of the book that changed', async () => {
    const cloud = store();
    const phone = await device();
    for (const section of [1, 100, 200]) await phone.find(section, { p: ['tom'] });
    await phone.open(cloud);
    expect(cloud.write).toHaveBeenCalledTimes(3);
    await phone.find(101, { p: ['anna'] });
    await phone.leave(cloud);
    expect(cloud.write).toHaveBeenCalledTimes(4);
  });

  test('leaving a book nothing changed in asks and writes nothing', async () => {
    const cloud = store();
    const phone = await device();
    await phone.find(1, { p: ['tom'] });
    await phone.open(cloud);
    phone.writes.mockClear();
    cloud.list.mockClear();
    await phone.leave(cloud);
    expect(cloud.list).not.toHaveBeenCalled();
    expect(phone.writes).not.toHaveBeenCalled();
    const empty = await device();
    await empty.open(store());
    expect(empty.writes).not.toHaveBeenCalled();
  });

  test.each([
    '{"sections":{"1":{"found":{"p":1}}}}',
    '{"sections":{},"synced":[1]}',
    '{"sections":{"1":{"found":{"p":[{"0":"tom","1":1}]},"picked":{}}},"synced":[]}',
    '{"sections":',
  ])('a file that isn’t whole is asked for again, and spoils nothing: %s', async (body) => {
    const cloud = store();
    const [phone, tablet] = [await device(), await device()];
    await phone.find(1, { p: ['tom'] });
    await phone.open(cloud);
    const broken = `0-9999-${'0'.repeat(32)}.json`;
    cloud.files.set(broken, new TextEncoder().encode(body).buffer);
    expect(await tablet.open(cloud)).toBe(true);
    expect(tablet.known()[1]).toEqual({ p: ['tom'] });
    cloud.read.mockClear();
    await tablet.open(cloud);
    expect(cloud.read).toHaveBeenCalledExactlyOnceWith(BOOK, 'speakers', broken);
  });

  test('an upload that failed goes out the next time', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cloud = store();
    const phone = await device();
    await phone.find(1, { p: ['tom'] });
    cloud.write.mockRejectedValueOnce(new Error('offline'));
    await phone.open(cloud);
    expect(cloud.files.size).toBe(0);
    await phone.leave(cloud);
    expect(cloud.files.size).toBe(1);
  });

  test('a file one place can’t give is read from another', async () => {
    const [webdav, readest] = [store('webdav'), store('readest')];
    const [phone, tablet] = [await device(), await device()];
    await phone.find(1, { p: ['tom'] });
    await phone.open(webdav, readest);
    readest.read.mockResolvedValue(null);
    await tablet.open(webdav, readest);
    expect(tablet.known()[1]).toEqual({ p: ['tom'] });
  });

  test('each place it syncs to gets what the other had', async () => {
    const [webdav, readest] = [store('webdav'), store('readest')];
    const [phone, tablet, laptop] = [await device(), await device(), await device()];
    await phone.find(1, { p: ['tom'] });
    await phone.open(webdav);
    await tablet.open(webdav, readest);
    await laptop.open(readest);
    expect(laptop.known()[1]).toEqual({ p: ['tom'] });
  });

  test('rounds take turns, but one that never ends holds the next up only for a while', async () => {
    vi.useFakeTimers();
    try {
      const { syncBookSpeakers } = await import('@/services/tts/speakerSync');
      const cloud = store();
      cloud.list.mockReturnValueOnce(new Promise(() => {}));
      cloud.list.mockReturnValueOnce(new Promise(() => {}));
      destinations.get.mockResolvedValue([cloud]);
      const { appService } = await device();
      void syncBookSpeakers(appService, BOOK, true);
      void syncBookSpeakers(appService, BOOK, true);
      const last = syncBookSpeakers(appService, BOOK, true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(cloud.list).toHaveBeenCalledTimes(1);
      // One at a time still: the third waits for the second.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(cloud.list).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(cloud.list).toHaveBeenCalledTimes(3);
      expect(await last).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
