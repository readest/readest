// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { shouldCheckAsFootnote } from '@/app/reader/utils/footnoteHeuristics';

const parseHtml = (html: string) => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return doc.body;
};

const getAnchorByText = (root: Element, text: string) => {
  for (const a of Array.from(root.querySelectorAll('a'))) {
    if ((a.textContent || '').trim() === text) return a as HTMLAnchorElement;
  }
  throw new Error(`anchor with text "${text}" not found`);
};

describe('shouldCheckAsFootnote', () => {
  it('returns false for non-numeric link text', () => {
    const body = parseHtml('<p>Body text<a href="#x">go here</a> more text</p>');
    const a = getAnchorByText(body, 'go here');
    expect(shouldCheckAsFootnote(a)).toBe(false);
  });

  it('returns true for an isolated short-numeric link in body text', () => {
    const body = parseHtml(
      '<p>The quick brown fox<a href="#n1">1</a> jumps over the lazy dog.</p>',
    );
    const a = getAnchorByText(body, '1');
    expect(shouldCheckAsFootnote(a)).toBe(true);
  });

  it('returns false when the link is part of an inline verse-number list (OSB v2 layout)', () => {
    // Mirrors the in-book "Verses in Chapter 32" TOC layout: a flat list of
    // numeric verse links wrapped in nested spans, separated by commas.
    const body = parseHtml(`
      <p class="calibre34"><span class="calibre6">
        <span><a href="../split_067.html#filepos416575">1</a></span>,
        <span><a href="../split_067.html#filepos416915">2</a></span>,
        <span><a href="../split_067.html#filepos417015">3</a></span>,
        <span><a href="../split_067.html#filepos417238">4</a></span>,
        <span><a href="../split_067.html#filepos417377">5</a></span>
      </span></p>
    `);
    const a = getAnchorByText(body, '1');
    expect(shouldCheckAsFootnote(a)).toBe(false);
  });

  it('returns false when the link is part of a pipe-separated chapter list (OSB v4 layout)', () => {
    // Mirrors the in-book chapter index: <a>1</a> | <a>2</a> | ... | <a>34</a>
    const body = parseHtml(`
      <p>
        <a href="part0030.xhtml">1</a> |
        <a href="part0030.xhtml#a2D14">2</a> |
        <a href="part0030.xhtml#a2D15">3</a> |
        <a href="part0030.xhtml#a1W36">4</a> |
        <a href="part0030.xhtml#a2CPZ">32</a>
      </p>
    `);
    const a = getAnchorByText(body, '32');
    expect(shouldCheckAsFootnote(a)).toBe(false);
  });

  it('still recognises a real footnote marker even when one other footnote sits in the same paragraph', () => {
    // A single body paragraph with two footnote markers is plausible; only
    // 2+ *additional* numeric siblings should disqualify.
    const body = parseHtml(
      '<p>First reference<a href="#n1">1</a> and a second sentence<a href="#n2">2</a> finishes.</p>',
    );
    const a = getAnchorByText(body, '1');
    expect(shouldCheckAsFootnote(a)).toBe(true);
  });

  it('returns false when 2+ sibling numeric links share the container', () => {
    const body = parseHtml('<p>Refs: <a href="#a">1</a> <a href="#b">2</a> <a href="#c">3</a></p>');
    const a = getAnchorByText(body, '1');
    expect(shouldCheckAsFootnote(a)).toBe(false);
  });

  it('recognises bracketed and half-bracketed footnote markers', () => {
    for (const marker of [
      '[1]',
      '(1)',
      '【1】',
      '［1］',
      '（1）',
      '25）',
      '〔1〕',
      '〈1〉',
      '〖2〗',
      '〖10〗',
    ]) {
      const body = parseHtml(`<p>Sample text<a href="#fn">${marker}</a> following text.</p>`);
      const a = getAnchorByText(body, marker);
      expect(shouldCheckAsFootnote(a)).toBe(true);
    }
  });

  it('recognises prefixed footnote markers', () => {
    for (const marker of [
      '（注1）',
      '注1',
      '註1',
      '（註1）',
      '訳注1',
      '訳註1',
      '原注2',
      '編注3',
      '注釈1',
      'Note 1',
      'Notes 2',
      'fn1',
    ]) {
      const body = parseHtml(`<p>Sample text<a href="#fn">${marker}</a> following text.</p>`);
      const a = getAnchorByText(body, marker);
      expect(shouldCheckAsFootnote(a)).toBe(true);
    }
  });

  it('recognises footnote ranges', () => {
    for (const marker of ['61～69）', '72～77）', '1-5', '（1〜3）']) {
      const body = parseHtml(`<p>Sample text<a href="#fn">${marker}</a> following text.</p>`);
      const a = getAnchorByText(body, marker);
      expect(shouldCheckAsFootnote(a)).toBe(true);
    }
  });

  it('recognises full-width numeric digits and circled numbers', () => {
    for (const marker of ['１', '２', '①', '②', '⑳']) {
      const body = parseHtml(`<p>Sample text<a href="#fn">${marker}</a> following text.</p>`);
      const a = getAnchorByText(body, marker);
      expect(shouldCheckAsFootnote(a)).toBe(true);
    }
  });

  it('recognises footnote symbols with optional numbers', () => {
    for (const marker of ['＊', '＊1', '*', '*1', '※', '※1', '†', '†2', '‡']) {
      const body = parseHtml(`<p>Sample text<a href="#fn">${marker}</a> following text.</p>`);
      const a = getAnchorByText(body, marker);
      expect(shouldCheckAsFootnote(a)).toBe(true);
    }
  });

  it('returns false for navigation links, headings, or back-links containing numbers', () => {
    for (const text of [
      '1.1 Note on Terminology',
      'Chapter 1',
      'Section 2',
      '（本文へ戻る）',
      'Back to top',
    ]) {
      const body = parseHtml(`<p>Content <a href="#target">${text}</a> more text.</p>`);
      const a = getAnchorByText(body, text);
      expect(shouldCheckAsFootnote(a)).toBe(false);
    }
  });

  // A chapter with many notes (#10321), and the indexes that look like one.
  describe('with three or more numeric links close together', () => {
    const check = (html: string, marker: string) =>
      shouldCheckAsFootnote(getAnchorByText(parseHtml(html), marker));
    const each = (numbers: number[], html: (n: number) => string) => numbers.map(html).join('');
    const notes = each(
      [1, 2, 3, 4],
      (n) => `<p id="n${n}"><a href="#r${n}">(${n})</a> The text of a note.</p>`,
    );

    it('recognises markers in the text whose notes link back to them', () => {
      const text = each([1, 2, 3], (n) => `<p>Some words<a id="r${n}" href="#n${n}">${n}</a>.</p>`);
      for (const marker of ['1', '2', '3']) expect(check(text + notes, marker)).toBe(true);
    });

    it('recognises a marker when the note links back to the paragraph or to a wrapper', () => {
      const text = `
        <p id="r1">Some words<a href="#n1">1</a>.</p>
        <p>Some words<span id="r2">（<a href="#n2">2</a>）</span>.</p>
        <p>Some words<small><a id="r3" href="ch1.xhtml#n3">3</a></small>.</p>`;
      for (const marker of ['1', '2', '3']) expect(check(text + notes, marker)).toBe(true);
    });

    it('recognises three or more markers in one paragraph of text', () => {
      const text = each([1, 2, 3, 4], (n) => `Some words<a id="r${n}" href="#n${n}">${n}</a>. `);
      expect(check(`<p>${text}</p>${notes}`, '2')).toBe(true);
    });

    it('recognises a marker whose note is an inline anchor or a list item', () => {
      const text = each([1, 2, 3], (n) => `<p>Some words<a id="r${n}" href="#n${n}">${n}</a>.</p>`);
      const inline = each(
        [1, 2, 3],
        (n) => `<p><a id="n${n}" href="#r${n}">(${n})</a> The text of a note.</p>`,
      );
      const list = each([1, 2, 3], (n) => `<li id="n${n}">A note. <a href="#r${n}">↩</a></li>`);
      expect(check(text + inline, '2')).toBe(true);
      expect(check(`${text}<ol>${list}</ol>`, '2')).toBe(true);
    });

    it('keeps an index a list of links when its targets link back to it', () => {
      const verses = each(
        [1, 2, 3, 4],
        (n) => `<p id="n${n}"><a href="#r${n}">(${n})</a> In the beginning.</p>`,
      );
      const perParagraph = each([1, 2, 3], (n) => `<p><a id="r${n}" href="#n${n}">${n}</a></p>`);
      const titled = each(
        [1, 2, 3],
        (n) => `<p><a id="r${n}" href="#n${n}">${n}</a> Title of a chapter</p>`,
      );
      const inline = each([1, 2, 3], (n) => `<a id="r${n}" href="#n${n}">${n}</a>, `);
      expect(check(perParagraph + verses, '2')).toBe(false);
      expect(check(titled + verses, '2')).toBe(false);
      expect(check(`<p>${inline}</p>${verses}`, '2')).toBe(false);
      expect(check(`<p>Verses: ${inline}</p>${verses}`, '1')).toBe(false);
    });

    it('keeps page numbers after words links when the pages do not link back', () => {
      const index = each([1, 2, 3], (n) => `<p>Apples, <a href="#n${n}">${n}</a></p>`);
      const pages = each([1, 2, 3], (n) => `<p>A page<a id="n${n}"></a> of the book.</p>`);
      expect(check(index + pages, '2')).toBe(false);
    });

    it("keeps a note's own link back to the text a link", () => {
      const text = each([1, 2, 3], (n) => `<p>Some words<a id="r${n}" href="#n${n}">${n}</a>.</p>`);
      const linkLast = each(
        [1, 2, 3],
        (n) => `<p id="n${n}">A note. <a href="#r${n}">(${n})</a></p>`,
      );
      expect(check(text + notes, '(2)')).toBe(false);
      expect(check(text + linkLast, '(2)')).toBe(false);
    });

    it('keeps a table of contents links when its headings link back to it', () => {
      const entries = each([1, 2, 3], (n) => `<p id="r${n}">A title <a href="#n${n}">${n}</a></p>`);
      const chapters = each(
        [1, 2, 3],
        (n) => `<h2 id="n${n}"><a href="#r${n}">A title</a></h2><p>Some words.</p>`,
      );
      expect(check(entries + chapters, '2')).toBe(false);
    });

    it('does not take a link for its own note when it has the id of its target elsewhere', () => {
      const index = each(
        [1, 2, 3],
        (n) => `<p>Apples, <a id="n${n}" href="ch5.xhtml#n${n}">${n}</a></p>`,
      );
      expect(check(index, '2')).toBe(false);
    });
  });
});
