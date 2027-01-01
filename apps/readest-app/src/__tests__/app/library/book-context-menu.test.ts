// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { getBookContextMenuItemIds } from '@/app/library/utils/libraryUtils';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import { Book } from '@/types/book';

const createBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'hash-1',
  format: 'EPUB',
  title: 'Test Book',
  author: 'Test Author',
  createdAt: 0,
  updatedAt: 0,
  ...overrides,
});

describe('getBookContextMenuItemIds', () => {
  it('returns a deterministic order for a local downloaded book', () => {
    const book = createBook({ downloadedAt: 1 });
    expect(getBookContextMenuItemIds(book)).toEqual([
      'select',
      'group',
      'markFinished',
      'markAbandoned',
      'showDetails',
      'showInFinder',
      'searchGoodreads',
      'upload',
      'share',
      'delete',
    ]);
  });

  it('offers an offline download for Audiobookshelf audiobooks and ebooks (#6256)', () => {
    const audiobook = createBook({ format: 'ABS', filePath: 'abs://srv/item' });
    const ebook = createBook({
      format: 'ABS',
      filePath: 'abs://srv/item',
      metadata: { absMediaType: 'ebook' } as never,
    });
    expect(getBookContextMenuItemIds(audiobook, { absOffline: true })).toContain('offlineDownload');
    expect(getBookContextMenuItemIds(ebook, { absOffline: true })).toContain('offlineDownload');
    // Web builds have nowhere to keep the files.
    expect(getBookContextMenuItemIds(audiobook)).not.toContain('offlineDownload');

    const downloaded = { ...audiobook, absDownloadedAt: 1 };
    const ids = getBookContextMenuItemIds(downloaded, { absOffline: true });
    expect(ids).toContain('offlineRemove');
    expect(ids).not.toContain('offlineDownload');
  });

  it('never offers an offline download for podcasts or regular books', () => {
    const podcast = createBook({
      format: 'ABS',
      filePath: 'abs://srv/item',
      metadata: { absMediaType: 'podcast' } as never,
    });
    const podcastWithoutMirror = createBook({
      format: 'ABS',
      filePath: 'abs://srv/item',
      absMediaType: 'podcast',
    });
    const offlineIds = ['offlineDownload', 'offlineRemove'];
    for (const book of [podcast, podcastWithoutMirror, createBook({ downloadedAt: 1 })]) {
      const ids = getBookContextMenuItemIds(book, { absOffline: true });
      expect(ids.filter((id) => offlineIds.includes(id))).toEqual([]);
    }
  });

  // Its audio stays on the device: the upload queue refuses it, and a share
  // link would open it in the reader (#9153).
  it('offers no upload or share for an imported M4B', () => {
    const m4b = createBook({ format: 'M4B', downloadedAt: 1 });
    const ids = getBookContextMenuItemIds(m4b, { localSend: true });
    expect(ids).not.toContain('upload');
    expect(ids).not.toContain('share');
    expect(ids).toContain('sendNearby');
  });

  it('offers sendNearby for a local book only when LocalSend is enabled', () => {
    const local = createBook({ downloadedAt: 1 });
    expect(getBookContextMenuItemIds(local, { localSend: true })).toContain('sendNearby');
    expect(getBookContextMenuItemIds(local)).not.toContain('sendNearby');
    // Cloud-only books have no local file to send.
    const cloudOnly = createBook({ uploadedAt: 1 });
    expect(getBookContextMenuItemIds(cloudOnly, { localSend: true })).not.toContain('sendNearby');
  });

  it('shows markUnread + markAbandoned + clearStatus for a finished book', () => {
    const book = createBook({ downloadedAt: 1, readingStatus: 'finished' });
    expect(getBookContextMenuItemIds(book)).toEqual([
      'select',
      'group',
      'markUnread',
      'markAbandoned',
      'clearStatus',
      'showDetails',
      'showInFinder',
      'searchGoodreads',
      'upload',
      'share',
      'delete',
    ]);
  });

  it('shows "Mark as Finished" + "Clear Status" for an unread book', () => {
    const book = createBook({ downloadedAt: 1, readingStatus: 'unread' });
    expect(getBookContextMenuItemIds(book)).toEqual([
      'select',
      'group',
      'markFinished',
      'markAbandoned',
      'clearStatus',
      'showDetails',
      'showInFinder',
      'searchGoodreads',
      'upload',
      'share',
      'delete',
    ]);
  });

  it('hides markAbandoned but offers markFinished + clearStatus for an abandoned book', () => {
    const book = createBook({ downloadedAt: 1, readingStatus: 'abandoned' });
    expect(getBookContextMenuItemIds(book)).toEqual([
      'select',
      'group',
      'markFinished',
      'clearStatus',
      'showDetails',
      'showInFinder',
      'searchGoodreads',
      'upload',
      'share',
      'delete',
    ]);
  });

  it('offers Download (not Upload) for a cloud-only book', () => {
    const book = createBook({ uploadedAt: 1 });
    expect(getBookContextMenuItemIds(book)).toEqual([
      'select',
      'group',
      'markFinished',
      'markAbandoned',
      'showDetails',
      'showInFinder',
      'searchGoodreads',
      'download',
      'share',
      'delete',
    ]);
  });

  it.each([
    { bookOrbitSource: 'bookorbit:ebook:1:2' },
    { grimmorySource: 'grimmory:book:1' },
  ])('does not offer Upload for a downloaded book of %o, which stays out of cloud storage', (source) => {
    const book = createBook({
      downloadedAt: 1,
      metadata: { title: 'T', author: 'A', language: 'en', ...source },
    });
    expect(getBookContextMenuItemIds(book)).not.toContain('upload');
  });

  it('omits download/upload/share for a book that is neither downloaded nor uploaded', () => {
    const book = createBook({ filePath: '/some/external/file.epub' });
    expect(getBookContextMenuItemIds(book)).toEqual([
      'select',
      'group',
      'markFinished',
      'markAbandoned',
      'showDetails',
      'showInFinder',
      'searchGoodreads',
      'delete',
    ]);
  });

  // Issue #5307 — a feed subscription has no file anywhere: the cloud has
  // nothing to upload it to and nothing to hand a share link. Offering those
  // actions only produces a failed transfer.
  it('omits download/upload/share for a feed book (issue #5307)', () => {
    const book = createBook({
      downloadedAt: 1,
      url: buildFeedBookUrl('https://www.saastr.com/feed/'),
    });
    expect(getBookContextMenuItemIds(book)).toEqual([
      'select',
      'group',
      'markFinished',
      'markAbandoned',
      'showDetails',
      'showInFinder',
      'searchGoodreads',
      'delete',
    ]);
  });

  it('produces the same order on repeated calls and never duplicates an item (issue #4389)', () => {
    const book = createBook({ downloadedAt: 1, uploadedAt: 1, readingStatus: 'finished' });
    const first = getBookContextMenuItemIds(book);
    const second = getBookContextMenuItemIds(book);
    expect(second).toEqual(first);
    expect(new Set(first).size).toBe(first.length);
  });
});
