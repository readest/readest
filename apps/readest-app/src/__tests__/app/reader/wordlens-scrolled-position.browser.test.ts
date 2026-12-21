import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewSettings } from '@/types/book';
import type { AppService } from '@/types/system';
import type { Renderer } from '@/types/view';

// readest#8284: in scrolled mode, hints drawn after a jump made the lines before
// the target taller and pushed it along the strip, so a TOC entry, a footnote's
// Jump to position or Back landed screens before its target. Paginated mode
// re-anchors when a section resizes; scrolled mode doesn't.

// No pack on this path: only Learning words with a saved hint are drawn.
vi.mock('@/services/wordlens/glossPacks', () => ({
  loadGlossIndex: vi.fn().mockResolvedValue(null),
}));

import { refreshSectionGlosses } from '@/app/reader/utils/wordlensSection';
import { keepScrolledPosition } from '@/app/reader/utils/keepScrolledPosition';

let paginator: Renderer;
// The renderer's last relocate, as the reader keeps it (view.lastLocation).
let reading: Range | null = null;
const urls: string[] = [];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const container = () => paginator.shadowRoot!.getElementById('container')!;

// Lines run down horizontal text and right to left vertical text, which a
// book may set on its body only. A strip capped narrower than the view sits
// in its middle.
const VERTICAL = 'html{writing-mode:vertical-rl}';
const layouts = [
  { name: 'horizontal', dir: 'ltr', css: '', vertical: false, maxBlockSize: '' },
  { name: 'vertical', dir: 'rtl', css: VERTICAL, vertical: true, maxBlockSize: '' },
  {
    name: 'body vertical',
    dir: 'rtl',
    css: 'body{writing-mode:vertical-rl}',
    vertical: true,
    maxBlockSize: '',
  },
  { name: 'narrow vertical', dir: 'rtl', css: VERTICAL, vertical: true, maxBlockSize: '400px' },
];
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
let layout = layouts[0]!;
const PROSE = { text: 'An unexpected serendipity in the long chapter text.', css: '' };
// Lines of verse that end before the middle of the view, whole pixels apart so
// that one can start at the margin.
const VERSE = {
  text: 'An odd serendipity here.',
  css: 'h1{margin:0;line-height:40px}p{line-height:20px}',
};
let lineOfText = PROSE;
// Text a book hides, such as a page number, between the image and the target.
let hidden = '';
// A section whose load waits until the test lets it go.
let held: { index: number; requested: boolean; release: () => void; loaded: Promise<void> } | null =
  null;
const hold = (index: number) => {
  let release = () => {};
  const loaded = new Promise<void>((resolve) => (release = resolve));
  held = { index, requested: false, release, loaded };
  return held;
};

const open = async () => {
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, {
    width: '800px',
    height: '600px',
    position: 'absolute',
    top: '0',
    left: '0',
  });
  for (const side of ['top', 'right', 'bottom', 'left'])
    paginator.setAttribute(`margin-${side}`, '16px');
  paginator.setAttribute('flow', 'scrolled');
  if (layout.maxBlockSize) paginator.setAttribute('max-block-size', layout.maxBlockSize);
  paginator.addEventListener('relocate', (e) => {
    reading = (e as CustomEvent<{ range: Range }>).detail.range;
  });
  document.body.append(paginator);
  // Every line has a word that gets a hint, so each hint makes its line taller.
  // Each section has a word of its own.
  const words = ['aardvark', 'bonanza', 'cornucopia', 'doppelganger', 'effervescent', 'flummox'];
  const lines = `<p>${lineOfText.text}</p>`.repeat(60);
  const sections = [0, 1, 2, 3, 4, 5].map((i) => {
    const html = `<!doctype html><html><head><style>${layout.css}html,body{margin:0}p{margin:0;font-size:16px}ruby.wl-gloss{white-space:nowrap}rt{font-size:0.65em}${lineOfText.css}</style></head><body><h1 id="head">Chapter ${i}</h1><p>A ${words[i]} of a chapter.</p>${lines}<img id="fig" alt="" src="${PIXEL}" style="display:block;inline-size:100%;block-size:200px">${hidden}<p id="mid">The line the reader jumped to.</p>${lines}</body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    urls.push(url);
    const load = async () => {
      if (held?.index === i) {
        held.requested = true;
        await held.loaded;
      }
      return url;
    };
    return { id: `chapter-${i}`, linear: 'yes', size: html.length, load };
  });
  paginator.open({ dir: layout.dir, sections } as unknown as Parameters<Renderer['open']>[0]);
  await paginator.goTo({ index: 0, anchor: 0 });
  await settle();
};

// Let the resize observer restore the line between frames. Each scroll starts
// the paginator's 250 ms wait to report a new reading position again.
const settle = async () => {
  const strip = container();
  let last = '';
  const onScroll = () => {
    last = '';
  };
  strip.addEventListener('scroll', onScroll);
  try {
    const start = Date.now();
    for (;;) {
      await new Promise(requestAnimationFrame);
      if (Date.now() - start > 10000) throw new Error(`mounted sections never settled: ${last}`);
      const now = paginator
        .getContents()
        .map((c) => c.index)
        .join();
      if (now && now === last && strip.style.opacity !== '0') return;
      last = now;
      await pause(300);
    }
  } finally {
    strip.removeEventListener('scroll', onScroll);
  }
};

const jump = async (index: number, anchor: (doc: Document) => Element | Range) => {
  await paginator.goTo({ index, anchor } as unknown as Parameters<Renderer['goTo']>[0]);
  await settle();
  return paginator.getContents().find((c) => c.index === index)!.doc;
};
const jumpToMid = async (index: number) =>
  (await jump(index, (doc) => doc.getElementById('mid')!)).getElementById('mid')!;

// Text nodes of a section without its hints, the same with hints or without.
const bookText = (doc: Document) => {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    if (!n.parentElement?.closest('rt')) nodes.push(n as Text);
  return nodes;
};
// Where the reading position starts, as an offset into that text: a CFI.
const readingOffset = () => {
  let total = 0;
  for (const n of bookText(reading!.startContainer.ownerDocument!)) {
    if (n === reading!.startContainer) return total + reading!.startOffset;
    total += n.length;
  }
  throw new Error('reading position is not in book text');
};
const rangeAt = (doc: Document, offset: number) => {
  let total = 0;
  for (const n of bookText(doc)) {
    if (offset < total + n.length) {
      const range = doc.createRange();
      range.setStart(n, offset - total);
      return range;
    }
    total += n.length;
  }
  throw new Error(`no text at ${offset}`);
};

// How far into the view, along the reading direction, `el` starts.
const distanceIntoView = (el: Element | Range) => {
  const doc = 'ownerDocument' in el ? el.ownerDocument : el.startContainer.ownerDocument!;
  const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  const view = container().getBoundingClientRect();
  return layout.vertical ? view.right - (frame.left + rect.right) : frame.top + rect.top - view.top;
};
// How far into its section, along the reading direction, `el` starts.
const distanceIntoSection = (el: Element) => {
  const rect = el.getBoundingClientRect();
  const section = el.ownerDocument.documentElement.getBoundingClientRect();
  return layout.vertical ? section.right - rect.right : rect.top - section.top;
};

// Draw the hints of these Learning words in every mounted section, as a
// section load does, or clear them. All before the next frame.
const draw = async (wordLensEnabled: boolean, learning = ['serendipity']) => {
  const viewSettings = { wordLensEnabled, wordLensLevel: 3, wordLensHintLang: 'zh' };
  const ctx = {
    appService: {} as AppService,
    bookLang: 'en',
    appLang: 'en',
    vocabulary: {
      learning: new Map<string, string | undefined>(learning.map((word) => [word, '意外'])),
      mastered: new Set<string>(),
    },
    keepPosition: (doc: Document, change: () => void) =>
      keepScrolledPosition(paginator, doc, change),
  };
  for (const { doc } of paginator.getContents())
    await refreshSectionGlosses(doc, viewSettings as ViewSettings, ctx);
};
const refreshAll = async (wordLensEnabled: boolean, learning?: string[]) => {
  await draw(wordLensEnabled, learning);
  // Let the paginator take the sections' new sizes.
  await settle();
};

beforeAll(async () => {
  await import('foliate-js/paginator.js');
});
afterEach(() => {
  held?.release();
  held = null;
  paginator?.destroy();
  paginator?.remove();
  urls.splice(0).forEach(URL.revokeObjectURL);
});

describe.each(layouts)('Word Lens hints in a scrolled $name strip', (l) => {
  beforeEach(() => {
    layout = l;
    hidden = '';
    lineOfText = PROSE;
  });

  it('drawn after a jump, keep the target at the start of the view', async () => {
    await open();
    const mid = await jumpToMid(3);
    const intoSection = distanceIntoSection(mid);
    const before = distanceIntoView(mid);
    expect(before, 'target distance into the view after the jump').toBeLessThan(32);

    await refreshAll(true);

    expect(mid.ownerDocument.querySelectorAll('ruby.wl-gloss').length).toBeGreaterThan(100);
    // The hints before the target moved it along its section.
    expect(distanceIntoSection(mid) - intoSection).toBeGreaterThan(200);
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved in the view').toBeLessThan(2);
  });

  it('drawn or removed after the reader scrolls, keep the first line in view in place', async () => {
    await open();
    const doc = (await jumpToMid(3)).ownerDocument;
    // Back toward the section start, past the image before the target.
    if (layout.vertical) container().scrollLeft += 337;
    else container().scrollTop -= 337;
    await settle();
    // Before any hints, the reading position starts the first line in view.
    const offset = readingOffset();
    const firstLine = () => {
      const range = rangeAt(doc, offset);
      range.setEnd(range.startContainer, range.startOffset + 1);
      return distanceIntoView(range);
    };
    const before = firstLine();
    for (const wordLensEnabled of [true, false]) {
      await refreshAll(wordLensEnabled);
      expect(doc.querySelectorAll('ruby.wl-gloss').length > 0).toBe(wordLensEnabled);
      expect(
        Math.abs(firstLine() - before),
        `first line moved when hints were ${wordLensEnabled ? 'drawn' : 'removed'}`,
      ).toBeLessThan(2);
    }
  });

  // The caret at the margin is past the end of a short line, where the search
  // for the first character in view went on to the next line (readest#9063).
  it('drawn or removed with a short line first in view, keep it in place', async () => {
    lineOfText = VERSE;
    await open();
    const line = (await jumpToMid(3)).nextElementSibling!;
    const firstCharacter = () => {
      const range = line.ownerDocument.createRange();
      range.setStart(line.firstChild!, 0);
      range.setEnd(line.firstChild!, 1);
      return distanceIntoView(range);
    };
    // Start the line right at the margin, or less than a pixel past it: the
    // font can put it between pixels, and WebKit scrolls by whole ones.
    const scroll = Math.floor(firstCharacter() - 16);
    if (layout.vertical) container().scrollLeft -= scroll;
    else container().scrollTop += scroll;
    await settle();
    const before = firstCharacter();
    expect(before, 'line distance into the view').toBeGreaterThanOrEqual(16);
    expect(before, 'line distance into the view').toBeLessThan(17);
    for (const wordLensEnabled of [true, false]) {
      await refreshAll(wordLensEnabled);
      expect(line.querySelector('ruby.wl-gloss') !== null).toBe(wordLensEnabled);
      expect(
        Math.abs(firstCharacter() - before),
        `line moved when hints were ${wordLensEnabled ? 'drawn' : 'removed'}`,
      ).toBeLessThan(2);
    }
  });

  // The section in view is drawn again unchanged, and the browser keeps the
  // text in view as the section before it grows.
  it('drawn before the section in view only, leave the text in view in place', async () => {
    await open();
    const mid = await jumpToMid(3);
    await refreshAll(true);
    const before = distanceIntoView(mid);
    const previous = paginator.getContents().find((c) => c.index === 2)!.doc;
    const hints = () => previous.querySelectorAll('ruby.wl-gloss').length;
    const hintsBefore = hints();

    await refreshAll(true, ['serendipity', 'cornucopia']);

    expect(hints(), 'hints in the section before').toBe(hintsBefore + 1);
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved in the view').toBeLessThan(2);
  });

  // WebKit doesn't anchor the strip as a section before the view grows.
  it('drawn in the section before the view only, none in view, leave the text in view in place', async () => {
    await open();
    const mid = await jumpToMid(3);
    const before = distanceIntoView(mid);

    await refreshAll(true, ['cornucopia']);

    const previous = paginator.getContents().find((c) => c.index === 2)!.doc;
    expect(previous.querySelectorAll('ruby.wl-gloss').length, 'hints before').toBe(1);
    expect(mid.ownerDocument.querySelectorAll('ruby.wl-gloss').length, 'hints in view').toBe(0);
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved in the view').toBeLessThan(2);
  });

  it('drawn after a jump past hidden text, keep the target at the start of the view', async () => {
    hidden = '<span style="display:none">12</span>';
    await open();
    const mid = await jumpToMid(3);
    const before = distanceIntoView(mid);
    expect(before, 'target distance into the view after the jump').toBeLessThan(32);

    await refreshAll(true);

    expect(Math.abs(distanceIntoView(mid) - before), 'target moved in the view').toBeLessThan(2);
  });

  // At an image, the point the reading position is found from is in no text.
  it('drawn after a jump to an image, keep the image at the start of the view', async () => {
    await open();
    const fig = (await jump(3, (doc) => doc.getElementById('fig')!)).getElementById('fig')!;
    const before = distanceIntoView(fig);
    expect(before, 'image distance into the view after the jump').toBeLessThan(32);

    await refreshAll(true);

    expect(Math.abs(distanceIntoView(fig) - before), 'image moved in the view').toBeLessThan(2);
  });

  // Each section load refreshes every mounted section, with hints or without,
  // while the reader may be scrolling.
  it('drawn again unchanged, leave a scroll in the same frame alone', async () => {
    await open();
    await jumpToMid(3);
    const position = () => (layout.vertical ? container().scrollLeft : container().scrollTop);
    const scrollAsDrawn = async (wordLensEnabled: boolean) => {
      await draw(wordLensEnabled);
      const start = position();
      // Forward, before the next frame.
      if (layout.vertical) container().scrollLeft -= 137;
      else container().scrollTop += 137;
      await settle();
      return Math.abs(position() - start);
    };
    expect(await scrollAsDrawn(false), 'scrolled with Word Lens off').toBeCloseTo(137, 0);
    await refreshAll(true);
    expect(await scrollAsDrawn(true), 'scrolled as the same hints were drawn').toBeCloseTo(137, 0);
  });

  // Back returns to the position the last relocate recorded. Each trip there
  // draws the hints again; the text they leave in view, and the reading
  // position, must stay on the line returned to. Lines, not offsets: WebKit
  // names the start of a line by the end of the paragraph before after a jump
  // and by its second character after a scroll, and while a section next to
  // the view still loads, the paginator reports no scroll (readest#8784).
  it('drawn on every return, leave Back on the same text', async () => {
    await open();
    await jump(3, (doc) => rangeAt(doc, 3000));
    await refreshAll(true);
    const first = readingOffset();
    // Where the character at `offset` starts along the strip, in the view.
    const lineOf = (offset: number) => {
      const range = rangeAt(reading!.startContainer.ownerDocument!, offset);
      range.setEnd(range.startContainer, range.startOffset + 1);
      return distanceIntoView(range);
    };
    const line = lineOf(first);
    for (let trip = 0; trip < 3; trip++) {
      const back = readingOffset();
      await jump(0, (doc) => doc.getElementById('head')!);
      await refreshAll(true);
      // On the last trip the section after is still loading as the hints are drawn.
      const next = trip === 2 ? hold(4) : null;
      await jump(3, (doc) => rangeAt(doc, back));
      await refreshAll(true);
      expect(Math.abs(lineOf(first) - line), `text in view after trip ${trip + 1}`).toBeLessThan(2);
      expect(
        Math.abs(lineOf(readingOffset()) - line),
        `reading position after trip ${trip + 1}`,
      ).toBeLessThan(2);
      if (next) {
        expect(next.requested, 'the section after was loading').toBe(true);
        next.release();
      }
    }
  }, 30000);
});
