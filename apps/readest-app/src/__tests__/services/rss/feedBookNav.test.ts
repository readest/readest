// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { CFI } from '@/libs/document';
import { computeBookNav, findTocItemBS, hydrateBookNav } from '@/services/nav';
import { assignSlots, emptyManifest } from '@/services/rss/feedManifest';
import { makeFeedBook } from '@/services/rss/makeFeedBook';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

describe('the article of a highlight in an RSS feed', () => {
  it('is the one the highlight is in, whatever the slots of the articles', async () => {
    const items = DAYS.map((title, i) => ({
      id: title.toLowerCase(),
      title,
      link: `https://example.org/${title}`,
      publishedAt: `2024-01-0${i + 1}T08:00:00Z`,
      read: false,
    }));
    const url = 'https://example.org/feed';
    const manifest = assignSlots(emptyManifest(url, 'Diary'), { title: 'Diary', items });
    const book = await makeFeedBook(manifest, async (e) => `<p>${e.title}</p>`);
    hydrateBookNav(book, await computeBookNav(book));

    const articles = book.sections.map(({ cfi }) => {
      const highlight = CFI.joinIndir(cfi, 'epubcfi(/4/4,/1:0,/1:3)');
      return findTocItemBS(book.toc!, highlight)?.label;
    });
    expect(articles).toEqual(DAYS);
  });
});
