import { describe, it, expect, vi } from 'vitest';
import { textWalker } from 'foliate-js/text-walker.js';
import { TTS, getSentences } from 'foliate-js/tts.js';
import { createTTSNodeFilter } from '@/services/tts/nodeFilter';
import { filterSSMLWithLang, parseSSMLMarks } from '@/utils/ssml';

const createHTMLDoc = (bodyHTML: string, attrs: Record<string, string> = {}): Document => {
  const parser = new DOMParser();
  const attrStr = Object.entries(attrs)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join('');
  const html = `<!DOCTYPE html><html${attrStr}><body>${bodyHTML}</body></html>`;
  return parser.parseFromString(html, 'text/html');
};

const createXHTMLDoc = (bodyHTML: string, attrs: Record<string, string> = {}): Document => {
  const parser = new DOMParser();
  const attrStr = Object.entries(attrs)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join('');
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<html${attrStr}><head><title></title></head><body>${bodyHTML}</body></html>`;
  return parser.parseFromString(xml, 'application/xhtml+xml');
};

const createPlainHTMLDoc = (html: string): Document => {
  const parser = new DOMParser();
  return parser.parseFromString(html, 'text/html');
};

/** Strip all XML tags to get plain text content from SSML */
const stripTags = (ssml: string): string => ssml.replace(/<[^>]+\/?>/g, '').trim();

const highlight = vi.fn();

/** The exact filter TTSController passes to TTS. */
const ttsNodeFilter = createTTSNodeFilter();

describe('TTS', () => {
  describe('flat document', () => {
    // A single-file book, or a chunk of one (foliate-js section-chunks.js,
    // which keeps a hidden placeholder for every other top-level element):
    // thousands of blocks directly under <body>.
    it('walks each block from where it starts, not from the top of the body', () => {
      const blocks = 60;
      const doc = createHTMLDoc(
        Array.from({ length: blocks }, (_, i) => `<p>Sentence ${i}. Another one.</p>`).join(''),
      );
      let calls = 0;
      const countingFilter = (node: Node) => {
        calls++;
        return ttsNodeFilter(node);
      };
      const sentences = [...getSentences(doc, textWalker, countingFilter, 'sentence')];
      expect(sentences).toHaveLength(blocks * 2);
      expect(sentences[blocks]!.range.toString()).toBe(`Sentence ${blocks / 2}. `);
      // walking every block from the top visits blocks²/2 nodes
      expect(calls).toBeLessThan(blocks * 20);
    });

    it('creates no range for each empty block it passes', () => {
      // Every live range of a document is updated on each of its mutations,
      // so a range per placeholder slows every later edit, such as inserting
      // the SSML marks of each block.
      const placeholders = (n: number) => '<p data-foliate-chunk="1"></p>'.repeat(n);
      const doc = createHTMLDoc(
        `${placeholders(1000)}<p>First block.</p><p>Second block.</p>${placeholders(1000)}`,
      );
      const createRange = vi.spyOn(doc, 'createRange');
      const sentences = [...getSentences(doc, textWalker, ttsNodeFilter, 'sentence')];
      expect(sentences.map((s) => s.range.toString())).toEqual(['First block.', 'Second block.']);
      expect(createRange.mock.calls.length).toBeLessThan(10);
    });

    it.each([
      ['one kind', ['p']],
      ['headings between paragraphs', ['h3', 'p', 'p']],
      ['two kinds in turn', ['dt', 'dd']],
    ])('does no range work for each placeholder of a run: %s', (_, tags) => {
      const placeholders = tags.map((tag) => `<${tag} data-foliate-chunk="0"></${tag}>`).join('');
      const doc = createHTMLDoc(
        `${placeholders.repeat(500)}<p>First block.</p><p>Second block.</p>`,
      );
      const createRange = vi.spyOn(doc, 'createRange');
      const setEndBefore = vi.spyOn(Range.prototype, 'setEndBefore');
      const sentences = [...getSentences(doc, textWalker, ttsNodeFilter, 'sentence')];
      const rangeEnds = setEndBefore.mock.calls.length;
      setEndBefore.mockRestore();
      expect(sentences.map((s) => s.range.toString())).toEqual(['First block.', 'Second block.']);
      expect(createRange.mock.calls.length).toBeLessThan(10);
      expect(rangeEnds).toBeLessThan(10);
    });

    it.each([
      ['right after it', ''],
      ['after an inline placeholder', '<span data-foliate-chunk="0"></span>'],
    ])('reads inline content that follows a run of placeholders %s', (_, between) => {
      // No block of its own: it is read from the range of the last placeholder
      const placeholders = '<p data-foliate-chunk="0"></p>'.repeat(3);
      const doc = createHTMLDoc(
        `${placeholders}${between}<em>Inline start.</em> Then more.<p>A block.</p>`,
      );
      const sentences = [...getSentences(doc, textWalker, ttsNodeFilter, 'sentence')];
      expect(sentences.map((s) => [s.blockIndex, s.range.toString()])).toEqual([
        [0, 'Inline start. '],
        [0, 'Then more.'],
        [1, 'A block.'],
      ]);
      expect(sentences[0]!.range.startContainer).toBe(doc.querySelector('em')!.firstChild);
      expect(sentences[0]!.range.startOffset).toBe(0);
    });

    it('marks a copy that is not part of the section document', () => {
      // A document updates every one of its live ranges on each mutation, and
      // the read-aloud timeline keeps a range per sentence of the section:
      // inserting the SSML marks of each block into nodes of the section's own
      // document paid for all of them, once per mark.
      const doc = createHTMLDoc('<p>First sentence. Second sentence.</p><p>Third one.</p>');
      const owners = new Set<Document | null>();
      const insertNode = Range.prototype.insertNode;
      const spy = vi.spyOn(Range.prototype, 'insertNode').mockImplementation(function (
        this: Range,
        node: Node,
      ) {
        owners.add(this.startContainer.ownerDocument);
        return insertNode.call(this, node);
      });
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'sentence');
      const ssml = tts.start();
      spy.mockRestore();
      expect(stripTags(ssml!)).toContain('First sentence.');
      expect(owners.size).toBeGreaterThan(0);
      expect(owners.has(doc)).toBe(false);
    });
  });

  describe('plain HTML document', () => {
    it('should init and generate SSML for a plain HTML doc without doctype or lang', () => {
      const doc = createPlainHTMLDoc(`<html><head></head><body><p>Hello world</p></body></html>`);
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Hello world');
    });
  });

  describe('document with lang attribute', () => {
    it('should init and generate SSML with lang on html element', () => {
      const doc = createHTMLDoc('<p>Hello world</p>', { lang: 'en' });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Hello world');
    });

    it('should init and generate SSML with xml:lang on XHTML element', () => {
      const doc = createXHTMLDoc('<p>Hello world</p>', {
        xmlns: 'http://www.w3.org/1999/xhtml',
        'xml:lang': 'en',
      });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Hello world');
    });

    it('should propagate lang into SSML speak element', () => {
      const doc = createHTMLDoc('<p>Hello world</p>', { lang: 'fr' });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(ssml).toContain('xml:lang="fr"');
    });
  });

  describe('document without lang or xml:lang', () => {
    it('should init and generate SSML for HTML doc without any lang', () => {
      const doc = createHTMLDoc('<p>Hello world</p>');
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Hello world');
    });

    it('should init and generate SSML for XHTML doc with xmlns but no lang', () => {
      const doc = createXHTMLDoc('<p>Hello world</p>', {
        xmlns: 'http://www.w3.org/1999/xhtml',
      });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Hello world');
    });

    it('should navigate with next() on doc without lang', () => {
      const doc = createHTMLDoc('<p>First paragraph</p><p>Second paragraph</p>');
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml1 = tts.start();
      const ssml2 = tts.next();

      expect(ssml1).toBeTruthy();
      expect(stripTags(ssml1!)).toContain('First paragraph');
      if (ssml2) {
        expect(stripTags(ssml2)).toContain('Second paragraph');
      }
    });

    it('should generate SSML with sentence granularity on doc without lang', () => {
      const doc = createHTMLDoc('<p>First sentence. Second sentence.</p>');
      const tts = new TTS(doc, textWalker, undefined, highlight, 'sentence');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toContain('First sentence');
    });

    it('should not include xml:lang on speak element when doc has no lang', () => {
      const doc = createHTMLDoc('<p>No lang content</p>');
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      const speakMatch = ssml!.match(/<speak[^>]*>/);
      expect(speakMatch).toBeTruthy();
      expect(speakMatch![0]).not.toContain('xml:lang');
    });
  });

  describe('document without xmlns namespace declarations', () => {
    it('should init and generate SSML for XHTML doc without xmlns', () => {
      // XHTML without xmlns="http://www.w3.org/1999/xhtml" causes doc.body to be null
      const doc = createXHTMLDoc('<p>Hello world</p>');
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Hello world');
    });

    it('should init and generate SSML for XHTML doc without xmlns but with xml:lang', () => {
      const doc = createXHTMLDoc('<p>Hello world</p>', {
        'xml:lang': 'en',
      });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Hello world');
    });

    it('should init and generate SSML for XHTML doc without epub namespace', () => {
      // Missing xmlns:epub="http://www.idpf.org/2007/ops" should not prevent TTS
      const doc = createXHTMLDoc('<p>Hello world</p>', {
        xmlns: 'http://www.w3.org/1999/xhtml',
      });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Hello world');
    });
  });

  describe('document without both lang and xmlns', () => {
    it('should init and generate SSML for bare XHTML doc', () => {
      // No xmlns and no lang: both issues combined
      const doc = createXHTMLDoc('<p>Bare document content</p>');
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Bare document content');
    });

    it('should handle multiple blocks in bare XHTML doc', () => {
      const doc = createXHTMLDoc('<p>First block</p><div>Second block</div><p>Third block</p>');
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml1 = tts.start();
      expect(ssml1).toBeTruthy();

      const ssml2 = tts.next();
      if (ssml2) {
        expect(ssml2).toBeTruthy();
      }
    });
  });

  describe('footnotes', () => {
    /** Collect plain text of every TTS block by walking start()/next(). */
    const collectBlocks = (tts: InstanceType<typeof TTS>): string[] => {
      const blocks: string[] = [];
      let ssml = tts.start();
      while (ssml) {
        blocks.push(stripTags(ssml));
        ssml = tts.next();
      }
      return blocks;
    };

    it('should not read aside footnotes (epub:type) at the end of a chapter', () => {
      const doc = createHTMLDoc(
        '<p>First paragraph of the chapter.</p>' +
          '<p>Second paragraph of the chapter.</p>' +
          '<aside epub:type="footnote" id="fn1"><p>Hidden footnote content.</p></aside>',
      );
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
      const combined = collectBlocks(tts).join(' ');

      expect(combined).toContain('First paragraph');
      expect(combined).toContain('Second paragraph');
      expect(combined).not.toContain('Hidden footnote content');
    });

    it('should not read aside footnotes in a namespaced XHTML doc', () => {
      const doc = createXHTMLDoc(
        '<p>Body text here.</p>' +
          '<aside epub:type="footnote"><p>Namespaced footnote.</p></aside>',
        {
          xmlns: 'http://www.w3.org/1999/xhtml',
          'xmlns:epub': 'http://www.idpf.org/2007/ops',
        },
      );
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
      const combined = collectBlocks(tts).join(' ');

      expect(combined).toContain('Body text here');
      expect(combined).not.toContain('Namespaced footnote');
    });

    it('should not read endnote, note, or rearnote asides', () => {
      for (const type of ['endnote', 'note', 'rearnote']) {
        const doc = createHTMLDoc(
          '<p>Visible paragraph.</p>' +
            `<aside epub:type="${type}"><p>Hidden ${type} text.</p></aside>`,
        );
        const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
        const combined = collectBlocks(tts).join(' ');

        expect(combined).toContain('Visible paragraph');
        expect(combined).not.toContain(`Hidden ${type} text`);
      }
    });

    it('should not read elements with the epubtype-footnote class', () => {
      const doc = createHTMLDoc(
        '<p>Chapter body.</p>' +
          '<aside class="epubtype-footnote" epub:type="footnote">' +
          '<p>Transformed footnote.</p></aside>',
      );
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
      const combined = collectBlocks(tts).join(' ');

      expect(combined).toContain('Chapter body');
      expect(combined).not.toContain('Transformed footnote');
    });

    // #6790: an unlinked note marker such as <sup>17</sup> interrupts the
    // sentence it sits in, like the linked markers the <a> rule skips.
    it('should not read a bare superscript note marker', () => {
      const doc = createHTMLDoc('<p>他停下了脚步<sup>17</sup>，然后转身离开。</p>');
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
      const combined = collectBlocks(tts).join(' ');

      expect(combined).toContain('他停下了脚步');
      expect(combined).toContain('然后转身离开');
      expect(combined).not.toContain('17');
    });

    it('should not read bracketed or starred superscript note markers', () => {
      for (const marker of ['[3]', '(12)', '*', '†']) {
        const doc = createHTMLDoc(`<p>Before the mark<sup>${marker}</sup> and after it.</p>`);
        const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
        const combined = collectBlocks(tts).join(' ');

        expect(combined).toContain('Before the mark');
        expect(combined).toContain('and after it');
        expect(combined).not.toContain(marker);
      }
    });

    it('should still read superscripts that carry words', () => {
      const doc = createHTMLDoc('<p>It was the 1<sup>st</sup> of May.</p>');
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
      const combined = collectBlocks(tts).join(' ');

      expect(combined).toContain('st');
    });

    it('should not read duokan footnote content', () => {
      const doc = createHTMLDoc(
        '<p>Real text.</p>' + '<div class="duokan-footnote-content"><p>Duokan footnote.</p></div>',
      );
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
      const combined = collectBlocks(tts).join(' ');

      expect(combined).toContain('Real text');
      expect(combined).not.toContain('Duokan footnote');
    });

    it('should not leak footnote text into the preceding block', () => {
      const doc = createHTMLDoc(
        '<p>Paragraph before footnote.</p>' +
          '<aside epub:type="footnote"><p>Inline footnote text.</p></aside>' +
          '<p>Paragraph after footnote.</p>',
      );
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
      const blocks = collectBlocks(tts);

      expect(blocks.some((b) => b.includes('Paragraph before footnote'))).toBe(true);
      expect(blocks.some((b) => b.includes('Paragraph after footnote'))).toBe(true);
      for (const block of blocks) {
        expect(block).not.toContain('Inline footnote text');
      }
    });

    it('should still read non-footnote aside elements', () => {
      const doc = createHTMLDoc(
        '<p>Main content.</p>' + '<aside epub:type="sidebar"><p>Sidebar content stays.</p></aside>',
      );
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'word');
      const combined = collectBlocks(tts).join(' ');

      expect(combined).toContain('Main content');
      expect(combined).toContain('Sidebar content stays');
    });

    it('should keep reading footnote text when no node filter is given', () => {
      // getBlocks only skips a block when the filter rejects it; without a
      // filter, behaviour is unchanged (footnote handling lives in the filter).
      const doc = createHTMLDoc(
        '<p>Body paragraph.</p>' +
          '<aside epub:type="footnote"><p>Unfiltered footnote.</p></aside>',
      );
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const combined = collectBlocks(tts).join(' ');

      expect(combined).toContain('Body paragraph');
      expect(combined).toContain('Unfiltered footnote');
    });
  });

  describe('createRejectFilter attributeTokens', () => {
    it('should reject an element whose attribute value contains a token', () => {
      const aside = document.createElement('aside');
      aside.setAttribute('epub:type', 'footnote');
      expect(ttsNodeFilter(aside)).toBe(NodeFilter.FILTER_REJECT);
    });

    it('should match a single token within a space-separated value', () => {
      const aside = document.createElement('aside');
      aside.setAttribute('epub:type', 'bodymatter rearnote');
      expect(ttsNodeFilter(aside)).toBe(NodeFilter.FILTER_REJECT);
    });

    it('should not reject when no token matches', () => {
      const aside = document.createElement('aside');
      aside.setAttribute('epub:type', 'sidebar');
      expect(ttsNodeFilter(aside)).toBe(NodeFilter.FILTER_SKIP);
    });

    it('should not reject when the tag does not match', () => {
      const section = document.createElement('section');
      section.setAttribute('epub:type', 'footnote');
      expect(ttsNodeFilter(section)).toBe(NodeFilter.FILTER_SKIP);
    });

    it('should not reject an element missing the attribute', () => {
      const aside = document.createElement('aside');
      expect(ttsNodeFilter(aside)).toBe(NodeFilter.FILTER_SKIP);
    });
  });

  describe('ruby (furigana) readings', () => {
    const speak = (bodyHTML: string): string => {
      const doc = createHTMLDoc(bodyHTML, { lang: 'ja' });
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'sentence');
      return stripTags(tts.start()!);
    };

    it('speaks a kana reading instead of the bare-text ruby base', () => {
      expect(speak('<p><ruby>数多<rt>あまた</rt></ruby>の星</p>')).toBe('あまたの星');
    });

    it('speaks a kana reading instead of an <rb> ruby base', () => {
      expect(speak('<p><ruby><rb>数多</rb><rt>あまた</rt></ruby>の星</p>')).toBe('あまたの星');
    });

    it('speaks an author-assigned katakana reading', () => {
      expect(speak('<p><ruby>神聖文字<rt>ヒエログリフ</rt></ruby>を読む</p>')).toBe(
        'ヒエログリフを読む',
      );
    });

    it('speaks a gaiji image base through its reading', () => {
      expect(
        speak(
          '<p><ruby><rb><img class="gaiji" src="00007.gif" alt="喰"/></rb><rt>く</rt></ruby>い殺され</p>',
        ),
      ).toBe('くい殺され');
    });

    it('keeps <rp> fallback parentheses out of the speech', () => {
      expect(speak('<p><ruby>数多<rp>(</rp><rt>あまた</rt><rp>)</rp></ruby>の星</p>')).toBe(
        'あまたの星',
      );
    });

    it('keeps speaking the base when the ruby is an emphasis dot', () => {
      expect(speak('<p><ruby>本当<rt>・・</rt></ruby>に読む</p>')).toBe('本当に読む');
    });

    it('keeps speaking the base for a pinyin ruby', () => {
      expect(speak('<p><ruby>学生<rt>xuéshēng</rt></ruby></p>')).toBe('学生');
    });

    it('keeps speaking the base under an injected WordLens gloss', () => {
      expect(
        speak(
          '<p><ruby class="wl-gloss" cfi-skip="">辞書<rt cfi-inert="">じしょ</rt></ruby>を引く</p>',
        ),
      ).toBe('辞書を引く');
    });

    it('anchors the highlight range on the spoken reading', () => {
      const doc = createHTMLDoc('<p><ruby>数多<rt>あまた</rt></ruby>の星</p>', { lang: 'ja' });
      const tts = new TTS(doc, textWalker, ttsNodeFilter, highlight, 'sentence');
      tts.start();
      // The single sentence mark spans the reading through the trailing text,
      // never the muted kanji base.
      const range = tts.getLastRange() ?? tts.setMark('0');
      expect(range).toBeTruthy();
      expect(range!.toString()).not.toContain('数多');
      expect(range!.startContainer.parentElement?.tagName.toLowerCase()).toBe('rt');
    });
  });

  describe('from() selection start', () => {
    // A paragraph whose whole text is one text node (one <span>), so every
    // sentence after the first is a mid-node sub-range — the case where the
    // annotation "Speak from selection" misfired.
    const SENTENCE_DOC =
      '<p><span>First sentence here. Those immortals are going crazy. Last one.</span></p>';

    const makeWordRange = (doc: Document, word: string): Range => {
      const textNode = doc.querySelector('span')!.firstChild as Text;
      const start = textNode.data.indexOf(word);
      const range = doc.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, start + word.length);
      return range;
    };

    it('starts at the sentence that contains a mid-sentence selection', () => {
      const doc = createHTMLDoc(SENTENCE_DOC, { lang: 'en' });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'sentence');
      tts.start();
      const ssml = tts.from(makeWordRange(doc, 'immortals'));

      expect(ssml).toBeTruthy();
      const text = stripTags(ssml!);
      // starts at the selected word's own sentence (not the next one), and the
      // earlier sentence is dropped
      expect(text.startsWith('Those immortals')).toBe(true);
      expect(text).not.toContain('First sentence here');
    });

    it('starts at the sentence when the first word of it is selected', () => {
      const doc = createHTMLDoc(SENTENCE_DOC, { lang: 'en' });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'sentence');
      tts.start();
      const ssml = tts.from(makeWordRange(doc, 'Those'));

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!).startsWith('Those immortals')).toBe(true);
    });

    it('starts at the last sentence when a word in it is selected', () => {
      const doc = createHTMLDoc(SENTENCE_DOC, { lang: 'en' });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'sentence');
      tts.start();
      const ssml = tts.from(makeWordRange(doc, 'Last'));

      expect(ssml).toBeTruthy();
      const text = stripTags(ssml!);
      expect(text.startsWith('Last one')).toBe(true);
      expect(text).not.toContain('immortals');
    });
  });

  describe('translations added during playback', () => {
    it('keeps a mark for the first translated sentence after filtering out source text', () => {
      const doc = createHTMLDoc(
        '<p>Source sentence.<font lang="fr">Phrase traduite une. Phrase traduite deux.</font></p>',
        { lang: 'en' },
      );
      const tts = new TTS(doc, textWalker, undefined, highlight, 'sentence');

      const translatedSSML = filterSSMLWithLang(tts.start()!, 'fr');
      const { plainText, marks } = parseSSMLMarks(translatedSSML);

      expect(plainText).toContain('Phrase traduite une');
      expect(marks).not.toHaveLength(0);
      expect(marks[0]?.offset).toBe(0);
    });

    it('keeps the entire translation around an inline span in another language', () => {
      const doc = createHTMLDoc(
        '<p>Source sentence.<font lang="fr">En passant par <span lang="de">Berlin</span>, nous sommes rentrés.</font></p>',
        { lang: 'en' },
      );
      const tts = new TTS(doc, textWalker, undefined, highlight, 'sentence');

      const translated = filterSSMLWithLang(tts.start()!, 'fr');
      const xml = new DOMParser().parseFromString(translated, 'application/xml');
      expect(xml.querySelector('parsererror')).toBeNull();
      expect(xml.documentElement.textContent).toBe('En passant par Berlin, nous sommes rentrés.');
      expect(xml.querySelector('mark')).not.toBeNull();
    });

    it('keeps the first sentence when a translated paragraph contains multiple sentences', () => {
      const doc = createHTMLDoc(
        '<p>Source sentence.<font lang="ru">О все воинство небесное! О земля! Что дальше?</font></p>',
        { lang: 'en' },
      );
      const tts = new TTS(doc, textWalker, undefined, highlight, 'sentence');

      const translatedSSML = filterSSMLWithLang(tts.start()!, 'ru');
      const { marks } = parseSSMLMarks(translatedSSML);

      expect(marks.map(({ text }) => text)).toEqual([
        'О все воинство небесное! ',
        'О земля! ',
        'Что дальше?',
      ]);
      expect(marks[0]?.offset).toBe(0);
    });
  });

  describe('SSML output correctness', () => {
    it('should produce valid SSML with speak root element', () => {
      const doc = createHTMLDoc('<p>Test content</p>', { lang: 'en' });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(ssml).toContain('<speak');
      expect(ssml).toContain('</speak>');
    });

    it('should include mark elements in SSML output', () => {
      const doc = createHTMLDoc('<p>Some text with words</p>', { lang: 'en' });
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(ssml).toContain('<mark');
    });
  });
});

describe('sentence segmentation', () => {
  const sentencesOf = (text: string, lang = 'en') => {
    const doc = createHTMLDoc(`<p>${text}</p>`, { lang });
    return [...getSentences(doc, textWalker, ttsNodeFilter, 'sentence')].map(({ range }) =>
      range.toString().trim(),
    );
  };

  it('ends a sentence after a short word, capitalised or not', () => {
    expect(
      sentencesOf(
        'Into the world of The Hobbit. Tolkien chose not to. I did it. Then he went to Paris. It rained.',
      ),
    ).toEqual([
      'Into the world of The Hobbit.',
      'Tolkien chose not to.',
      'I did it.',
      'Then he went to Paris.',
      'It rained.',
    ]);
  });

  it('keeps abbreviations and initials inside the sentence', () => {
    expect(
      sentencesOf(
        'Mr. Baggins met Dr. Smith on St. James St. today. J. R. R. Tolkien wrote it, e.g. this one. The end.',
      ),
    ).toEqual([
      'Mr. Baggins met Dr. Smith on St. James St. today.',
      'J. R. R. Tolkien wrote it, e.g. this one.',
      'The end.',
    ]);
  });

  it.each([
    ['“Mr. Bennet, how can you abuse your own children?”', 'en'],
    ['"Dr. Watson, I presume," he said.', 'en'],
    ['‘Mrs. Long told me so.’', 'en'],
    ['It was—Mr. Darcy himself.', 'en'],
    ['He read it (Prof. Lang had not) twice.', 'en'],
    ['“J. R. R. Tolkien wrote it.”', 'en'],
    ['The rates fell (Fig. 3).', 'en'],
    ['“No. 31 Lyon Place, Camberwell.”', 'en'],
    ['»Dr. Müller ist da«, sagte er.', 'de'],
  ])('keeps an abbreviation after an opening quote, bracket or dash inside: %s', (text, lang) => {
    expect(sentencesOf(text, lang)).toEqual([text]);
  });

  it.each([
    [['“No.', 'I will not go.”']],
    [['“No.', 'I won’t.”']],
    [['He took vitamin-C.', 'Then he slept.']],
    [['“DON’T.', 'STOP.”']],
    [["“DON'T.", 'STOP.”']],
    [['He said “Go home.”', 'Mr. Bennet left.']],
    [['“No. 31.', 'He said.”']],
  ])('ends a sentence that only looks like an abbreviation: %j', (sentences) => {
    expect(sentencesOf(sentences.join(' '))).toEqual(sentences);
  });

  it('keeps Romanian abbreviations inside the sentence', () => {
    const text =
      'Dl. Popescu stă pe str. Mihai Eminescu, ap. 12. Biserica Sf. Nicolae e din sec. XIX. Dădu din cap. Apoi plecă.';
    expect(sentencesOf(text, 'ro')).toEqual([
      'Dl. Popescu stă pe str. Mihai Eminescu, ap. 12.',
      'Biserica Sf. Nicolae e din sec. XIX.',
      'Dădu din cap.',
      'Apoi plecă.',
    ]);
    expect(sentencesOf('Vezi art. 5 alin. (2) și cap. XC. Atât.', 'ro')).toEqual([
      'Vezi art. 5 alin. (2) și cap. XC.',
      'Atât.',
    ]);
    expect(sentencesOf('„Dl. Pop și prof. univ. dr. Ion Ene au venit.” Atât.', 'ro')).toEqual([
      '„Dl. Pop și prof. univ. dr. Ion Ene au venit.”',
      'Atât.',
    ]);
  });

  it('ends a sentence after a Romanian word or name that is also an abbreviation', () => {
    expect(sentencesOf('Îl cheamă Alin. Apoi pleacă. Vezi alin. (2). Atât.', 'ro')).toEqual([
      'Îl cheamă Alin.',
      'Apoi pleacă.',
      'Vezi alin. (2).',
      'Atât.',
    ]);
    expect(sentencesOf('Durează 30 sec. Operă de art. Gata.', 'ro')).toEqual([
      'Durează 30 sec.',
      'Operă de art.',
      'Gata.',
    ]);
  });

  // I-a, L-am and I se are how a sentence starts, not numerals.
  it('does not take a Romanian pronoun for a numeral', () => {
    for (const next of [
      'I-a spus că vine.',
      'L-am privit.',
      'V-am auzit.',
      'I se păru.',
      'I s-a dat.',
    ]) {
      expect(sentencesOf(`Dădu din cap. ${next}`, 'ro')).toEqual(['Dădu din cap.', next]);
    }
    for (const text of [
      'Vezi cap. I din lege.',
      'Vezi vol. V.',
      'Vezi cap. I, II.',
      'Vezi vol. I-V.',
      'În 44 î. Hr. și 9 d. Hr. a fost.',
    ]) {
      expect(sentencesOf(text, 'ro')).toEqual([text]);
    }
  });

  it('applies the abbreviations of a language to that language only, whichever code it has', () => {
    const text = 'A venit dl. Pop.';
    for (const lang of ['ro', 'ro-RO', 'ron', 'rum']) {
      expect(sentencesOf(text, lang)).toEqual([text]);
    }
    for (const lang of ['en', 'it', '']) {
      expect(sentencesOf(text, lang)).toEqual(['A venit dl.', 'Pop.']);
    }
  });

  it('knows an abbreviation spelled with a cedilla or a decomposed letter', () => {
    for (const text of ['Pe șos. Kiseleff.', 'Pe şos. Kiseleff.']) {
      expect(sentencesOf(text, 'ro')).toEqual([text]);
      expect(sentencesOf(text.normalize('NFD'), 'ro')).toEqual([text.normalize('NFD')]);
    }
  });

  // #8217: with no space after 。！？ the segmenter ended a sentence after the
  // opening quote or bracket of the next one.
  it('puts an opening quote after a CJK sentence end in the next sentence', () => {
    expect(
      sentencesOf('小家伙正在发脾气，把麦片往墙上摔。“臭小子。”德思礼先生嘟哝了一句。', 'zh'),
    ).toEqual(['小家伙正在发脾气，把麦片往墙上摔。', '“臭小子。”', '德思礼先生嘟哝了一句。']);
    expect(
      sentencesOf(
        '他走了。“（注）这是。”完了。《红楼梦》很好。真的吗？「是的。」走吧！『好』',
        'zh',
      ),
    ).toEqual([
      '他走了。',
      '“（注）这是。”',
      '完了。',
      '《红楼梦》很好。',
      '真的吗？',
      '「是的。」',
      '走吧！',
      '『好』',
    ]);
  });

  it('splits back-to-back quoted lines before the second opening quote', () => {
    expect(sentencesOf('“你好。”“我很好。”他说。', 'zh')).toEqual([
      '“你好。”',
      '“我很好。”',
      '他说。',
    ]);
    expect(sentencesOf('「はい。」「いいえ。」と彼は言った。', 'ja')).toEqual([
      '「はい。」',
      '「いいえ。」',
      'と彼は言った。',
    ]);
  });

  it('leaves closing quotes, and sentences not ended by 。！？, as the segmenter splits them', () => {
    expect(sentencesOf('他说：“好。”他走了。', 'zh')).toEqual(['他说：“好。”', '他走了。']);
    // German closes a quote with “, which is an opening quote elsewhere.
    for (const [text, lang] of [
      ['Er sagte: „Halt.“„Nein.“ Dann ging er.', 'de'],
      ['He said, “Stop.” Then he left.', 'en'],
    ] as const) {
      const segments = new Intl.Segmenter(lang, { granularity: 'sentence' }).segment(text);
      expect(sentencesOf(text, lang)).toEqual([...segments].map(({ segment }) => segment.trim()));
    }
  });
});

// A <br> is skipped, and books often have no space beside it.
describe('line breaks in a paragraph', () => {
  const read = (
    html: string,
    lang: string,
    granularity: 'sentence' | 'word' = 'sentence',
    walk: typeof textWalker = textWalker,
  ) => {
    const doc = createHTMLDoc(`<p>${html}</p>`, { lang });
    const ranges = [...getSentences(doc, walk, ttsNodeFilter, granularity)];
    const tts = new TTS(doc, walk, ttsNodeFilter, highlight, granularity);
    const { marks } = parseSSMLMarks(tts.start()!, lang);
    const spoken = new Map<string, string>();
    for (const { name, text } of marks) spoken.set(name, (spoken.get(name) ?? '') + text);
    return {
      onPage: ranges.map(({ range }) => range.toString().trim()),
      spoken: [...spoken.values()].map((text) => text.trim()),
    };
  };

  it.each([
    ['a chapter title', 'Chapter One<br>The Storm', 'Chapter One The Storm', 'en'],
    ['a verse', '<i>in the morning</i><br/><i>light fell</i>', 'in the morning light fell', 'en'],
    ['two breaks', 'in the morning<br><br>light fell', 'in the morning light fell', 'en'],
    ['a note number', 'the old house<sup>1</sup><br>stood', 'the old house stood', 'en'],
    ['Korean', '제1장<br>폭풍', '제1장 폭풍', 'ko'],
  ])('keeps the words around one apart: %s', (_, html, spoken, lang) => {
    expect(read(html, lang).spoken).toEqual([spoken]);
  });

  it.each([
    [
      'a space that is there',
      'in the morning<br>\n light fell',
      'in the morning  light fell',
      'en',
    ],
    ['a compound', 'a well-<br>known tale', 'a well-known tale', 'en'],
    ['Chinese', '我們走<br>路回家', '我們走路回家', 'zh'],
    ['Japanese', '家に帰<br>った', '家に帰った', 'ja'],
  ])('adds nothing to %s', (_, html, spoken, lang) => {
    expect(read(html, lang).spoken).toEqual([spoken]);
  });

  it('ends a sentence at one', () => {
    const sentences = ['We walked home.', 'Light fell on the roofs.'];
    expect(read(sentences.join('<br>'), 'en')).toEqual({ onPage: sentences, spoken: sentences });
  });

  // As reading by paragraph does: it joins the sentences it is given.
  it('keeps them apart when the text walker joins sentences', () => {
    const joined: typeof textWalker = (x, segment, filter) =>
      textWalker(
        x,
        function* (...args: unknown[]) {
          const [first, ...rest] = [...segment(...args)] as [string, Range][];
          if (!first) return;
          const [name, range] = first;
          const last = rest.at(-1)?.[1] ?? range;
          range.setEnd(last.endContainer, last.endOffset);
          yield [name, range];
        },
        filter,
      );
    const html = 'Chapter One<br>The Storm. We walked home.<br>Light fell.';
    expect(read(html, 'en', 'sentence', joined).spoken).toEqual([
      'Chapter One The Storm. We walked home. Light fell.',
    ]);
  });

  it('reads the words around one one by one', () => {
    expect(read('morning<br>light', 'en', 'word').onPage).toEqual(['morning', 'light']);
  });
});

// Bilingual EPUBs as Immersive Translate exports them: each paragraph ends
// with its translation. Hide Embedded Translation hides those (#8535).
describe('embedded translations', () => {
  const doc = () =>
    createHTMLDoc(
      '<p>In a 2009 address, President Obama issued this challenge.' +
        '<span class="notranslate immersive-translate-target-wrapper" lang="zh-CN"><br>' +
        '<span class="notranslate immersive-translate-target-translation-block-wrapper">' +
        '<span class="notranslate immersive-translate-target-inner">在2009年的一次讲话中，奥巴马总统提出了这一挑战。</span>' +
        '</span></span></p>' +
        '<p>Critical thinking matters.</p>',
    );
  const spoken = (filter: (node: Node) => number) =>
    [...getSentences(doc(), textWalker, filter, 'sentence')].map(({ range }) =>
      range.toString().trim(),
    );

  it('reads them by default', () => {
    expect(spoken(createTTSNodeFilter()).join(' ')).toContain('奥巴马');
  });

  it('skips them while they are hidden, and reads the rest', () => {
    expect(spoken(createTTSNodeFilter({ skipEmbeddedTranslation: true }))).toEqual([
      'In a 2009 address, President Obama issued this challenge.',
      'Critical thinking matters.',
    ]);
  });
});
