import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { server } from 'vitest/browser';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// readest#7586: in scrolled mode every loaded section sits in one strip, so a
// section that is added, dropped or resized before the one being read moves
// the reader's text unless the scroll offset follows. The browser's scroll
// anchoring covers that for horizontal books (it adjusts scrollTop), but not
// for vertical-rl ones, which scroll along scrollLeft.

type Paginator = Renderer & { primaryIndex: number; start: number };

let paginator: Paginator;
let unloaded: number[] = [];
// Called when the front matter starts loading, before it enters the strip.
let beforeFrontMatter: (() => void) | null = null;
const urls: string[] = [];

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const frames = (n = 2) =>
  new Promise<void>((resolve) => {
    const step = (k: number) => (k ? requestAnimationFrame(() => step(k - 1)) : resolve());
    step(n);
  });
const container = () => paginator.shadowRoot!.getElementById('container')!;
const loaded = () => paginator.getContents().map((c) => c.index);

const section = (vertical: boolean, title: string, paragraphs: number) =>
  `<!doctype html><html><head><style>html,body{margin:0}${
    vertical ? 'body{writing-mode:vertical-rl}' : ''
  }p{margin:0;line-height:24px}</style></head><body><h1 id="head">${title}</h1>${Array.from(
    { length: paragraphs },
    (_, i) => `<p id="p${i}">${i} 本文がここに続きます。本文がここに続きます。</p>`,
  ).join('')}</body></html>`;

// A book whose first section (front matter) runs in the other writing mode
// from its chapters, as EBPAJ books do.
const open = (
  vertical: boolean,
  frontMatterVertical = !vertical,
  chapters = 3,
  paragraphs = 80,
) => {
  unloaded = [];
  paginator = document.createElement('foliate-paginator') as Paginator;
  Object.assign(paginator.style, {
    width: '800px',
    height: '600px',
    position: 'absolute',
    top: '0',
    left: '0',
  });
  paginator.setAttribute('flow', 'scrolled');
  document.body.append(paginator);
  const modes = [frontMatterVertical, ...Array<boolean>(chapters).fill(vertical)];
  const sections = modes.map((v, i) => {
    const html = section(v, i ? `Chapter ${i}` : 'Front matter', i ? paragraphs : 3);
    return {
      id: `s${i}`,
      linear: 'yes',
      size: html.length,
      load: async () => {
        if (i === 0) beforeFrontMatter?.();
        const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
        urls.push(url);
        return url;
      },
      unload: () => unloaded.push(i),
    };
  });
  paginator.open({ dir: vertical ? 'rtl' : 'ltr', sections } as unknown as BookDoc);
};

const waitFor = async (check: () => boolean, what: string, timeout = 5000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await pause(20);
    // WebKit reports a size change inside a frame only once the page draws.
    await frames(1);
  }
};

// Let the forward fill finish: the loaded set stops changing.
const settle = async () => {
  const owner = paginator;
  let last = '';
  let stable = 0;
  for (const start = Date.now(); stable < 5; await pause(100)) {
    if (paginator !== owner) throw new Error('the paginator was replaced while settling');
    if (Date.now() - start > 10000) throw new Error(`loaded sections never settled: ${last}`);
    const now = loaded().join();
    stable = now === last ? stable + 1 : 0;
    last = now;
  }
};

// Screen position of an element of a loaded section along the scroll axis:
// its block-start edge, i.e. its right edge in vertical-rl.
const position = (index: number, id: string, vertical: boolean) => {
  const doc = paginator.getContents().find((c) => c.index === index)!.doc;
  const iframe = Array.from(container().querySelectorAll('iframe')).find(
    (f) => f.contentDocument === doc,
  )!;
  const frame = iframe.getBoundingClientRect();
  const rect = doc.getElementById(id)!.getBoundingClientRect();
  return Math.round(vertical ? frame.left + rect.right : frame.top + rect.top);
};

// Records that position on every frame until stopped, with whether the front
// matter was in the strip at the time.
const track = (index: number, id: string, vertical: boolean) => {
  const samples: { at: number; frontMatter: boolean }[] = [];
  const step = () => {
    if (loaded().includes(index))
      samples.push({ at: position(index, id, vertical), frontMatter: loaded().includes(0) });
    frame = requestAnimationFrame(step);
  };
  let frame = requestAnimationFrame(step);
  return () => {
    cancelAnimationFrame(frame);
    return samples;
  };
};

// The scroll offset from the start of the strip, positive in both modes.
const scrollStart = (vertical: boolean) =>
  vertical ? -container().scrollLeft : container().scrollTop;
const scrollTo = (offset: number, vertical: boolean) => {
  if (vertical) container().scrollLeft = -offset;
  else container().scrollTop = offset;
};
const viewElement = (index: number) => {
  const doc = paginator.getContents().find((c) => c.index === index)!.doc;
  return Array.from(container().children).find(
    (child) => child.querySelector('iframe')?.contentDocument === doc,
  )!;
};
const viewStart = (index: number, vertical: boolean) => {
  const c = container().getBoundingClientRect();
  const r = viewElement(index).getBoundingClientRect();
  return scrollStart(vertical) + (vertical ? c.right - r.right : r.top - c.top);
};

// Opens at chapter 2 and waits for the forward fill to end: while it runs,
// the paginator holds back the preload of the front matter.
const openAtChapter2 = async (vertical: boolean) => {
  open(vertical);
  await paginator.goTo({ index: 2, anchor: 0 });
  await waitFor(() => loaded().includes(3), 'the forward fill to reach chapter 3');
  await settle();
  expect(loaded()).toContain(1);
  expect(loaded()).not.toContain(0);
};

const moves = (samples: { at: number }[], from: number) =>
  samples.map((s) => s.at - from).filter((d) => d !== 0);

// WebKit on iOS 16 has no scroll anchoring at all (readest#7896).
const withoutScrollAnchoring = () => {
  const style = document.createElement('style');
  style.textContent = '#container, #container * { overflow-anchor: none !important; }';
  paginator.shadowRoot!.appendChild(style);
};

// Resizes the reader while a chapter's iframe still reports its old width, as
// WebKit on iOS 16 does. Only the height changes, so the chapter doesn't
// expand, and the paginator keeps its anchor for the chapter's next expand.
const resizeWithStaleFrame = async (index: number) => {
  const frame = viewElement(index).querySelector('iframe')!;
  const rect = frame.getBoundingClientRect.bind(frame);
  frame.getBoundingClientRect = () => {
    const r = rect();
    return new DOMRect(r.x, r.y, r.width + 100, r.height);
  };
  paginator.style.height = '560px';
  await frames(3);
  Reflect.deleteProperty(frame, 'getBoundingClientRect');
};

// A late image or font at the end of a chapter.
const growAtEnd = async (index: number) => {
  const height = () => viewElement(index).getBoundingClientRect().height;
  const heightBefore = height();
  const doc = paginator.getContents().find((c) => c.index === index)!.doc;
  const block = doc.createElement('div');
  block.style.height = '500px';
  doc.body.append(block);
  await waitFor(() => height() >= heightBefore + 500, `chapter ${index} to grow in the strip`);
  await frames(2);
};

beforeAll(async () => {
  await import('foliate-js/paginator.js');
});

afterEach(() => {
  beforeFrontMatter = null;
  paginator?.destroy();
  paginator?.remove();
  urls.splice(0).forEach(URL.revokeObjectURL);
});

describe('Scrolled strip keeps the reading position (browser)', () => {
  // WebKit says it anchors an element that scrolls, and doesn't, so the
  // paginator follows the strip itself there and leaves it to other browsers.
  it('turns scroll anchoring off in WebKit only', () => {
    open(false);
    expect(getComputedStyle(container()).overflowAnchor).toBe(
      server.browser === 'webkit' ? 'none' : 'auto',
    );
  });

  it('opens a vertical chapter at its head with horizontal front matter before it', async () => {
    open(true);
    await paginator.goTo({ index: 1, anchor: 0 });
    await waitFor(() => unloaded.includes(0), 'the front matter to be dropped');
    await settle();
    expect(loaded()).not.toContain(0);
    expect(Math.abs(paginator.start)).toBeLessThanOrEqual(2);
  });

  // A TOC jump to a chapter that is already loaded scrolls first, then
  // preloads the section before it. In a vertical book that is the
  // horizontal front matter, inserted and dropped again beside the chapter.
  it.each([
    ['vertical', true],
    ['horizontal', false],
  ])('keeps a %s chapter head still when the jump to it preloads and drops the front matter', async (_, vertical) => {
    await openAtChapter2(vertical);

    // Where the head is when the front matter starts loading is where it
    // has to stay.
    let before: number | undefined;
    let stop: (() => { at: number; frontMatter: boolean }[]) | undefined;
    beforeFrontMatter = () => {
      if (before !== undefined) return;
      before = position(1, 'head', vertical);
      stop = track(1, 'head', vertical);
    };
    let samples: { at: number; frontMatter: boolean }[] = [];
    try {
      await paginator.goTo({ index: 1, anchor: 0 });
      await waitFor(() => unloaded.includes(0), 'the front matter to be dropped');
      await settle();
    } finally {
      samples = stop?.() ?? [];
    }
    expect(
      samples.some((s) => s.frontMatter),
      'sampled with the front matter in the strip',
    ).toBe(true);
    const shifts = moves([...samples, { at: position(1, 'head', vertical) }], before!);
    expect(shifts, 'chapter head moved while the front matter came and went').toEqual([]);
  });

  // The reader scrolls back into the first chapter; the front matter is
  // preloaded before it and dropped for its writing mode while they read.
  it.each([
    ['vertical', true],
    ['horizontal', false],
  ])('keeps the %s text in view still when scrolling back drops the front matter', async (_, vertical) => {
    await openAtChapter2(vertical);

    scrollTo(viewStart(1, vertical) + 600, vertical);
    const before = position(1, 'p20', vertical);
    const stop = track(1, 'p20', vertical);
    let samples: { at: number; frontMatter: boolean }[] = [];
    try {
      await waitFor(() => unloaded.includes(0), 'the front matter to be dropped');
      await frames(3);
    } finally {
      samples = stop();
    }
    expect(
      samples.some((s) => s.frontMatter),
      'sampled with the front matter in the strip',
    ).toBe(true);
    expect(
      moves(samples, before),
      'text in view moved while the front matter came and went',
    ).toEqual([]);
  });

  // The same, with the reader at the far end of the strip when the front
  // matter is dropped: the strip gets shorter and the browser clamps the
  // scroll offset to it before the paginator corrects it.
  it.each([
    ['vertical', true],
    ['horizontal', false],
  ])('keeps the %s text in view still when the front matter is dropped at the strip end', async (_, vertical) => {
    await openAtChapter2(vertical);

    const atStripEnd = new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const step = () => {
        if (Date.now() - start > 5000) return reject(new Error('the front matter never loaded'));
        if (!loaded().includes(0)) return void requestAnimationFrame(step);
        const c = container();
        if (vertical) c.scrollLeft = -(c.scrollWidth - c.clientWidth);
        else c.scrollTop = c.scrollHeight - c.clientHeight;
        resolve();
      };
      requestAnimationFrame(step);
    });
    scrollTo(viewStart(1, vertical) + 600, vertical);
    await atStripEnd;
    // Measured in the frame the front matter loaded in: it can be dropped before the next one.
    const frontMatterBefore = loaded().includes(0);
    const before = position(3, 'p79', vertical);
    const stop = track(3, 'p79', vertical);
    let samples: { at: number; frontMatter: boolean }[] = [];
    try {
      await waitFor(() => unloaded.includes(0), 'the front matter to be dropped');
      await frames(3);
    } finally {
      samples = stop();
    }
    expect(
      frontMatterBefore || samples.some((s) => s.frontMatter),
      'measured with the front matter in the strip',
    ).toBe(true);
    expect(
      samples.some((s) => !s.frontMatter),
      'sampled the text after the front matter was dropped',
    ).toBe(true);
    expect(
      moves(samples, before),
      'text at the strip end moved when the front matter was dropped',
    ).toEqual([]);
  });

  // A chapter before the one being read grows after it rendered (a late image
  // or font). The text in view must not move.
  it.each([
    ['vertical', true, true],
    ['horizontal', false, true],
    ['horizontal', false, false],
  ])('keeps the %s text in view still when an earlier chapter grows (scroll anchoring: %s)', async (_, vertical, anchoring) => {
    open(vertical, vertical);
    if (!anchoring) withoutScrollAnchoring();
    await paginator.goTo({ index: 2, anchor: 0.3 });
    await settle();
    expect(loaded()).toContain(1);
    expect(paginator.primaryIndex).toBe(2);

    const side = vertical ? 'width' : 'height';
    const size = () => viewElement(1).getBoundingClientRect()[side];
    const sizeBefore = size();
    const before = position(2, 'p30', vertical);
    const doc = paginator.getContents().find((c) => c.index === 1)!.doc;
    const block = doc.createElement('div');
    block.style[side] = '500px';
    doc.body.prepend(block);
    await waitFor(() => size() >= sizeBefore + 500, 'chapter 1 to grow in the strip');
    await frames(2);
    // View sizes have fractions of a pixel (1999.875 px here) and the scroll
    // offset doesn't, so the text can end up 1 px off.
    const moved = Math.abs(position(2, 'p30', vertical) - before);
    expect(moved, 'text in view moved when chapter 1 grew').toBeLessThanOrEqual(1);
  });

  // The same chapter shrinking back with the reader at the strip end: the
  // browser clamps the offset to the shorter strip, which already moved it.
  it.each([
    ['vertical', true],
    ['horizontal', false],
  ])('keeps the %s text in view still when an earlier chapter shrinks at the strip end', async (_, vertical) => {
    open(vertical, vertical);
    if (!vertical) withoutScrollAnchoring();
    await paginator.goTo({ index: 3, anchor: 0 });
    await settle();
    expect(loaded()).toContain(2);

    const side = vertical ? 'width' : 'height';
    const size = () => viewElement(2).getBoundingClientRect()[side];
    const doc = paginator.getContents().find((c) => c.index === 2)!.doc;
    const block = doc.createElement('div');
    block.style[side] = '500px';
    const sizeBefore = size();
    doc.body.prepend(block);
    await waitFor(() => size() >= sizeBefore + 500, 'chapter 2 to grow in the strip');
    await frames(2);

    const c = container();
    if (vertical) c.scrollLeft = -(c.scrollWidth - c.clientWidth);
    else c.scrollTop = c.scrollHeight - c.clientHeight;
    await frames(2);
    expect(paginator.primaryIndex).toBe(3);
    const before = position(3, 'p79', vertical);
    block.remove();
    await waitFor(() => size() <= sizeBefore + 1, 'chapter 2 to shrink in the strip');
    await frames(2);
    const moved = Math.abs(position(3, 'p79', vertical) - before);
    expect(moved, 'text at the strip end moved when chapter 2 shrank').toBeLessThanOrEqual(1);
  });

  // readest#8649: reading forward releases the chapters that end more than
  // ten viewports behind, or a long Auto Scroll session keeps every chapter
  // read in memory. That takes them off the head of the strip, and only the
  // reader's own scrolling may move the text in view.
  it.each([
    ['vertical', true, true],
    ['horizontal', false, true],
    ['horizontal', false, false],
  ])('keeps the %s text in view still when chapters far behind are released (scroll anchoring: %s)', async (_, vertical, anchoring) => {
    open(vertical, vertical, 8);
    if (!anchoring) withoutScrollAnchoring();
    await paginator.goTo({ index: 1, anchor: 0 });
    await settle();

    // The block-start edge of a view on screen, counted in reading order.
    const at = (view: Element) => {
      const rect = view.getBoundingClientRect();
      return vertical ? -rect.right : rect.top;
    };
    // How far past the start of the page a view ends.
    const end = (view: Element) => {
      const page = container().getBoundingClientRect();
      const rect = view.getBoundingClientRect();
      return vertical ? page.right - rect.left : rect.bottom - page.top;
    };
    const side = vertical ? 'width' : 'height';
    const blank = () =>
      Array.from(container().children).some(
        (view) => Math.abs(view.getBoundingClientRect()[side] - paginator.size) < 1,
      );
    let drift = 0;
    const start = Date.now();
    while (!unloaded.includes(1)) {
      if (Date.now() - start > 20000) throw new Error('chapter 1 was never released');
      // The chapter being read: one ahead moves when those before it load.
      const view = Array.from(container().children).find((v) => end(v) > 1)!;
      const before = at(view);
      const from = scrollStart(vertical);
      scrollTo(from + paginator.size, vertical);
      const scrolled = scrollStart(vertical) - from;
      container().dispatchEvent(new Event('scroll'));
      await pause(50);
      // A chapter is blank, and as long as the page, until it loads. One the
      // reader runs onto before that grows under them, released or not.
      await waitFor(() => !blank(), 'the chapters ahead to load');
      drift = Math.max(drift, Math.abs(at(view) + scrolled - before));
    }
    expect(drift, 'text in view moved when chapters behind were released').toBeLessThanOrEqual(1);
  });

  // WebKit on iOS 16 gives the iframes a resized reader's width only after the
  // paginator re-rendered, so it anchors again when the chapter being read
  // expands (readest#7896). A jump or a scroll made before that expand moved
  // the reader on, and the expand must leave it.
  it('keeps a jump to another chapter when a late expand follows a resize', async () => {
    open(false, false);
    await paginator.goTo({ index: 2, anchor: 0.5 });
    await settle();
    expect(loaded()).toContain(3);
    await resizeWithStaleFrame(2);

    await paginator.goTo({ index: 3, anchor: 0 });
    await settle();
    expect(paginator.primaryIndex).toBe(3);
    const before = position(3, 'head', false);
    await growAtEnd(3);
    const moved = Math.abs(position(3, 'head', false) - before);
    expect(moved, 'chapter 3 head moved when chapter 3 grew').toBeLessThanOrEqual(1);
  });

  // The chapter can also expand for another reason, a late image, before its
  // iframe takes the new width. The re-anchor waits for the rewrap at that width.
  // Not in WebKit, which can be slower in CI than the 250 ms after a scroll in
  // which the paginator still holds that anchor. No iOS 16 runs here either way.
  it.skipIf(server.browser === 'webkit')(
    'keeps the late re-anchor through an expand before the iframe takes its width',
    async () => {
      open(false, false);
      withoutScrollAnchoring();
      await paginator.goTo({ index: 2, anchor: 0.3 });
      await settle();
      const doc = paginator.getContents().find((c) => c.index === 2)!.doc;
      const range = doc.createRange();
      range.setStart(doc.getElementById('p30')!.firstChild!, 0);
      await paginator.scrollToAnchor!(range);
      await frames(2);
      const before = position(2, 'p30', false);

      const frame = viewElement(2).querySelector('iframe')!;
      const rect = frame.getBoundingClientRect.bind(frame);
      frame.getBoundingClientRect = () => {
        const r = rect();
        return new DOMRect(r.x, r.y, r.width + 100, r.height);
      };
      paginator.style.height = '560px';
      await frames(3);
      await growAtEnd(2);

      // The iframe takes its width, and the chapter rewraps above the text in view.
      Reflect.deleteProperty(frame, 'getBoundingClientRect');
      doc.defaultView!.dispatchEvent(new Event('resize'));
      const heightBefore = viewElement(2).getBoundingClientRect().height;
      const block = doc.createElement('div');
      block.style.height = '300px';
      doc.body.prepend(block);
      await waitFor(
        () => viewElement(2).getBoundingClientRect().height > heightBefore + 250,
        'chapter 2 to rewrap in the strip',
      );
      await frames(2);
      const moved = Math.abs(position(2, 'p30', false) - before);
      expect(moved, 'text in view moved when chapter 2 rewrapped').toBeLessThanOrEqual(1);
    },
  );

  // A body capped at the column width may not rewrap when the iframe takes its
  // new width, and then the chapter doesn't expand for it.
  it('forgets the late re-anchor once the iframe took its width without the chapter expanding', async () => {
    open(false, false);
    await paginator.goTo({ index: 2, anchor: 0.3 });
    await settle();
    await resizeWithStaleFrame(2);
    const doc = paginator.getContents().find((c) => c.index === 2)!.doc;
    doc.defaultView!.dispatchEvent(new Event('resize'));
    await frames(3);

    // Chapter 2 grows later, while a scroll's relocate is still waiting.
    scrollTo(scrollStart(false) + 300, false);
    const before = position(2, 'p40', false);
    await growAtEnd(2);
    const moved = Math.abs(position(2, 'p40', false) - before);
    expect(moved, 'text in view moved when chapter 2 grew').toBeLessThanOrEqual(1);
  });

  // The app points the book's `(orientation: ...)` rules and vw/vh lengths at
  // the reading area, so a resize can reflow every chapter again right after
  // the paginator anchored the text at the new width.
  const resize = async (vertical: boolean, css: string) => {
    let resized = false;
    const observer = new ResizeObserver(() => {
      if (!resized) return;
      for (const { doc } of paginator.getContents()) {
        const style = doc.createElement('style');
        style.textContent = css;
        doc.head.append(style);
      }
    });
    observer.observe(paginator);
    await frames();
    resized = true;
    paginator.style[vertical ? 'height' : 'width'] = '320px';
    await frames(4);
    await pause(400);
    observer.disconnect();
  };
  // Twice: WebKit moves the strip when the first jump loads a section above.
  const goTo = async (anchor: number | ((doc: Document) => Range)) => {
    for (let i = 0; i < 2; i += 1) {
      await paginator.goTo({ index: 2, anchor });
      await settle();
    }
  };
  // From the start edge of the page, which a vertical book's resize moves.
  const inView = (id: string, vertical: boolean) => {
    const page = container().getBoundingClientRect();
    return vertical ? page.right - position(2, id, true) : position(2, id, false) - page.top;
  };

  it.each([
    ['horizontal', 'shrink', 'head', '14px'],
    ['horizontal', 'shrink', 'p40', '14px'],
    ['horizontal', 'grow', 'head', '40px'],
    ['horizontal', 'grow', 'p40', '40px'],
    ['vertical', 'shrink', 'head', '14px'],
    ['vertical', 'shrink', 'p40', '14px'],
    ['vertical', 'grow', 'head', '40px'],
    ['vertical', 'grow', 'p40', '40px'],
  ])('keeps %s text in view when a resize makes the chapters %s (#%s)', async (mode, _, id, height) => {
    const vertical = mode === 'vertical';
    await openAtChapter2(vertical);
    await goTo((doc) => {
      const range = doc.createRange();
      range.selectNodeContents(doc.getElementById(id)!);
      return range;
    });
    const before = inView(id, vertical);

    await resize(vertical, `p{line-height:${height}!important}`);

    // The text stays; its box can start half a line's change in spacing away.
    expect(Math.abs(inView(id, vertical) - before)).toBeLessThanOrEqual(8);
  });

  // A jump to a percentage leaves a fraction of the chapter as the anchor,
  // which is another place once the chapter has grown.
  it.each([
    ['horizontal', 'above', 'p5'],
    ['horizontal', 'below', 'p70'],
    ['vertical', 'above', 'p5'],
    ['vertical', 'below', 'p70'],
  ])('keeps %s text in view after a jump to 50% when a resize makes the text %s it grow', async (mode, _, id) => {
    const vertical = mode === 'vertical';
    await openAtChapter2(vertical);
    await goTo(0.5);
    await resize(vertical, '');
    const alone = inView('p40', vertical);
    paginator.style[vertical ? 'height' : 'width'] = vertical ? '600px' : '800px';
    await settle();
    await goTo(0.5);

    await resize(vertical, `#${id}{padding-block-end:900px}`);

    expect(Math.abs(inView('p40', vertical) - alone)).toBeLessThanOrEqual(1);
  });

  // iOS scrolls to where the finger is: an offset a script sets while it is down
  // holds for one frame. A chapter that comes into the strip before the text, or
  // leaves it, then moves the text by its whole size.
  describe.runIf(server.browser === 'webkit')('while a finger scrolls', () => {
    const touch = (index: number, type: string) => {
      const doc = paginator.getContents().find((c) => c.index === index)!.doc;
      const event = new Event(type, { bubbles: true, cancelable: true });
      const point = { screenX: 300, screenY: 300, clientX: 300, clientY: 300 };
      Object.defineProperties(event, {
        touches: { value: type === 'touchend' ? [] : [point] },
        changedTouches: { value: [point] },
      });
      doc.body.dispatchEvent(event);
    };
    // Moves the page along with the finger, over some frames.
    const follow = async (from: number, to: number, vertical: boolean, count = 30) => {
      for (let i = 1; i <= count; i++) {
        scrollTo(from + ((to - from) * i) / count, vertical);
        await frames(1);
      }
    };

    it.each([
      ['vertical', true],
      ['horizontal', false],
    ])('loads an earlier %s chapter only once the page rests', async (_, vertical) => {
      open(vertical, vertical, 6);
      await paginator.goTo({ index: 4, anchor: 0 });
      await settle();
      expect(loaded()).toContain(3);
      expect(loaded()).not.toContain(2);

      const before = position(4, 'p20', vertical);
      const from = scrollStart(vertical);
      touch(4, 'touchstart');
      await follow(from, from + 200, vertical);
      // The finger rests on the page, then goes on
      await pause(400);
      await follow(from + 200, from + 300, vertical);
      const moved = position(4, 'p20', vertical) - before;
      expect(moved, 'text moved by more than the finger did').toBe(vertical ? 300 : -300);

      const lifted = position(4, 'p20', vertical);
      touch(4, 'touchend');
      await waitFor(() => loaded().includes(2), 'chapter 2 to load after the finger lifted');
      await settle();
      const after = Math.abs(position(4, 'p20', vertical) - lifted);
      expect(after, 'text moved when chapter 2 loaded').toBeLessThanOrEqual(1);
    });

    // The host styles a chapter once the page rests, and it is drawn some frames
    // later: a finger can go down in between.
    it.each([
      ['vertical', true],
      ['horizontal', false],
    ])('draws an earlier %s chapter only once a finger that came late lifts', async (_, vertical) => {
      open(vertical, vertical, 6);
      await paginator.goTo({ index: 4, anchor: 0 });
      await settle();
      expect(loaded()).not.toContain(2);

      let before = 0;
      let from = 0;
      const down = new Promise<void>((resolve) =>
        paginator.addEventListener('load', (e) => {
          if ((e as CustomEvent<{ index: number }>).detail.index !== 2) return;
          before = position(4, 'p20', vertical);
          from = scrollStart(vertical);
          touch(4, 'touchstart');
          resolve();
        }),
      );
      touch(4, 'touchstart');
      await follow(scrollStart(vertical), scrollStart(vertical) + 100, vertical);
      touch(4, 'touchend');
      await down;
      await follow(from, from + 200, vertical);
      // The finger rests on the page, then goes on
      await pause(400);
      await follow(from + 200, from + 300, vertical);
      const moved = position(4, 'p20', vertical) - before;
      expect(moved, 'text moved by more than the finger did').toBe(vertical ? 300 : -300);

      const lifted = position(4, 'p20', vertical);
      const size = () => viewElement(2).getBoundingClientRect()[vertical ? 'width' : 'height'];
      const page = container().getBoundingClientRect()[vertical ? 'width' : 'height'];
      touch(4, 'touchend');
      await waitFor(() => size() > page * 1.5, 'chapter 2 to be drawn after the finger lifted');
      await settle();
      const after = Math.abs(position(4, 'p20', vertical) - lifted);
      expect(after, 'text moved when chapter 2 was drawn').toBeLessThanOrEqual(1);
    });

    // iOS sends no touch events for a finger that catches a gliding page, and
    // `scrollend` only once that finger lifts.
    it('waits for a finger that caught the page as it glided', async () => {
      open(false, false, 6);
      await paginator.goTo({ index: 4, anchor: 0 });
      await settle();
      expect(loaded()).not.toContain(2);

      const hold = (e: Event) => e.stopImmediatePropagation();
      paginator.shadowRoot!.addEventListener('scrollend', hold, true);
      const before = position(4, 'p20', false);
      const from = scrollStart(false);
      touch(4, 'touchstart');
      await follow(from, from + 100, false);
      touch(4, 'touchend');
      await follow(from + 100, from + 200, false);
      // The finger rests on the page, then goes on
      await pause(400);
      await follow(from + 200, from + 300, false);
      const moved = position(4, 'p20', false) - before;
      expect(moved, 'text moved by more than the finger did').toBe(-300);

      const lifted = position(4, 'p20', false);
      paginator.shadowRoot!.removeEventListener('scrollend', hold, true);
      container().dispatchEvent(new Event('scrollend'));
      await waitFor(() => loaded().includes(2), 'chapter 2 to load after the finger lifted');
      await settle();
      const after = Math.abs(position(4, 'p20', false) - lifted);
      expect(after, 'text moved when chapter 2 loaded').toBeLessThanOrEqual(1);
    });

    it.each([
      ['vertical', true],
      ['horizontal', false],
    ])('releases a %s chapter far behind only once the page rests', async (_, vertical) => {
      // With 80 paragraphs, ten pages are almost exactly some whole chapters
      open(vertical, vertical, 8, 90);
      await paginator.goTo({ index: 1, anchor: 0 });
      await settle();
      // Chapters more than ten pages behind are released as the reader enters
      // the next one. Read up to the end of the last that keeps chapter 1.
      const page = container().getBoundingClientRect()[vertical ? 'width' : 'height'];
      let at = 2;
      while (viewStart(at, vertical) - viewStart(2, vertical) <= page * 10) {
        scrollTo(viewStart(at, vertical) + 1, vertical);
        await settle();
        at++;
      }
      scrollTo(viewStart(at, vertical) - 100, vertical);
      await settle();
      expect(loaded()).toContain(1);

      const before = position(at, 'p20', vertical);
      const from = scrollStart(vertical);
      touch(at, 'touchstart');
      await follow(from, from + 300, vertical);
      await pause(400);
      await follow(from + 300, from + 400, vertical);
      const moved = position(at, 'p20', vertical) - before;
      expect(moved, 'text moved by more than the finger did').toBe(vertical ? 400 : -400);

      const lifted = position(at, 'p20', vertical);
      touch(at, 'touchend');
      await waitFor(() => !loaded().includes(1), 'chapter 1 to be released');
      await settle();
      const after = Math.abs(position(at, 'p20', vertical) - lifted);
      expect(after, 'text moved when chapter 1 was released').toBeLessThanOrEqual(1);
    });

    // Auto Scroll moves the page from script and never pauses. A tap resumes it.
    // A swipe at the edge changes its speed: the app takes that touch over, and
    // stops its end before the paginator's own listeners.
    it.each([
      ['vertical', 'a tap', true, false],
      ['horizontal', 'a tap', false, false],
      ['horizontal', 'a swipe the app took over', false, true],
    ])('releases a %s chapter far behind as Auto Scroll runs on after %s', async (_, __, vertical, taken) => {
      open(vertical, vertical, 8);
      if (taken)
        paginator.addEventListener('load', (e) =>
          (e as CustomEvent<{ doc: Document }>).detail.doc.addEventListener(
            'touchend',
            (end) => end.stopImmediatePropagation(),
            true,
          ),
        );
      await paginator.goTo({ index: 1, anchor: 0 });
      await settle();
      expect(loaded()).toContain(1);

      touch(1, 'touchstart');
      touch(1, 'touchend');
      const page = container().getBoundingClientRect()[vertical ? 'width' : 'height'];
      const end = scrollStart(vertical) + page * 18;
      while (scrollStart(vertical) < end && loaded().includes(1)) {
        paginator.containerPosition += vertical ? -40 : 40;
        await frames(1);
      }
      expect(loaded(), 'chapter 1 is still loaded 18 pages on').not.toContain(1);
    });
  });
});
