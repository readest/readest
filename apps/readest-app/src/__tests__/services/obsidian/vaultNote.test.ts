// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  createVaultNote,
  mergeVaultNote,
  renderHighlight,
  type VaultBook,
  type VaultHighlight,
} from '@/services/obsidian/vaultNote';

const book: VaultBook = {
  hash: 'bookhash1',
  title: 'The Book',
  author: 'Ann Author',
  progress: 12,
  cover: 'bookhash1.png',
};

const CREATED = new Date(2026, 10, 4, 23, 30).getTime();

const hl = (id: string, patch: Partial<VaultHighlight> = {}): VaultHighlight => ({
  id,
  text: `text ${id}`,
  note: '',
  color: 'yellow',
  chapter: 'Chapter 1',
  url: `https://web.readest.com/o/book/bookhash1/annotation/${id}`,
  createdAt: CREATED,
  deleted: false,
  ...patch,
});

const sync = (existing: string, highlights: VaultHighlight[], written = {}) =>
  mergeVaultNote(existing, book, highlights, written);

describe('createVaultNote', () => {
  it('writes the book properties and a Highlights heading', () => {
    expect(createVaultNote(book)).toBe(
      [
        '---',
        'title: "The Book"',
        'author: "Ann Author"',
        'cover: "[[bookhash1.png]]"',
        'progress: 12',
        'readest_book_id: bookhash1',
        'tags:',
        '  - readest',
        '---',
        '',
        '# Highlights',
        '',
      ].join('\n'),
    );
  });

  it('omits cover and progress when unknown', () => {
    const text = createVaultNote({ ...book, cover: null, progress: null });
    expect(text).not.toContain('cover:');
    expect(text).not.toContain('progress:');
  });
});

describe('renderHighlight', () => {
  it('renders a colored quote callout linking back to the annotation', () => {
    expect(
      renderHighlight(hl('a1', { text: 'line one\n\nline two', note: 'my\nthought' }), 'T'),
    ).toBe(
      [
        '> [!quote|yellow] [Chapter 1](https://web.readest.com/o/book/bookhash1/annotation/a1) · 2026-11-04',
        '> line one',
        '>',
        '> line two',
        '>',
        '> > [!note]',
        '> > my',
        '> > thought',
      ].join('\n'),
    );
  });

  it('falls back to the book title, escapes brackets and encodes parentheses', () => {
    const out = renderHighlight(
      hl('a1', { chapter: null, url: 'https://x/a?cfi=epubcfi(%2F6)', color: '#FF00aa' }),
      'A [Book]',
    );
    expect(out.split('\n')[0]).toBe(
      '> [!quote|ff00aa] [A \\[Book\\]](https://x/a?cfi=epubcfi%28%2F6%29) · 2026-11-04',
    );
  });

  it('keeps a multi-line chapter label on the callout line and escapes backslashes', () => {
    const out = renderHighlight(hl('a1', { chapter: ' Part One\n  C:\\ Two ' }), 'T');
    expect(out.split('\n')[0]).toBe(
      '> [!quote|yellow] [Part One C:\\\\ Two](https://web.readest.com/o/book/bookhash1/annotation/a1) · 2026-11-04',
    );
  });

  it('dates the highlight by the local day it was made', () => {
    // Away from UTC, one of these two falls on another day in UTC.
    const header = (createdAt: number) =>
      renderHighlight(hl('a1', { createdAt }), 'T').split('\n')[0];
    expect(header(new Date(2026, 1, 1, 0, 30).getTime())).toMatch(/\) · 2026-02-01$/);
    expect(header(new Date(2026, 0, 31, 23, 30).getTime())).toMatch(/\) · 2026-01-31$/);
  });

  it('leaves the date out when the highlight has none', () => {
    const out = renderHighlight(hl('a1', { createdAt: 0 }), 'T');
    expect(out.split('\n')[0]).toBe(
      '> [!quote|yellow] [Chapter 1](https://web.readest.com/o/book/bookhash1/annotation/a1)',
    );
  });
});

describe('mergeVaultNote', () => {
  it('adds highlights in order, each followed by its block id', () => {
    const { text, written } = sync(createVaultNote(book), [hl('a1'), hl('a2')]);
    expect(
      text.endsWith(
        [
          '# Highlights',
          '',
          renderHighlight(hl('a1'), book.title),
          '',
          '^rd-a1',
          '',
          renderHighlight(hl('a2'), book.title),
          '',
          '^rd-a2',
          '',
        ].join('\n'),
      ),
    ).toBe(true);
    expect(Object.keys(written)).toEqual(['a1', 'a2']);
  });

  it('is a no-op on a second sync and keeps text and properties the user added', () => {
    const first = sync(createVaultNote(book), [hl('a1'), hl('a2')]);
    const edited = first.text
      .replace('tags:', 'rating: 5\ntags:')
      .replace('^rd-a1\n', '^rd-a1\n\nMy reflection between highlights.\n')
      .concat('\n## My Notes\n\nWritten in Obsidian.\n');
    const second = sync(edited, [hl('a1'), hl('a2')], first.written);
    expect(second.text).toBe(edited);
  });

  it('updates a block the user has not touched, keeping its block id', () => {
    const first = sync(createVaultNote(book), [hl('a1')]);
    const { text } = sync(first.text, [hl('a1', { note: 'added later' })], first.written);
    expect(text).toContain('> > added later\n\n^rd-a1');
    expect(text).not.toContain('> text a1\n\n^rd-a1');
  });

  it('adds the date to a block written without one, unless the user edited it', () => {
    const undated = sync(createVaultNote(book), [
      hl('a1', { createdAt: 0 }),
      hl('a2', { createdAt: 0 }),
    ]);
    const edited = undated.text.replace('> text a2', '> text a2 (mine)');
    const { text } = sync(edited, [hl('a1'), hl('a2')], undated.written);
    expect(text).toContain('/annotation/a1) · 2026-11-04\n> text a1\n');
    expect(text).toContain('/annotation/a2)\n> text a2 (mine)\n');
  });

  it('adopts an undated block on a device with no record of it, unless the user edited it', () => {
    const undated = sync(createVaultNote(book), [
      hl('a1', { createdAt: 0 }),
      hl('a2', { createdAt: 0 }),
    ]);
    const edited = undated.text.replace('> text a2', '> text a2 (mine)');
    const { text, written } = sync(edited, [hl('a1'), hl('a2')], {});
    expect(text).toContain('/annotation/a1) · 2026-11-04\n> text a1\n');
    expect(text).toContain('/annotation/a2)\n> text a2 (mine)\n');
    expect(Object.keys(written)).toEqual(['a1']);
  });

  it('adopts an unchanged legacy web-link block and rewrites it to the app link', () => {
    const legacy = sync(createVaultNote(book), [hl('a1'), hl('a2')]);
    const edited = legacy.text.replace('> text a2', '> text a2 (mine)');
    const appLink = (id: string) => ({
      url: `readest://book/bookhash1/annotation/${id}`,
      legacyUrl: `https://web.readest.com/o/book/bookhash1/annotation/${id}`,
    });
    const { text, written, changed } = sync(
      edited,
      [hl('a1', appLink('a1')), hl('a2', appLink('a2'))],
      {},
    );
    expect(text).toContain('[Chapter 1](readest://book/bookhash1/annotation/a1) · 2026-11-04');
    // The user-edited block is not adopted and keeps its legacy link.
    expect(text).toContain('https://web.readest.com/o/book/bookhash1/annotation/a2');
    expect(text).toContain('> text a2 (mine)');
    expect(Object.keys(written)).toEqual(['a1']);
    expect(changed).toBe(1);
    // Once adopted, later note edits sync again.
    const updated = sync(text, [hl('a1', { ...appLink('a1'), note: 'later' })], written);
    expect(updated.text).toContain('> > later');
  });

  it('does not adopt a legacy block whose date the user edited', () => {
    const legacy = sync(createVaultNote(book), [hl('a1')]);
    const edited = legacy.text.replace(' · 2026-11-04', ' · 2026-11-05');
    expect(edited).not.toBe(legacy.text);
    const appLink = {
      url: 'readest://book/bookhash1/annotation/a1',
      legacyUrl: 'https://web.readest.com/o/book/bookhash1/annotation/a1',
    };
    const { text, written, changed } = sync(edited, [hl('a1', appLink)], {});
    expect(text).toBe(edited);
    expect(written).toEqual({});
    expect(changed).toBe(0);
    // And deleting the highlight in Readest leaves the callout alone.
    const deleted = sync(text, [hl('a1', { ...appLink, deleted: true })], written);
    expect(deleted.text).toBe(edited);
  });

  it('keeps the day of a block it owns when this device would date it differently', () => {
    // Same highlight, seen from a time zone where it falls on the day before.
    const elsewhere = { createdAt: new Date(2026, 10, 3, 23, 30).getTime() };
    const first = sync(createVaultNote(book), [hl('a1')]);

    const moved = sync(first.text, [hl('a1', { ...elsewhere, note: 'n' })], first.written);
    expect(moved.text).toContain('/annotation/a1) · 2026-11-04\n> text a1\n');
    expect(moved.text).toContain('> > n\n\n^rd-a1');

    // A device with no record leaves it to the device that wrote it.
    const other = sync(first.text, [hl('a1', elsewhere)], {});
    expect(other.text).toBe(first.text);
    expect(other.written).toEqual({});
  });

  it('leaves a block whose date the user edited through updates and deletes', () => {
    const first = sync(createVaultNote(book), [hl('a1')]);
    const edited = first.text.replace(' · 2026-11-04', ' · 2026-11-05');
    expect(edited).not.toBe(first.text);

    const opened = sync(edited, [hl('a1')], first.written);
    expect(opened.text).toBe(edited);
    const updated = sync(edited, [hl('a1', { note: 'n' })], opened.written);
    expect(updated.text).toBe(edited);
    const deleted = sync(edited, [hl('a1', { deleted: true })], updated.written);
    expect(deleted.text).toBe(edited);
  });

  it('leaves a block the user edited', () => {
    const first = sync(createVaultNote(book), [hl('a1')]);
    const edited = first.text.replace('> text a1', '> text a1 (my edit)');
    const { text } = sync(edited, [hl('a1', { note: 'added later' })], first.written);
    expect(text).toBe(edited);
  });

  it('does not bring back a block the user deleted', () => {
    const first = sync(createVaultNote(book), [hl('a1'), hl('a2')]);
    const removed = first.text.replace(
      `${renderHighlight(hl('a1'), book.title)}\n\n^rd-a1\n\n`,
      '',
    );
    const { text } = sync(removed, [hl('a1'), hl('a2')], first.written);
    expect(text).toBe(removed);
  });

  it('removes an untouched block deleted in Readest but keeps an edited one', () => {
    const first = sync(createVaultNote(book), [hl('a1'), hl('a2'), hl('a3')]);
    const edited = first.text.replace('> text a3', '> text a3 (mine)');
    const { text, written } = sync(
      edited,
      [hl('a1', { deleted: true }), hl('a2'), hl('a3', { deleted: true })],
      first.written,
    );
    expect(text).not.toContain('^rd-a1');
    expect(text).toContain('# Highlights\n\n> [!quote|yellow]');
    expect(text).toContain('> text a3 (mine)\n\n^rd-a3');
    expect(Object.keys(written)).toEqual(['a2']);
  });

  it('inserts a new highlight between existing ones, before text that follows them', () => {
    const first = sync(createVaultNote(book), [hl('a1'), hl('a3')]);
    const withNotes = `${first.text}\n## My Notes\n\nmine\n`;
    const { text } = sync(withNotes, [hl('a1'), hl('a2'), hl('a3')], first.written);
    const order = ['^rd-a1', '^rd-a2', '^rd-a3', '## My Notes'].map((s) => text.indexOf(s));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(-1);
    expect(text).toContain('^rd-a1\n\n> [!quote');
    expect(text).toContain('^rd-a2\n\n> [!quote');
  });

  it('adopts matching blocks written on another device without a record', () => {
    const fromOtherDevice = sync(createVaultNote(book), [hl('a1'), hl('a2')]);
    const edited = fromOtherDevice.text.replace('> text a2', '> text a2 (mine)');
    const { text, written } = sync(edited, [hl('a1'), hl('a2', { note: 'n' })], {});
    expect(text).toBe(edited);
    expect(Object.keys(written)).toEqual(['a1']);
  });

  it('refreshes the progress property', () => {
    const first = sync(createVaultNote(book), [hl('a1')]);
    const { text } = mergeVaultNote(
      first.text,
      { ...book, progress: 80 },
      [hl('a1')],
      first.written,
    );
    expect(text).toContain('\nprogress: 80\n');
    expect(text).not.toContain('progress: 12');
  });

  it('adds the progress property to a note created before progress was known', () => {
    const first = sync(createVaultNote({ ...book, progress: null }), [hl('a1')]);
    const { text } = sync(first.text, [hl('a1')], first.written);
    expect(text).toContain('\nprogress: 12\nreadest_book_id: bookhash1\n');
  });

  it('updates a quoted progress key instead of adding a second one', () => {
    const first = sync(createVaultNote(book), [hl('a1')]);
    const quoted = first.text.replace('progress: 12', '"progress": 20');
    const { text } = sync(quoted, [hl('a1')], first.written);
    expect(text.match(/progress/g)).toHaveLength(1);
    expect(text).toContain('\nprogress: 12\n');
  });

  describe('changed', () => {
    it('counts the blocks a sync added, rewrote or removed', () => {
      const added = sync(createVaultNote(book), [hl('a1'), hl('a2')]);
      expect(added.changed).toBe(2);

      const rewritten = sync(added.text, [hl('a1', { note: 'n' }), hl('a2')], added.written);
      expect(rewritten.changed).toBe(1);

      const removed = sync(
        rewritten.text,
        [hl('a1', { note: 'n', deleted: true }), hl('a2')],
        rewritten.written,
      );
      expect(removed.changed).toBe(1);
    });

    it('leaves out blocks with nothing to do and blocks the user owns', () => {
      const first = sync(createVaultNote(book), [hl('a1'), hl('a2')]);
      expect(sync(first.text, [hl('a1'), hl('a2')], first.written).changed).toBe(0);

      const edited = first.text.replace('text a1', 'my own words');
      expect(edited).not.toBe(first.text);
      expect(sync(edited, [hl('a1', { note: 'n' }), hl('a2')], first.written).changed).toBe(0);
    });
  });
});
