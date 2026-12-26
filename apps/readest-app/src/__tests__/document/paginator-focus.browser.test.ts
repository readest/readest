// readest/readest#7732: the paginator takes focus only when a navigation asks
// for it, gives it back after a section load only when nothing else took it,
// and turns to the page of an element the browser scrolled to for focus.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { DocumentLoader } from '@/libs/document';
import type { BookDoc, SectionItem } from '@/libs/document';
import type { Renderer } from '@/types/view';

const EPUB_URL = new URL('../fixtures/data/sample-alice.epub', import.meta.url).href;

let book: BookDoc;

const loadEPUB = async () => {
  const resp = await fetch(EPUB_URL);
  const file = new File([await resp.arrayBuffer()], 'sample-alice.epub', {
    type: 'application/epub+zip',
  });
  return (await new DocumentLoader(file).open()).book;
};

// The focus handler checks for the browser's scroll on the next two frames.
const twoFrames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

// The fixture's chapters are several pages long at 800x600.
const CHAPTER = 6;

describe('Paginator focus (browser)', () => {
  let paginator: Renderer;
  let outside: HTMLButtonElement;

  beforeAll(async () => {
    book = await loadEPUB();
    await import('foliate-js/paginator.js');
  }, 30000);

  const waitForChapter = (index: number) =>
    vi.waitFor(
      () => {
        const chapter = paginator.getContents().find((c) => c.index === index);
        expect(chapter?.contentPages).toBeGreaterThan(0);
        return chapter!.doc;
      },
      { timeout: 10000 },
    );

  const setup = async ({ previousLoaded = true, singleColumn = false } = {}) => {
    outside = document.createElement('button');
    outside.textContent = 'Outside';
    document.body.appendChild(outside);
    paginator = document.createElement('foliate-paginator') as Renderer;
    Object.assign(paginator.style, {
      width: '800px',
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '40px',
    });
    if (singleColumn) paginator.setAttribute('max-column-count', '1');
    document.body.appendChild(paginator);
    paginator.open(book);
    await paginator.goTo({ index: CHAPTER });
    // The preceding chapter is inserted after goTo returns. Its width changes
    // every container position, even when the page in view stays the same.
    if (previousLoaded) await waitForChapter(CHAPTER - 1);
  };

  const primaryDoc = () => {
    const content = paginator.getContents().find((c) => c.index === paginator.primaryIndex);
    return content!.doc;
  };

  // A Range in the middle of the chapter, as a CFI resolves to.
  const midChapterRange = (doc: Document) => {
    const ps = doc.querySelectorAll('p');
    const p = ps[Math.floor(ps.length / 2)]!;
    const range = doc.createRange();
    range.setStart(p.firstChild!, 0);
    return range;
  };

  afterEach(() => {
    try {
      paginator?.destroy();
    } catch {
      /* iframe body may already be torn down */
    }
    paginator?.remove();
    outside?.remove();
  });

  it('leaves focus where it is when a navigation does not ask for it', async () => {
    await setup();
    outside.focus();
    await paginator.goTo({ index: CHAPTER, anchor: midChapterRange });
    await twoFrames();
    expect(document.activeElement).toBe(outside);
    expect(primaryDoc().activeElement).toBe(primaryDoc().body);
  });

  it('moves focus to the destination when the navigation asks for it', async () => {
    await setup();
    outside.focus();
    await paginator.goTo({ index: CHAPTER, anchor: midChapterRange, focus: true });
    await twoFrames();
    expect(document.activeElement).toBe(paginator);
    expect(primaryDoc().activeElement?.localName).toBe('p');
  });

  // A TOC entry for a chapter's start has no fragment: its anchor is 0.
  it.each([
    false,
    true,
  ])('moves focus to the start of a section when asked (scrolled: %s)', async (scrolled) => {
    await setup();
    if (scrolled) {
      paginator.setAttribute('flow', 'scrolled');
      await twoFrames();
    }
    outside.focus();
    await paginator.goTo({ index: CHAPTER + 2, focus: true });
    await twoFrames();
    expect(document.activeElement).toBe(paginator);
    const doc = primaryDoc();
    const focused = doc.activeElement as HTMLElement;
    expect(focused).not.toBe(doc.body);
    // The focused element is where the section starts: its first text.
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.textContent!.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    });
    expect(focused.contains(walker.nextNode())).toBe(true);
  });

  it('keeps a focused link in the tab order, with its focus ring', async () => {
    await setup();
    outside.focus();
    let link!: HTMLAnchorElement;
    await paginator.goTo({
      index: CHAPTER,
      anchor: (doc: Document) => {
        const p = doc.querySelectorAll('p')[3]!;
        link = doc.createElement('a');
        link.href = '#here';
        link.textContent = 'a link';
        p.prepend(link);
        // a Range starting in the link, as a CFI to it resolves
        const range = doc.createRange();
        range.setStart(link.firstChild!, 0);
        return range;
      },
      focus: true,
    });
    await twoFrames();
    expect(primaryDoc().activeElement).toBe(link);
    expect(link.tabIndex).toBe(0);
    expect(link.style.outline).toBe('');
  });

  it('focuses the start of a short section, not the next one, when scrolled', async () => {
    await setup();
    paginator.setAttribute('flow', 'scrolled');
    // Tall enough that "About" fills well under half of it
    paginator.style.height = '2400px';
    // Load "About" and the sections after it first, so the next one is
    // already rendered below it when the jump lands.
    await paginator.goTo({ index: 2 });
    outside.focus();
    // "About" is far shorter than the viewport; the next section is preloaded
    // below it and covers the viewport's centre.
    await paginator.goTo({ index: 1, focus: true });
    await twoFrames();
    expect(document.activeElement).toBe(paginator);
    const about = paginator.getContents().find((c) => c.index === 1)!.doc;
    expect(about.activeElement).not.toBe(about.body);
  });

  it('keeps a field the user focused while a navigation that asks for focus ran', async () => {
    await setup();
    outside.focus();
    const field = document.createElement('input');
    document.body.appendChild(field);
    try {
      // The user clicks into a field before the destination is reached.
      paginator.addEventListener('relocate', () => field.focus(), { once: true });
      await paginator.goTo({ index: CHAPTER, anchor: midChapterRange, focus: true });
      await twoFrames();
      expect(document.activeElement).toBe(field);
    } finally {
      field.remove();
    }
  });

  it('turns to the page of a focused element in a neighboring section', async () => {
    await setup({ singleColumn: true });
    // At the end of the section, the next one is preloaded next to it.
    await paginator.goTo({ index: CHAPTER, anchor: 1 });
    const next = await waitForChapter(CHAPTER + 1);
    const target = next.querySelector('p')!;
    target.tabIndex = 0;
    const frame = next.defaultView!.frameElement!;
    const left = () => frame.getBoundingClientRect().left + target.getBoundingClientRect().left;
    const box = paginator.getBoundingClientRect();
    expect(left()).toBeGreaterThanOrEqual(box.right);

    target.focus(); // Tab past the end of this section into the next one
    // WebKit can scroll for focus after both animation frames have run.
    await vi.waitFor(() => {
      expect(left()).toBeGreaterThanOrEqual(box.left - 1);
      expect(left()).toBeLessThan(box.right);
    });
  });

  it('keeps the focus another element took while a navigation ran', async () => {
    await setup();
    paginator.focusView!();
    await twoFrames();
    // The book had focus when the navigation started; a dialog takes it
    // before the navigation ends.
    paginator.addEventListener('relocate', () => outside.focus(), { once: true });
    await paginator.goTo({ index: CHAPTER, anchor: 0.5 });
    await twoFrames();
    expect(document.activeElement).toBe(outside);
  });

  // readest/readest#8972: on a slow device the frame after the focus can come
  // after the paginator has already reported the browser's scroll. In WebKit
  // the browser's scroll itself can come after that frame.
  it.each([
    false,
    true,
  ])('turns to the page of an element the browser scrolled to for focus (late frame: %s)', async (lateFrame) => {
    await setup();
    const doc = primaryDoc();
    const ps = [...doc.querySelectorAll('p')];
    const target = ps[Math.floor(ps.length * 0.7)]!;
    target.tabIndex = 0;
    // Where the paginator itself puts that element: the start of its page.
    await paginator.scrollToAnchor!(target);
    const expected = paginator.containerPosition;
    await paginator.goTo({ index: CHAPTER });
    await twoFrames();
    expect(paginator.containerPosition).not.toBe(expected);

    const raf = window.requestAnimationFrame;
    if (lateFrame) {
      // Hold the frame the focus asks for until the paginator relocates.
      const relocated = new Promise((r) =>
        paginator.addEventListener('relocate', r, { once: true }),
      );
      window.requestAnimationFrame = (cb) => {
        relocated.then(() => raf(cb));
        return 0;
      };
    }
    try {
      target.focus(); // like Tab or a screen reader moving focus: scrolls into view
    } finally {
      window.requestAnimationFrame = raf;
    }
    await vi.waitFor(() => expect(paginator.containerPosition).toBe(expected), { timeout: 3000 });
  });

  // readest/readest#8992: a jump into another section shows its page before
  // it relocates. Focusing the destination, a paragraph that can start on the
  // page before, scrolls nothing and must not turn back to it.
  it.each([
    0.25, 0.5, 0.75,
  ])('stays on the page a jump into another section asks for when it takes focus (%s)', async (fraction) => {
    await setup();
    const land = async (focus: boolean) => {
      await paginator.goTo({ index: 1 });
      outside.focus();
      let last: { index?: number; fraction?: number } = {};
      const onRelocate = (e: Event) => (last = (e as CustomEvent).detail);
      paginator.addEventListener('relocate', onRelocate);
      await paginator.goTo({ index: CHAPTER + 2, anchor: fraction, focus });
      await twoFrames();
      paginator.removeEventListener('relocate', onRelocate);
      expect(last.index).toBe(CHAPTER + 2);
      return { index: last.index, fraction: last.fraction };
    };
    const expected = await land(false);
    expect(await land(true)).toEqual(expected);
  });

  it('does not move when focus returns to an element without scrolling', async () => {
    await setup();
    const doc = primaryDoc();
    const first = doc.querySelector('p')!;
    first.tabIndex = -1;
    first.focus({ preventScroll: true });
    await twoFrames();
    const start = paginator.containerPosition;
    await paginator.next();
    await vi.waitFor(() => expect(paginator.containerPosition).toBeGreaterThan(start), {
      timeout: 3000,
    });
    const before = paginator.containerPosition;
    // The window becoming active again re-fires focus on the element that
    // held it, pages ago.
    first.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await twoFrames();
    expect(paginator.containerPosition).toBe(before);
  });

  // readest/readest#9016: a chapter that loads before the page moves the
  // container to keep the page in view. That is no scroll for the focus.
  it('keeps the page when the chapter before it loads before the focus is checked', async () => {
    const previous = book.sections[CHAPTER - 1] as SectionItem & { load: () => Promise<string> };
    const load = previous.load;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    previous.load = () => released.then(() => load.call(previous));
    const raf = window.requestAnimationFrame;
    const held: FrameRequestCallback[] = [];
    try {
      await setup({ previousLoaded: false });
      await paginator.next();
      expect(paginator.page).toBe(1);
      const first = primaryDoc().querySelector('p')!;
      first.tabIndex = -1;
      window.requestAnimationFrame = (cb) => held.push(cb);
      first.focus({ preventScroll: true });
      window.requestAnimationFrame = raf;
      expect(held).toHaveLength(1);

      const position = paginator.containerPosition;
      release();
      await vi.waitFor(() => expect(paginator.containerPosition).toBeGreaterThan(position), {
        timeout: 10000,
      });
      held.forEach((cb) => raf(cb));
      await twoFrames();
      expect(paginator.primaryIndex).toBe(CHAPTER);
      expect(paginator.page).toBe(1);
    } finally {
      window.requestAnimationFrame = raf;
      previous.load = load;
      release();
    }
  });
});
