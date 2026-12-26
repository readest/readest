import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertPageToEpub } from '@/services/send/conversion/convertToEpub';

// The markup of a chapter page: an author note that outscores the story, a
// class name containing "rss", and a notice the page's stylesheet hides (#9564).
const paragraphs = (label: string, count: number) =>
  Array.from(
    { length: count },
    (_, i) => `<p>${label} ${i}, thank you, with enough words, commas, and text to score.</p>`,
  ).join('');
const PAGE = `<!DOCTYPE html><html><head><title>Chapter 7 - The Serial | Royal Road</title>
<meta property="og:title" content="Chapter 7 - The Serial"/>
<style>
    .cnX1{
        display: none;
        speak: never;
    }</style></head><body>
<div class="row fic-header"><a href="/fiction/1/the-serial"><h2>The Serial</h2></a><span> by </span>
<h3><a href="/profile/2">Jane Writer</a></h3><h1>Chapter 7</h1></div>
<div class="portlet author-note-portlet"><div class="caption"><a>Follow Author</a></div><div class="portlet-body author-note">${paragraphs('Patron', 40)}</div></div>
<div class="chapter-inner chapter-content">${paragraphs('Story line', 8)}<p class="rsSw0b">The class of this paragraph contains rss.</p>
<p>Back to <a href="/fiction/1/the-serial">the start</a>.</p><span class="cnX1"><br>Hidden notice.<br></span></div>
</body></html>`;

const clip = async (host: string) => {
  const book = await convertPageToEpub(PAGE, `https://${host}/fiction/1/the-serial/chapter/7/b`);
  const { BlobReader, TextWriter, ZipReader } = await import('@zip.js/zip.js');
  const reader = new ZipReader(new BlobReader(book.file));
  const entry = (await reader.getEntries()).find((e) => e.filename === 'OEBPS/chapter1.xhtml');
  if (!entry || entry.directory) throw new Error('chapter1.xhtml missing');
  const chapter = await entry.getData(new TextWriter());
  await reader.close();
  return { ...book, chapter };
};

describe('clipping a Royal Road chapter', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the story, not the longer author note next to it', async () => {
    const { chapter } = await clip('www.royalroad.com');
    expect(chapter).toContain('Story line 7');
    expect(chapter).toContain('contains rss');
    expect(chapter).not.toContain('Patron');
  });

  it("takes the chapter's title and the fiction's author", async () => {
    const { title, author } = await clip('www.royalroad.com');
    expect({ title, author }).toEqual({ title: 'Chapter 7', author: 'Jane Writer' });
  });

  it('leaves out text the page hides, and makes links absolute', async () => {
    const { chapter } = await clip('www.royalroad.com');
    expect(chapter).toContain('href="https://www.royalroad.com/fiction/1/the-serial"');
    expect(chapter).not.toContain('Hidden notice');
  });

  it('leaves other sites with the same markup to Readability', async () => {
    expect((await clip('notroyalroad.com')).chapter).toContain('Patron 39');
  });
});
