import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { resolve, join } from 'path';
import { textWalker } from 'foliate-js/text-walker.js';
import { TTS, getSentences } from 'foliate-js/tts.js';
import { createRejectFilter } from '@/utils/node';
import { createTTSNodeFilter } from '@/services/tts/nodeFilter';
import {
  computeWordOffsets,
  getTextSubRange,
  rangeTextExcludingInert,
} from '@/services/tts/wordHighlight';
import { DocumentLoader } from '@/libs/document';
import type { BookDoc } from '@/libs/document';

// The @pdfjs alias in vitest.config.mts resolves to public/vendor/pdfjs,
// mirroring the runtime that foliate-js/pdf.js loads from `makePDF()`.
const vendorDir = join(process.cwd(), 'public/vendor');

/** Strip all XML/SSML tags to get plain text content */
const stripTags = (ssml: string): string => ssml.replace(/<[^>]+\/?>/g, '').trim();

const highlight = vi.fn();

/**
 * Build a document that mimics a rendered PDF page with text layer,
 * matching the structure that pdf.js produces in the iframe.
 * When withLineBreaks is true, inserts <br> between spans (matching real PDF.js output).
 */
const createPDFTextLayerDoc = (
  textSpans: string[],
  annotationText?: string,
  withLineBreaks?: boolean,
): Document => {
  const parser = new DOMParser();
  const separator = withLineBreaks ? '<br>' : '';
  const spans = textSpans.map((t) => `<span>${t}</span>`).join(separator);
  const annotation = annotationText
    ? `<div class="annotationLayer"><a href="#">${annotationText}</a></div>`
    : '<div class="annotationLayer"></div>';
  const html =
    `<!DOCTYPE html><html lang="en">` +
    `<body>` +
    `<div id="canvas"><canvas></canvas></div>` +
    `<div class="textLayer">${spans}</div>` +
    `${annotation}` +
    `</body></html>`;
  return parser.parseFromString(html, 'text/html');
};

/** Node filter matching what TTSController uses for PDFs */
const pdfNodeFilter = createRejectFilter({
  tags: ['rt', 'canvas', 'br'],
  classes: ['annotationLayer'],
  contents: [{ tag: 'a', content: /^[\[\(]?[\*\d]+[\)\]]?$/ }],
});

describe('PDF TTS', () => {
  describe('TTS with PDF text layer document', () => {
    it('should generate SSML from text layer spans', () => {
      const doc = createPDFTextLayerDoc(['Alice was beginning to get very ', 'tired of sitting']);
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      const text = stripTags(ssml!);
      expect(text).toContain('Alice');
      expect(text).toContain('tired');
    });

    it('should filter out canvas content', () => {
      const doc = createPDFTextLayerDoc(['Hello world']);
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!)).toBe('Hello world');
    });

    it('should filter out annotation layer text', () => {
      const doc = createPDFTextLayerDoc(['Main text content'], 'Link annotation text');
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');

      const allText: string[] = [];
      let ssml = tts.start();
      while (ssml) {
        allText.push(stripTags(ssml));
        ssml = tts.next();
      }
      const combined = allText.join(' ');

      expect(combined).toContain('Main text content');
      expect(combined).not.toContain('Link annotation text');
    });

    it('should produce valid SSML with speak root element', () => {
      const doc = createPDFTextLayerDoc(['Test content']);
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(ssml).toContain('<speak');
      expect(ssml).toContain('</speak>');
    });

    it('should include mark elements in SSML output', () => {
      const doc = createPDFTextLayerDoc(['Some text with multiple words']);
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(ssml).toContain('<mark');
    });
  });

  describe('TTS with PDF line breaks (br elements)', () => {
    it('should not produce SSML break elements for br tags in PDF text layer', () => {
      const doc = createPDFTextLayerDoc(
        ['Alice was beginning to get very ', 'tired of sitting by her sister '],
        undefined,
        true,
      );
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      // The SSML should NOT contain <break> elements for PDF line breaks
      expect(ssml).not.toMatch(/<break\s*\/?\s*>/);
      // But the text should still be continuous
      const text = stripTags(ssml!);
      expect(text).toContain('Alice');
      expect(text).toContain('tired');
    });

    it('should read through PDF line breaks without interruption', () => {
      const doc = createPDFTextLayerDoc(
        [
          'This is the first line of a paragraph ',
          'and this continues on the second line ',
          'ending on the third line.',
        ],
        undefined,
        true,
      );
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      const text = stripTags(ssml!);
      // All text should be in a single block without breaks
      expect(text).toContain('first line');
      expect(text).toContain('second line');
      expect(text).toContain('third line');
      // No SSML break elements
      expect(ssml).not.toMatch(/<break\s*\/?\s*>/);
    });
  });

  describe('PDF sentence-level block splitting', () => {
    it('should split multiple sentences into separate TTS blocks', () => {
      const doc = createPDFTextLayerDoc([
        'Alice was beginning to get very tired. ',
        'She had nothing to do. ',
        'The day was warm and sunny.',
      ]);
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');

      const blocks: string[] = [];
      let ssml = tts.start();
      while (ssml) {
        blocks.push(stripTags(ssml));
        ssml = tts.next();
      }

      // Each sentence should be its own block
      expect(blocks.length).toBe(3);
      expect(blocks[0]).toContain('Alice was beginning');
      expect(blocks[1]).toContain('She had nothing');
      expect(blocks[2]).toContain('The day was warm');
    });

    it('should handle sentences that span across multiple spans', () => {
      const doc = createPDFTextLayerDoc([
        'Alice was beginning to get very ',
        'tired of sitting by her sister. She had ',
        'nothing to do.',
      ]);
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');

      const blocks: string[] = [];
      let ssml = tts.start();
      while (ssml) {
        blocks.push(stripTags(ssml));
        ssml = tts.next();
      }

      expect(blocks.length).toBe(2);
      expect(blocks[0]).toContain('tired of sitting');
      expect(blocks[1]).toContain('nothing to do');
    });

    it('should handle a single sentence as one block', () => {
      const doc = createPDFTextLayerDoc(['Just one sentence here.']);
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');

      const blocks: string[] = [];
      let ssml = tts.start();
      while (ssml) {
        blocks.push(stripTags(ssml));
        ssml = tts.next();
      }

      expect(blocks.length).toBe(1);
      expect(blocks[0]).toContain('Just one sentence here');
    });

    it('should handle sentences with br elements between lines', () => {
      const doc = createPDFTextLayerDoc(
        [
          'First sentence on line one. ',
          'Second sentence starts here ',
          'and continues on line three.',
        ],
        undefined,
        true,
      );
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');

      const blocks: string[] = [];
      let ssml = tts.start();
      while (ssml) {
        const text = stripTags(ssml);
        blocks.push(text);
        // No break elements in any block
        expect(ssml).not.toMatch(/<break\s*\/?\s*>/);
        ssml = tts.next();
      }

      expect(blocks.length).toBe(2);
      expect(blocks[0]).toContain('First sentence');
      expect(blocks[1]).toContain('Second sentence');
      expect(blocks[1]).toContain('line three');
    });

    it('should produce word marks within each sentence block', () => {
      const doc = createPDFTextLayerDoc(['Hello world. Goodbye world.']);
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');

      const ssml = tts.start();
      expect(ssml).toBeTruthy();
      expect(ssml).toContain('<mark');
      expect(stripTags(ssml!)).toContain('Hello');
      expect(stripTags(ssml!)).not.toContain('Goodbye');

      const ssml2 = tts.next();
      expect(ssml2).toBeTruthy();
      expect(ssml2).toContain('<mark');
      expect(stripTags(ssml2!)).toContain('Goodbye');
    });

    it('should align marks with sentence text when sentence spans multiple spans', () => {
      // Sentence boundary falls in the middle of span 2:
      // "Alice was beginning to get " + "very tired. She had nothing " + "to do."
      // Sentence 1: "Alice was beginning to get very tired. "
      // Sentence 2: "She had nothing to do."
      const doc = createPDFTextLayerDoc([
        'Alice was beginning to get ',
        'very tired. She had nothing ',
        'to do.',
      ]);
      const tts = new TTS(doc, textWalker, pdfNodeFilter, highlight, 'word');

      const ssml1 = tts.start();
      expect(ssml1).toBeTruthy();
      const text1 = stripTags(ssml1!);
      // First block must contain ONLY sentence 1 words
      expect(text1).toContain('Alice');
      expect(text1).toContain('tired');
      expect(text1).not.toContain('She');
      expect(text1).not.toContain('nothing');

      const ssml2 = tts.next();
      expect(ssml2).toBeTruthy();
      const text2 = stripTags(ssml2!);
      // Second block must contain ONLY sentence 2 words
      expect(text2).toContain('She');
      expect(text2).toContain('nothing');
      expect(text2).not.toContain('Alice');
      expect(text2).not.toContain('tired');
    });
  });

  // pdf.js ends a printed line with a <br> and no space (#6935): text items
  // of Metaontology.pdf, page 64, as `getTextContent()` returns them.
  describe('TTS across wrapped PDF lines', () => {
    const createWrappedPDFDoc = (lines: string[][]): Document => {
      const html = lines
        .map((spans) => spans.map((t) => `<span role="presentation">${t}</span>`).join(''))
        .join('<br role="presentation">');
      return new DOMParser().parseFromString(
        `<!DOCTYPE html><html lang="en"><body><div id="canvas"><canvas></canvas></div>` +
          `<div class="textLayer">${html}</div><div class="annotationLayer"></div></body></html>`,
        'text/html',
      );
    };

    const readAll = (doc: Document) => {
      const tts = new TTS(doc, textWalker, createTTSNodeFilter(), highlight, 'word');
      const blocks: string[] = [];
      for (let ssml = tts.start(); ssml; ssml = tts.next()) blocks.push(ssml);
      return blocks;
    };

    it('reads the words on either side of a line break as two words', () => {
      const doc = createWrappedPDFDoc([
        [
          'Ontological pluralism is the view that every ideal language is a quanti',
          'fi',
          'ed language',
        ],
        ['that has multiple primitive existential quanti', 'fi', 'ers in it.'],
      ]);
      const text = readAll(doc).map(stripTags).join(' ');
      expect(text).toContain('quantified language that has');
      expect(text).not.toContain('languagethat');
    });

    it('ends a sentence at a line break after its full stop', () => {
      const doc = createWrappedPDFDoc([
        ['ideal, contrary to this version of quanti', 'fi', 'er variantism.'],
        ['Javier-Castellanos (2019: section IV) suggests that we need to rethink the'],
      ]);
      const blocks = readAll(doc).map(stripTags);
      expect(blocks).toHaveLength(2);
      expect(blocks[1]).toMatch(/^Javier-Castellanos/);
    });

    it('reads a word hyphenated across lines whole, as one word', () => {
      const doc = createWrappedPDFDoc([
        ['Javier-Castellanos suggests instead that the ideality of a language is explanator-'],
        ['ily primary; an expression is perfectly natural.'],
      ]);
      const [ssml] = readAll(doc);
      expect(stripTags(ssml!)).toContain('is explanatorily primary');
      // One word mark for the whole word, so it is highlighted as one.
      expect(ssml).toMatch(/<mark name="\d+"\/>explanatorily/);
    });

    it('finds the spoken words around and across a line-end hyphen on the page', () => {
      const doc = createWrappedPDFDoc([
        ['the ideality of a language is explanator-'],
        ['ily primary; an expression is natural.'],
      ]);
      const { range } = [...getSentences(doc, textWalker, createTTSNodeFilter())][0]!;
      const words = ['is', 'explanatorily', 'primary'];
      const found = computeWordOffsets(rangeTextExcludingInert(range), words).map(
        (word) => word && getTextSubRange(range, word.start, word.end)?.toString(),
      );
      // The highlight covers the hyphen, which the voice does not say.
      expect(found).toEqual(['is', 'explanator-ily', 'primary']);
    });

    it('keeps the hyphen before a capitalised continuation', () => {
      const doc = createWrappedPDFDoc([
        ['some versions of quanti', 'fi', 'er variantism are inconsistent. Javier-'],
        ['Castellanos (2019: 288) notes that some versions of post-'],
        ['Marxist views differ.'],
      ]);
      const text = readAll(doc).map(stripTags).join(' ');
      expect(text).toContain('Javier-Castellanos (2019: 288)');
      expect(text).toContain('post-Marxist views');
    });

    it('leaves a line that already ends in a space, and CJK lines, as they are', () => {
      const doc = createWrappedPDFDoc([
        ['Alice was beginning to get very '],
        ['tired of sitting.'],
      ]);
      expect(readAll(doc).map(stripTags)).toEqual([
        'Alice was beginning to get very tired of sitting.',
      ]);
      const cjk = createWrappedPDFDoc([['这是第一行'], ['和第二行。']]);
      expect(readAll(cjk).map(stripTags).join('')).toBe('这是第一行和第二行。');
    });

    it('starts a CJK sentence at its opening quote (#8217)', () => {
      const doc = createWrappedPDFDoc([
        ['小家伙正在发脾气，把麦片往墙上摔。“臭小子。”'],
        ['德思礼先生嘟哝了一句。'],
      ]);
      expect(readAll(doc).map(stripTags)).toEqual([
        '小家伙正在发脾气，把麦片往墙上摔。',
        '“臭小子。”',
        '德思礼先生嘟哝了一句。',
      ]);
    });

    it('keeps a title, initials and dotted capitals in their sentence', () => {
      const doc = createWrappedPDFDoc([
        ['Dr. Smith met J. R. R. Tolkien in the U.S. Army. Then Mr.'],
        ['Jones left. I did it. Then I left.'],
      ]);
      const tts = new TTS(doc, textWalker, createTTSNodeFilter(), highlight, 'sentence');
      const blocks: string[] = [];
      for (let ssml = tts.start(); ssml; ssml = tts.next()) blocks.push(stripTags(ssml));
      expect(blocks).toEqual([
        'Dr. Smith met J. R. R. Tolkien in the U.S. Army.',
        'Then Mr. Jones left.',
        'I did it.',
        'Then I left.',
      ]);
    });

    it('keeps a Romanian abbreviation in its sentence', () => {
      const doc = createWrappedPDFDoc([
        ['Dl. Pop stă pe str. Mihai Eminescu nr.'],
        ['5. Îl cheamă Alin. Apoi pleacă.'],
      ]);
      doc.documentElement.lang = 'ro';
      const tts = new TTS(doc, textWalker, createTTSNodeFilter(), highlight, 'sentence');
      const blocks: string[] = [];
      for (let ssml = tts.start(); ssml; ssml = tts.next()) blocks.push(stripTags(ssml));
      expect(blocks).toEqual([
        'Dl. Pop stă pe str. Mihai Eminescu nr. 5.',
        'Îl cheamă Alin.',
        'Apoi pleacă.',
      ]);
    });

    it('reads the same text when the page is read aloud again', () => {
      const doc = createWrappedPDFDoc([
        ['the ideality of a language is explanator-'],
        ['ily primary and every ideal language'],
        ['that has quantifiers.'],
      ]);
      const first = readAll(doc);
      expect(readAll(doc)).toEqual(first);
      expect(stripTags(first.join(' '))).toContain(
        'explanatorily primary and every ideal language that has',
      );
    });
  });

  describe('PDF node filter', () => {
    it('should reject canvas elements', () => {
      const canvas = document.createElement('canvas');
      expect(pdfNodeFilter(canvas)).toBe(NodeFilter.FILTER_REJECT);
    });

    it('should reject annotationLayer elements', () => {
      const div = document.createElement('div');
      div.className = 'annotationLayer';
      expect(pdfNodeFilter(div)).toBe(NodeFilter.FILTER_REJECT);
    });

    it('should reject rt elements', () => {
      const rt = document.createElement('rt');
      expect(pdfNodeFilter(rt)).toBe(NodeFilter.FILTER_REJECT);
    });

    it('should skip regular div elements', () => {
      const div = document.createElement('div');
      div.className = 'textLayer';
      expect(pdfNodeFilter(div)).toBe(NodeFilter.FILTER_SKIP);
    });

    it('should accept text nodes', () => {
      const text = document.createTextNode('hello');
      expect(pdfNodeFilter(text)).toBe(NodeFilter.FILTER_ACCEPT);
    });

    it('should reject footnote-like anchor content', () => {
      const a = document.createElement('a');
      a.textContent = '[1]';
      expect(pdfNodeFilter(a)).toBe(NodeFilter.FILTER_REJECT);
    });

    it('should not reject normal anchor content', () => {
      const a = document.createElement('a');
      a.textContent = 'Click here for more';
      expect(pdfNodeFilter(a)).toBe(NodeFilter.FILTER_SKIP);
    });
  });

  describe('DocumentLoader with sample-alice.pdf', () => {
    let book: BookDoc;

    beforeAll(async () => {
      // Override workerSrc to an absolute file path so the pdfjs fake-worker
      // can import it inside jsdom (makePDF otherwise sets it
      // to a URL path that only works in a real browser).
      // Import PDF.js first so the test can point its worker at a local file.
      await import('@pdfjs/pdf.min.mjs');
      const pdfjsLib = (globalThis as Record<string, unknown>)['pdfjsLib'] as {
        GlobalWorkerOptions: { workerSrc: string };
      };
      pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
        `file://${join(vendorDir, 'pdfjs/pdf.worker.min.mjs')}`,
      ).href;

      const pdfPath = resolve(__dirname, '../fixtures/data/sample-alice.pdf');
      const buffer = readFileSync(pdfPath);
      const file = new File([buffer], 'sample-alice.pdf', { type: 'application/pdf' });
      const loader = new DocumentLoader(file);
      const result = await loader.open();
      book = result.book;
      expect(result.format).toBe('PDF');
    }, 30_000);

    it('should load the sample PDF and return a book object', () => {
      expect(book).toBeTruthy();
      expect(book.rendition.layout).toBe('pre-paginated');
    });

    it('should have sections matching the number of pages', () => {
      expect(book.sections).toBeTruthy();
      expect(book.sections.length).toBeGreaterThan(0);
    });

    it('should extract metadata', () => {
      expect(book.metadata).toBeTruthy();
      // sample-alice.pdf should have a title
      expect(book.metadata.title).toBeTruthy();
    });

    it('should provide createDocument on every section', () => {
      for (const section of book.sections) {
        expect(typeof section.createDocument).toBe('function');
      }
    });

    it('should generate TTS SSML from createDocument output', async () => {
      const doc = await book.sections[0]!.createDocument();
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(ssml).toContain('<speak');
      expect(ssml).toContain('<mark');

      const text = stripTags(ssml!);
      expect(text.length).toBeGreaterThan(0);
    });

    it('should navigate through all TTS blocks of a page', async () => {
      const doc = await book.sections[0]!.createDocument();
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');

      const blocks: string[] = [];
      let ssml = tts.start();
      while (ssml) {
        blocks.push(stripTags(ssml));
        ssml = tts.next();
      }

      expect(blocks.length).toBeGreaterThan(0);
      for (const block of blocks) {
        expect(block.length).toBeGreaterThan(0);
      }
    });

    it('should produce createDocument output for multiple pages', async () => {
      const pagesToTest = Math.min(book.sections.length, 3);

      for (let i = 0; i < pagesToTest; i++) {
        const doc = await book.sections[i]!.createDocument();
        expect(doc).toBeTruthy();

        const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
        const ssml = tts.start();
        expect(ssml).toBeTruthy();
        expect(stripTags(ssml!).length).toBeGreaterThan(0);
      }
    });

    it('should return consistent text across repeated createDocument calls', async () => {
      const doc1 = await book.sections[0]!.createDocument();
      const doc2 = await book.sections[0]!.createDocument();

      const tts1 = new TTS(doc1, textWalker, undefined, highlight, 'word');
      const tts2 = new TTS(doc2, textWalker, undefined, highlight, 'word');

      expect(stripTags(tts1.start()!)).toBe(stripTags(tts2.start()!));
    });

    it('should work with sentence granularity on real PDF content', async () => {
      const doc = await book.sections[0]!.createDocument();
      const tts = new TTS(doc, textWalker, undefined, highlight, 'sentence');
      const ssml = tts.start();

      expect(ssml).toBeTruthy();
      expect(stripTags(ssml!).length).toBeGreaterThan(0);
    });

    it('should call highlight callback when marking words from PDF', async () => {
      highlight.mockClear();
      const doc = await book.sections[0]!.createDocument();
      const tts = new TTS(doc, textWalker, undefined, highlight, 'word');
      tts.start();

      const range = tts.setMark('0');
      expect(range).toBeTruthy();
      expect(highlight).toHaveBeenCalled();
    });
  });
});
