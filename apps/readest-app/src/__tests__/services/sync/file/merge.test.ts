// @vitest-environment node
import { describe, expect, test } from 'vitest';
import {
  mergeNotes,
  mergeBookConfig,
  mergeBookMetadata,
  isRemoteBookMetadataNewer,
  shouldApplyRemoteBookMetadata,
  isRemoteBookMissingLocally,
  resolvePublishedBook,
} from '@/services/sync/file/merge';
import type { Book, BookConfig, BookNote } from '@/types/book';
import type { RemoteBookConfig } from '@/services/sync/file/wire';
import type { TTSRoles } from '@/services/tts/types';

const note = (id: string, updatedAt: number, deletedAt?: number): BookNote =>
  ({
    id,
    type: 'annotation',
    cfi: `c-${id}`,
    note: '',
    createdAt: updatedAt,
    updatedAt,
    deletedAt,
  }) as BookNote;

const envelope = (over: Partial<RemoteBookConfig> = {}): RemoteBookConfig => ({
  schemaVersion: 1,
  bookHash: 'h1',
  config: { updatedAt: 100 },
  booknotes: [],
  writerDeviceId: 'd',
  writerVersion: 'readest-webdav-1',
  updatedAt: 100,
  ...over,
});

describe('mergeNotes (element-set CRDT)', () => {
  test('union keeps ids from both sides', () => {
    const out = mergeNotes([note('a', 1)], [note('b', 1)])
      .map((n) => n.id)
      .sort();
    expect(out).toEqual(['a', 'b']);
  });

  test('newer updatedAt wins', () => {
    const out = mergeNotes([note('a', 1)], [{ ...note('a', 5), note: 'remote' }]);
    expect(out.find((n) => n.id === 'a')!.note).toBe('remote');
  });

  test('local-newer keeps local fields', () => {
    const out = mergeNotes(
      [{ ...note('a', 9), note: 'local' }],
      [{ ...note('a', 3), note: 'remote' }],
    );
    expect(out.find((n) => n.id === 'a')!.note).toBe('local');
  });

  test('deletedAt tombstone wins on updatedAt tie', () => {
    const out = mergeNotes([note('a', 5)], [note('a', 5, 9)]);
    expect(out.find((n) => n.id === 'a')!.deletedAt).toBe(9);
  });

  // Latest change wins, the rule native sync's useNotesSync applies (#6762).
  test('a live note changed after the remote deletion survives it', () => {
    const remote = note('a', 5, 10);
    const { deletedAt: _omit, ...live } = note('a', 20);
    const out = mergeNotes([live], [remote]).find((n) => n.id === 'a')!;
    expect(out.deletedAt).toBeFalsy();
    expect(out.updatedAt).toBe(20);
  });

  test('a remote note changed after the local deletion brings it back', () => {
    const { deletedAt: _omit, ...live } = note('a', 20);
    const out = mergeNotes([note('a', 5, 10)], [live]).find((n) => n.id === 'a')!;
    expect(out.deletedAt).toBeFalsy();
  });

  test('a deletion made after the other side changed the note sticks', () => {
    expect(mergeNotes([note('a', 5, 30)], [note('a', 20)])[0]!.deletedAt).toBe(30);
    expect(mergeNotes([note('a', 20)], [note('a', 5, 30)])[0]!.deletedAt).toBe(30);
  });

  test('idempotent on identical input (id set + field values stable)', () => {
    const a = [note('a', 1), note('b', 2)];
    const once = mergeNotes(a, a);
    expect(once.map((n) => n.id).sort()).toEqual(['a', 'b']);
    const twice = mergeNotes(once, once);
    expect(twice.map((n) => n.id).sort()).toEqual(['a', 'b']);
  });

  test('commutative on the winning value per id', () => {
    const l = [note('a', 5)];
    const r = [{ ...note('a', 9), note: 'remote' }];
    const lr = mergeNotes(l, r).find((n) => n.id === 'a')!;
    const rl = mergeNotes(r, l).find((n) => n.id === 'a')!;
    // Whichever order, the strictly-newer side (updatedAt 9) supplies `note`.
    expect(lr.note).toBe('remote');
    expect(rl.note).toBe('remote');
  });

  test('merges the singleton Notebook by stable id without changing its type', () => {
    const local = { ...note('notebook', 5), type: 'notebook' as const, note: 'local' };
    const remote = { ...local, note: 'remote', updatedAt: 9 };

    const out = mergeNotes([local], [remote]);

    expect(out).toEqual([
      expect.objectContaining({ id: 'notebook', type: 'notebook', note: 'remote' }),
    ]);
  });
});

describe('mergeBookConfig (LWW scalars + CRDT notes)', () => {
  test('remote newer overrides scalars but unions notes', () => {
    const local: BookConfig = { updatedAt: 50, progress: [1, 10], booknotes: [note('l', 50)] };
    const r = envelope({
      config: { updatedAt: 100, progress: [5, 10] },
      booknotes: [note('r', 100)],
    });
    const { config, notes } = mergeBookConfig(local, r);
    expect(config.progress).toEqual([5, 10]);
    expect(notes.map((n) => n.id).sort()).toEqual(['l', 'r']);
    expect(config.booknotes!.map((n) => n.id).sort()).toEqual(['l', 'r']);
  });

  test('local newer keeps local scalars, still unions notes', () => {
    const local: BookConfig = { updatedAt: 200, progress: [9, 10], booknotes: [note('l', 200)] };
    const r = envelope({
      config: { updatedAt: 100, progress: [1, 10] },
      booknotes: [note('r', 100)],
    });
    const { config, notes } = mergeBookConfig(local, r);
    expect(config.progress).toEqual([9, 10]);
    expect(notes.map((n) => n.id).sort()).toEqual(['l', 'r']);
  });

  describe('a page the book only opened at here', () => {
    const location = 'epubcfi(/6/2!/4,/2,/6)';
    const local = (at = location): BookConfig => ({
      updatedAt: 200,
      location: at,
      progress: [1, 90],
      positionTime: { location, at: 200, isFirst: true },
    });
    const remote = (place?: string) =>
      envelope({ config: { updatedAt: 100, location: place, progress: [40, 90] } });
    const elsewhere = 'epubcfi(/6/16!/4,/2,/8)';

    test('gives way to an older place of another device', () => {
      const { config } = mergeBookConfig(local(), remote(elsewhere));
      expect(config).toMatchObject({ location: elsewhere, progress: [40, 90], updatedAt: 100 });
    });

    test('keeps a page count entered here since', () => {
      const viewSettings = { referencePageCount: 400 };
      const other = { ...remote(elsewhere), referencePageCount: 350 };
      const { config } = mergeBookConfig({ ...local(), viewSettings }, other);
      expect(config).toMatchObject({ location: elsewhere, viewSettings });
    });

    test('stays when the other device has no place', () => {
      expect(mergeBookConfig(local(), remote()).config).toMatchObject(local());
    });

    test('is not a page turned to since', () => {
      const turned = local('epubcfi(/6/2!/4,/8,/12)');
      expect(mergeBookConfig(turned, remote(elsewhere)).config).toMatchObject(turned);
    });
  });

  test('null/undefined remote scalars are dropped (never clobber local)', () => {
    const local: BookConfig = { updatedAt: 50, location: 'keepme', booknotes: [] };
    const r = envelope({
      config: { updatedAt: 100, location: undefined, xpointer: undefined },
    });
    const { config } = mergeBookConfig(local, r);
    expect(config.location).toBe('keepme');
  });
});

describe('mergeBookConfig read-aloud packs', () => {
  test('unions both sides even when the remote config is older', () => {
    // Recording audio never bumps updatedAt (it must not move progress), so
    // the side that wins the scalar race may lack the other side's packs.
    const local = {
      updatedAt: 200,
      booknotes: [],
      ttsPacks: { webdav: ['1-a.mp3'] },
    } as BookConfig;
    const r = envelope({ config: { updatedAt: 100 }, ttsPacks: { webdav: ['2-b.mp3'], s3: [] } });
    expect(mergeBookConfig(local, r).config.ttsPacks).toEqual({
      webdav: ['1-a.mp3', '2-b.mp3'],
      s3: [],
    });
  });

  test('a newer remote without packs keeps the local ones', () => {
    const local = {
      updatedAt: 100,
      booknotes: [],
      ttsPacks: { webdav: ['1-a.mp3'] },
    } as BookConfig;
    const r = envelope({ config: { updatedAt: 200 } });
    expect(mergeBookConfig(local, r).config.ttsPacks).toEqual({ webdav: ['1-a.mp3'] });
  });
});

// Issue #5716: the count is the only viewSettings key that crosses devices.
describe('mergeBookConfig reference page count (issue #5716)', () => {
  test('adopts a peer count into viewSettings when this device has none', () => {
    const local = {
      updatedAt: 200,
      booknotes: [],
      viewSettings: { defaultFontSize: 14 },
    } as unknown as BookConfig;
    // Local is the NEWER config here: a device that read the book after the
    // peer typed the count still has to receive it.
    const r = envelope({ config: { updatedAt: 100 }, referencePageCount: 350 });
    const { config } = mergeBookConfig(local, r);
    expect(config.viewSettings!.referencePageCount).toBe(350);
    // The rest of the local view settings survive untouched.
    expect(config.viewSettings!.defaultFontSize).toBe(14);
  });

  test('a peer without a count never clears the local one', () => {
    const local = {
      updatedAt: 50,
      booknotes: [],
      viewSettings: { referencePageCount: 350 },
    } as unknown as BookConfig;
    const r = envelope({ config: { updatedAt: 100 } });
    const { config } = mergeBookConfig(local, r);
    expect(config.viewSettings!.referencePageCount).toBe(350);
  });

  test('the newer config wins when both sides carry a count', () => {
    const local = {
      updatedAt: 50,
      booknotes: [],
      viewSettings: { referencePageCount: 350 },
    } as unknown as BookConfig;
    const r = envelope({ config: { updatedAt: 100 }, referencePageCount: 400 });
    expect(mergeBookConfig(local, r).config.viewSettings!.referencePageCount).toBe(400);

    const localNewer = { ...local, updatedAt: 500 } as unknown as BookConfig;
    expect(mergeBookConfig(localNewer, r).config.viewSettings!.referencePageCount).toBe(350);
  });

  test('an equal config timestamp keeps the local count, as the cloud path does', () => {
    // Both backends hand resolveReferencePageCount the SAME predicate so they
    // cannot pick different winners for the same pair of configs. The scalar
    // spread above still resolves ties toward the remote; only the count is
    // conservative, matching useProgressSync. A tie is the ordinary steady
    // state here, because a remote-wins merge copies remote.updatedAt onto the
    // local config, so every later pull of an unchanged remote ties.
    const local = {
      updatedAt: 100,
      booknotes: [],
      viewSettings: { referencePageCount: 350 },
    } as unknown as BookConfig;
    const r = envelope({ config: { updatedAt: 100 }, referencePageCount: 400 });
    expect(mergeBookConfig(local, r).config.viewSettings!.referencePageCount).toBe(350);
  });

  test('leaves viewSettings absent when neither side has a count', () => {
    const local: BookConfig = { updatedAt: 50, booknotes: [] };
    const { config } = mergeBookConfig(local, envelope({ config: { updatedAt: 100 } }));
    expect(config.viewSettings).toBeUndefined();
  });
});

// Issue #8245: a book's own custom CSS crosses devices on its own clock,
// stamped when the user applies it. The config's updatedAt moves with every
// page turn, so it can't say which device changed the CSS last.
describe('mergeBookConfig book stylesheets (issue #8245)', () => {
  const stylesheets = {
    userStylesheet: 'img { display: none; }',
    userUIStylesheet: '.footer { opacity: 0; }',
    userStylesheetsUpdatedAt: 200,
  };

  test('adopts a peer’s later CSS even when the local config is newer', () => {
    const local = {
      updatedAt: 500,
      booknotes: [],
      viewSettings: {
        defaultFontSize: 14,
        userStylesheet: '',
        userUIStylesheet: '',
        userStylesheetsUpdatedAt: 100,
      },
    } as unknown as BookConfig;
    const r = envelope({ config: { updatedAt: 100 }, userStylesheets: stylesheets });
    const { config } = mergeBookConfig(local, r);
    expect(config.viewSettings).toMatchObject(stylesheets);
    expect(config.viewSettings!.defaultFontSize).toBe(14);
  });

  test('keeps the local CSS when the peer’s is older or equal', () => {
    for (const localAt of [300, 200]) {
      const local = {
        updatedAt: 50,
        booknotes: [],
        viewSettings: {
          userStylesheet: 'p {}',
          userUIStylesheet: '',
          userStylesheetsUpdatedAt: localAt,
        },
      } as unknown as BookConfig;
      const r = envelope({ config: { updatedAt: 100 }, userStylesheets: stylesheets });
      expect(mergeBookConfig(local, r).config.viewSettings!.userStylesheet).toBe('p {}');
    }
  });

  test('a peer that never stamped its CSS leaves the local CSS alone', () => {
    const local = {
      updatedAt: 50,
      booknotes: [],
      viewSettings: { userStylesheet: 'p {}', userUIStylesheet: '' },
    } as unknown as BookConfig;
    const { config } = mergeBookConfig(local, envelope({ config: { updatedAt: 100 } }));
    expect(config.viewSettings!.userStylesheet).toBe('p {}');
    expect(config.viewSettings).not.toHaveProperty('userStylesheetsUpdatedAt');
  });
});

describe('mergeBookConfig characters of Read Aloud', () => {
  const tom = { id: 't', name: 'Tom', aliases: [], voices: { en: 'guy' } };
  const merged = (local: object | undefined, remote: object | undefined) =>
    mergeBookConfig(
      {
        updatedAt: 500,
        booknotes: [],
        viewSettings: { defaultFontSize: 14, ...(local && { ttsRoles: local }) },
      } as unknown as BookConfig,
      envelope({ config: { updatedAt: 100 }, ...(remote && { ttsRoles: remote as TTSRoles }) }),
    ).config.viewSettings!;

  test('a device without any takes a peer’s, and keeps its own settings', () => {
    const roles = { enabled: true, characters: [tom], updatedAt: 200 };
    expect(merged(undefined, roles)).toEqual({ defaultFontSize: 14, ttsRoles: roles });
    // Saved before they had a time.
    const untimed = { enabled: true, characters: [tom] };
    expect(merged(undefined, untimed).ttsRoles).toEqual(untimed);
  });

  test('the last change wins, removals and switching it off included', () => {
    const roles = { enabled: true, characters: [tom], updatedAt: 200 };
    const none = { enabled: false, characters: [], updatedAt: 300 };
    expect(merged(roles, none).ttsRoles).toEqual(none);
    // A device that was away doesn't bring them back.
    expect(merged(none, roles).ttsRoles).toEqual(none);
    expect(merged({ enabled: true, characters: [tom] }, none).ttsRoles).toEqual(none);
  });

  test('a peer that has none, or can’t say when, has no say', () => {
    const roles = { enabled: true, characters: [tom], updatedAt: 200 };
    expect(merged(roles, undefined).ttsRoles).toEqual(roles);
    expect(merged(roles, { enabled: false, characters: [] }).ttsRoles).toEqual(roles);
  });
});

describe('mergeBookMetadata (LWW field subset)', () => {
  test('overlays only metadata fields, preserves local file-system fields', () => {
    const local = {
      hash: 'h',
      title: 'L',
      author: 'L',
      sourceTitle: 'src',
      filePath: '/p',
      updatedAt: 1,
    } as Book;
    const remote = { hash: 'h', title: 'R', author: 'R', updatedAt: 9 } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.title).toBe('R');
    expect(m.author).toBe('R');
    expect(m.sourceTitle).toBe('src');
    expect(m.filePath).toBe('/p');
    expect(m.updatedAt).toBe(9);
  });

  test('carries remote reading progress when remote is newer (#5067)', () => {
    const local = { hash: 'h', title: 'T', author: 'A', progress: [1, 100], updatedAt: 1 } as Book;
    const remote = {
      hash: 'h',
      title: 'T',
      author: 'A',
      progress: [62, 100],
      updatedAt: 9,
    } as Book;
    expect(mergeBookMetadata(local, remote).progress).toEqual([62, 100]);
  });

  test('keeps local reading progress when local is newer (#5067)', () => {
    const local = { hash: 'h', title: 'T', author: 'A', progress: [62, 100], updatedAt: 9 } as Book;
    const remote = { hash: 'h', title: 'T', author: 'A', progress: [1, 100], updatedAt: 1 } as Book;
    expect(mergeBookMetadata(local, remote).progress).toEqual([62, 100]);
  });

  test('a progress-less remote row never wipes local progress (#5067)', () => {
    // Unlike tags / group membership, absent progress means "this peer never
    // opened the book", not "the user cleared it" — there is no clear gesture.
    const local = { hash: 'h', title: 'T', author: 'A', progress: [62, 100], updatedAt: 1 } as Book;
    const remote = { hash: 'h', title: 'R', author: 'A', updatedAt: 9 } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.title).toBe('R');
    expect(m.progress).toEqual([62, 100]);
  });

  test('carries remote group membership (add-to-group) when remote is newer (#4942)', () => {
    const local = { hash: 'h', title: 'T', author: 'A', updatedAt: 1 } as Book;
    const remote = {
      hash: 'h',
      title: 'T',
      author: 'A',
      groupId: 'g1',
      groupName: 'Sci-Fi',
      updatedAt: 9,
    } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.groupId).toBe('g1');
    expect(m.groupName).toBe('Sci-Fi');
  });

  test('propagates a STAMPED group removal (#4942, now on the group clock)', () => {
    const local = {
      hash: 'h',
      title: 'T',
      author: 'A',
      groupId: 'g1',
      groupName: 'Sci-Fi',
      updatedAt: 1,
      groupUpdatedAt: 1,
    } as Book;
    const remote = { hash: 'h', title: 'T', author: 'A', updatedAt: 9, groupUpdatedAt: 9 } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.groupId).toBeUndefined();
    expect(m.groupName).toBeUndefined();
  });

  test('an UNSTAMPED ungrouped remote row never clears the group (#5911)', () => {
    // The data loss: `updatedAt` is bumped by an upload as well as by an edit,
    // so a peer that never learned about the group could win the row and erase
    // it for the whole fleet. With both sides unstamped (every legacy row) the
    // group is preserved instead.
    const local = {
      hash: 'h',
      title: 'T',
      author: 'A',
      groupId: 'g1',
      groupName: 'Sci-Fi',
      updatedAt: 1,
    } as Book;
    const remote = { hash: 'h', title: 'T', author: 'A', updatedAt: 9_000 } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.groupId).toBe('g1');
    expect(m.groupName).toBe('Sci-Fi');
  });

  test('a group edit that lost the row clock still wins (#5911)', () => {
    const local = {
      hash: 'h',
      title: 'T',
      author: 'A',
      groupId: 'g1',
      groupName: 'Sci-Fi',
      updatedAt: 1,
      groupUpdatedAt: 300,
    } as Book;
    const remote = { hash: 'h', title: 'T', author: 'A', updatedAt: 9_000 } as Book;
    expect(mergeBookMetadata(local, remote).groupId).toBe('g1');
  });

  test('an absent remote metadata blob never clears the local description (#5912)', () => {
    const local = {
      hash: 'h',
      title: 'T',
      author: 'A',
      updatedAt: 1,
      metadata: { title: 'T', author: 'A', description: 'A long blurb' },
    } as Book;
    const remote = { hash: 'h', title: 'T', author: 'A', updatedAt: 9_000 } as Book;
    expect(mergeBookMetadata(local, remote).metadata?.description).toBe('A long blurb');
  });

  test('carries remote tags when remote is newer; tag removal propagates', () => {
    const local = { hash: 'h', title: 'T', author: 'A', tags: ['old'], updatedAt: 1 } as Book;
    const tagged = {
      hash: 'h',
      title: 'T',
      author: 'A',
      tags: ['sf', 'fav'],
      updatedAt: 9,
    } as Book;
    expect(mergeBookMetadata(local, tagged).tags).toEqual(['sf', 'fav']);

    const cleared = { hash: 'h', title: 'T', author: 'A', updatedAt: 9 } as Book;
    expect(mergeBookMetadata(local, cleared).tags).toBeUndefined();
  });

  test('keeps every local metadata field (incl. tags) when local is newer', () => {
    const local = { hash: 'h', title: 'L', author: 'L', tags: ['mine'], updatedAt: 9 } as Book;
    const remote = { hash: 'h', title: 'R', author: 'R', tags: ['theirs'], updatedAt: 1 } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.title).toBe('L');
    expect(m.tags).toEqual(['mine']);
    expect(m.updatedAt).toBe(9);
  });

  test('readingStatus merges on its own timestamp even when local metadata is newer (#4634 semantics)', () => {
    // Asymmetric case: this device edited the title AFTER the peer marked
    // the book Finished. Whole-book LWW would drop the status change.
    const local = {
      hash: 'h',
      title: 'Edited locally',
      author: 'A',
      readingStatus: 'reading',
      readingStatusUpdatedAt: 5,
      updatedAt: 20,
    } as Book;
    const remote = {
      hash: 'h',
      title: 'Old title',
      author: 'A',
      readingStatus: 'finished',
      readingStatusUpdatedAt: 15,
      updatedAt: 10,
    } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.readingStatus).toBe('finished');
    expect(m.readingStatusUpdatedAt).toBe(15);
    expect(m.title).toBe('Edited locally');
    expect(m.updatedAt).toBe(20);
  });

  test('keeps the local readingStatus when it is newer, even as remote metadata wins', () => {
    const local = {
      hash: 'h',
      title: 'L',
      author: 'A',
      readingStatus: 'finished',
      readingStatusUpdatedAt: 15,
      updatedAt: 1,
    } as Book;
    const remote = {
      hash: 'h',
      title: 'R',
      author: 'A',
      readingStatus: 'reading',
      readingStatusUpdatedAt: 5,
      updatedAt: 9,
    } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.title).toBe('R');
    expect(m.readingStatus).toBe('finished');
    expect(m.readingStatusUpdatedAt).toBe(15);
  });

  test('merge is idempotent: re-merging the same remote is a no-op', () => {
    const local = {
      hash: 'h',
      title: 'L',
      author: 'A',
      readingStatus: 'reading',
      readingStatusUpdatedAt: 5,
      tags: ['a'],
      updatedAt: 1,
    } as Book;
    const remote = {
      hash: 'h',
      title: 'R',
      author: 'A',
      readingStatus: 'finished',
      readingStatusUpdatedAt: 15,
      tags: ['b'],
      updatedAt: 9,
    } as Book;
    const once = mergeBookMetadata(local, remote);
    const twice = mergeBookMetadata(once, remote);
    expect(twice).toEqual(once);
  });
});

describe('shouldApplyRemoteBookMetadata', () => {
  test('true when only the readingStatus timestamp is newer', () => {
    const local = { updatedAt: 20, readingStatusUpdatedAt: 5 } as Book;
    const remote = { updatedAt: 10, readingStatusUpdatedAt: 15 } as Book;
    expect(shouldApplyRemoteBookMetadata(local, remote)).toBe(true);
  });

  test('true when book metadata is newer, false when neither is', () => {
    expect(shouldApplyRemoteBookMetadata({ updatedAt: 1 } as Book, { updatedAt: 2 } as Book)).toBe(
      true,
    );
    expect(
      shouldApplyRemoteBookMetadata(
        { updatedAt: 2, readingStatusUpdatedAt: 2 } as Book,
        { updatedAt: 2, readingStatusUpdatedAt: 2 } as Book,
      ),
    ).toBe(false);
  });

  test('tombstone on either side disqualifies', () => {
    expect(
      shouldApplyRemoteBookMetadata(
        { updatedAt: 1 } as Book,
        { updatedAt: 9, readingStatusUpdatedAt: 9, deletedAt: 9 } as Book,
      ),
    ).toBe(false);
    expect(
      shouldApplyRemoteBookMetadata(
        { updatedAt: 1, deletedAt: 1 } as Book,
        { updatedAt: 9 } as Book,
      ),
    ).toBe(false);
  });
});

describe('isRemoteBookMetadataNewer', () => {
  test('strictly newer remote only', () => {
    expect(isRemoteBookMetadataNewer({ updatedAt: 1 } as Book, { updatedAt: 2 } as Book)).toBe(
      true,
    );
    expect(isRemoteBookMetadataNewer({ updatedAt: 2 } as Book, { updatedAt: 2 } as Book)).toBe(
      false,
    );
    expect(isRemoteBookMetadataNewer({ updatedAt: 3 } as Book, { updatedAt: 2 } as Book)).toBe(
      false,
    );
  });

  test('tombstone on either side disqualifies', () => {
    expect(
      isRemoteBookMetadataNewer({ updatedAt: 1 } as Book, { updatedAt: 9, deletedAt: 9 } as Book),
    ).toBe(false);
    expect(
      isRemoteBookMetadataNewer({ updatedAt: 1, deletedAt: 1 } as Book, { updatedAt: 9 } as Book),
    ).toBe(false);
  });
});

describe('mergeBookMetadata metadataUpdatedAt clock (issue #5438)', () => {
  test('adopts remote metadata group when its stamp is fresher even though local row is newer', () => {
    // This device read the book (page turns bump updatedAt) after a peer
    // edited the metadata. Whole-row LWW keeps the local row, but the edit
    // must still land.
    const local = {
      hash: 'h',
      title: 'Stale',
      author: 'A',
      tags: ['old'],
      metadata: { title: 'Stale', author: 'A', language: '' },
      updatedAt: 50,
    } as Book;
    const remote = {
      hash: 'h',
      title: 'Edited',
      author: 'B',
      tags: ['news'],
      metadata: { title: 'Edited', author: 'B', language: 'sv' },
      primaryLanguage: 'sv',
      metadataUpdatedAt: 40,
      updatedAt: 40,
    } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.title).toBe('Edited');
    expect(m.author).toBe('B');
    expect(m.tags).toEqual(['news']);
    expect(m.metadata?.language).toBe('sv');
    expect(m.primaryLanguage).toBe('sv');
    expect(m.metadataUpdatedAt).toBe(40);
    expect(m.updatedAt).toBe(50);
  });

  test('keeps the local metadata group when its stamp is fresher and remote row is newer', () => {
    // Reverse race: this device edited after the peer's last page turn.
    const local = {
      hash: 'h',
      title: 'Edited here',
      author: 'B',
      metadata: { title: 'Edited here', author: 'B', language: 'sv' },
      primaryLanguage: 'sv',
      metadataUpdatedAt: 60,
      updatedAt: 60,
    } as Book;
    const remote = {
      hash: 'h',
      title: 'Stale',
      author: 'A',
      metadata: { title: 'Stale', author: 'A', language: '' },
      updatedAt: 90,
    } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.title).toBe('Edited here');
    expect(m.metadata?.language).toBe('sv');
    expect(m.primaryLanguage).toBe('sv');
    expect(m.metadataUpdatedAt).toBe(60);
    expect(m.updatedAt).toBe(90);
  });

  test('keeps which cover was picked, whichever row is newer (#9772)', () => {
    // A reader window saves the row it opened with, read further since the pick.
    const stale = { hash: 'h', title: 'T', author: 'A', updatedAt: 90 } as Book;
    const picked = { ...stale, updatedAt: 50, metadataUpdatedAt: 60, pickedCoverHash: 'custom' };
    expect(mergeBookMetadata(stale, picked).pickedCoverHash).toBe('custom');
    expect(mergeBookMetadata(picked, stale).pickedCoverHash).toBe('custom');
  });

  test('unstamped sides keep whole-row semantics (legacy rows)', () => {
    const local = { hash: 'h', title: 'L', author: 'A', updatedAt: 9 } as Book;
    const remote = { hash: 'h', title: 'R', author: 'A', updatedAt: 1 } as Book;
    expect(mergeBookMetadata(local, remote).title).toBe('L');
  });
});

describe('original filename reconciliation', () => {
  const local: Book = {
    hash: 'pdf-hash',
    format: 'PDF',
    title: 'PowerPoint Presentation',
    sourceTitle: 'Local managed title',
    author: 'Author',
    createdAt: 1,
    updatedAt: 200,
    metadataUpdatedAt: 100,
  };
  const remote: Book = {
    ...local,
    title: 'Device Manual',
    sourceTitle: 'Remote managed title',
    originalFilename: 'Device Manual.PDF',
  };

  test.each([
    ['mergeBookMetadata', mergeBookMetadata],
    ['resolvePublishedBook', resolvePublishedBook],
  ] as const)('%s fills missing provenance without changing title, managed path, or clocks', (_name, merge) => {
    expect(merge(local, remote)).toEqual({ ...local, originalFilename: 'Device Manual.PDF' });
    expect(local.originalFilename).toBeUndefined();
  });

  test.each([
    ['mergeBookMetadata', mergeBookMetadata],
    ['resolvePublishedBook', resolvePublishedBook],
  ] as const)('%s preserves an existing filename and does not invent absent provenance', (_name, merge) => {
    const named = { ...local, originalFilename: 'Original.pdf' };
    expect(merge(named, remote)).toEqual(named);
    expect(merge(local, { ...remote, originalFilename: undefined })).toEqual(local);
  });

  test('Full Sync repairs missing provenance once, without requiring newer clocks', () => {
    expect(isRemoteBookMissingLocally(local, remote)).toBe(true);
    const repaired = mergeBookMetadata(local, remote);
    expect(isRemoteBookMissingLocally(repaired, remote)).toBe(false);
    expect(shouldApplyRemoteBookMetadata(local, remote)).toBe(false);
    expect(isRemoteBookMissingLocally(local, { ...remote, originalFilename: undefined })).toBe(
      false,
    );
    expect(isRemoteBookMissingLocally({ ...local, deletedAt: 300 }, remote)).toBe(false);
    expect(isRemoteBookMissingLocally(local, { ...remote, deletedAt: 300 })).toBe(false);
  });
});

describe('shouldApplyRemoteBookMetadata metadataUpdatedAt clause (issue #5438)', () => {
  test('triggers when only the remote metadata stamp is newer', () => {
    const local = { hash: 'h', title: 'L', author: 'A', updatedAt: 90 } as Book;
    const remote = {
      hash: 'h',
      title: 'R',
      author: 'A',
      updatedAt: 40,
      metadataUpdatedAt: 40,
    } as Book;
    expect(shouldApplyRemoteBookMetadata(local, remote)).toBe(true);
  });
});

describe('cover identity on its own coverUpdatedAt clock (issue #8757)', () => {
  const base = { hash: 'h', title: 'T', author: 'A', format: 'EPUB', createdAt: 1 } as Book;

  test('mergeBookMetadata adopts a newer remote cover even when the local row wins', () => {
    const local = { ...base, updatedAt: 900, coverHash: 'old', coverUpdatedAt: 100 } as Book;
    const remote = { ...base, updatedAt: 200, coverHash: 'new', coverUpdatedAt: 500 } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.coverHash).toBe('new');
    expect(m.coverUpdatedAt).toBe(500);
  });

  test('mergeBookMetadata keeps a newer local cover even when the remote row wins', () => {
    const local = { ...base, updatedAt: 100, coverHash: 'mine', coverUpdatedAt: 800 } as Book;
    const remote = { ...base, updatedAt: 900, coverHash: 'theirs', coverUpdatedAt: 300 } as Book;
    const m = mergeBookMetadata(local, remote);
    expect(m.coverHash).toBe('mine');
    expect(m.coverUpdatedAt).toBe(800);
  });

  test('a cover-only remote edit is a newer remote row', () => {
    const local = { ...base, updatedAt: 900, coverUpdatedAt: 100 } as Book;
    const remote = { ...base, updatedAt: 900, coverUpdatedAt: 500 } as Book;
    expect(shouldApplyRemoteBookMetadata(local, remote)).toBe(true);
    expect(shouldApplyRemoteBookMetadata(remote, local)).toBe(false);
  });

  test('resolvePublishedBook never publishes an older cover over a newer remote one', () => {
    const local = { ...base, updatedAt: 900, coverHash: 'old', coverUpdatedAt: 100 } as Book;
    const remote = { ...base, updatedAt: 200, coverHash: 'new', coverUpdatedAt: 500 } as Book;
    const published = resolvePublishedBook(local, remote);
    expect(published.coverHash).toBe('new');
    expect(published.coverUpdatedAt).toBe(500);
    expect(resolvePublishedBook(remote, local)).toBe(remote);
  });
});
