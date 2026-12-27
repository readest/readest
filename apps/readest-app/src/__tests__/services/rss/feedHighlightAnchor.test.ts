// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { makeFeedBook } from '@/services/rss/makeFeedBook';
import { CFI } from '@/libs/document';
import type { FeedManifest } from '@/services/rss/feedManifest';

const manifest: FeedManifest = {
  feedUrl: 'u',
  title: 'Blog',
  entries: [{ id: 'a', slot: 42, title: 'A', link: 'https://x/a', read: false }],
};

describe('a highlight in an article whose text is not the one it was made in', () => {
  const cfiFor = (doc: Document, node: Node, start: number, end: number) => {
    const range = doc.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return CFI.joinIndir(CFI.fake.fromIndex(42), CFI.fromRange(range));
  };
  const resolve = async (html: string, quote: string, made = '<p>one</p><p>two words</p>') => {
    const before = await makeFeedBook(manifest, async () => made);
    const doc = await before.sections[0]!.createDocument();
    const text = doc.querySelectorAll('p')[1]!.firstChild!;
    const at = text.textContent!.indexOf(quote);
    const cfi = cfiFor(doc, text, at, at + quote.length);
    const book = await makeFeedBook(
      manifest,
      async () => html,
      (value) => (value === cfi ? quote : undefined),
    );
    const here = await book.sections[0]!.createDocument();
    const { anchor } = book.resolveCFI!(cfi)!;
    return { range: anchor!(here) as Range, here };
  };

  it('stays on its words when a paragraph was added above', async () => {
    const { range } = await resolve('<p>new</p><p>one</p><p>two words</p>', 'words');
    expect(range.toString()).toBe('words');
    expect(range.startContainer.parentElement!.textContent).toBe('two words');
  });

  it('takes the match nearest to its old place', async () => {
    const html = '<p>two words</p><p>new item</p><p>two words</p>';
    const { range, here } = await resolve(html, 'word');
    expect(range.toString()).toBe('word');
    expect(range.startContainer.parentElement).toBe(here.querySelectorAll('p')[2]);
  });

  it('takes the last match when its old place is behind all text', async () => {
    const html = '<section><p>words</p><p>words</p></section><p>- - - - -</p>';
    const { range, here } = await resolve(html, 'words');
    expect(range.startContainer.parentElement).toBe(here.querySelectorAll('p')[1]);
  });

  it('stays where its CFI says while the text there is the same', async () => {
    const same = '<p>words</p><p>two words</p>';
    const { range, here } = await resolve(same, 'words', same);
    expect(range.startContainer.parentElement).toBe(here.querySelectorAll('p')[1]);
  });

  it('keeps its CFI when its words are gone', async () => {
    const { range } = await resolve('<p>one</p><p>all of it rewritten</p>', 'words');
    expect(range).not.toBeNull();
  });
});
