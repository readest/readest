import type { BookDoc, SectionItem } from '@/libs/document';
import type { FoliateView, Renderer } from '@/types/view';
import { getFixedLayoutDocs } from './fixedLayoutDocs';
import { setPageSize, type Crop } from './pageMargins';
import { cropComicPage } from './trimComicMargins';
import { cropPDFPage, getPDFPage, setPDFBodySize } from './trimPDFMargins';

type GoToTarget = Parameters<Renderer['goTo']>[0];
type Halves = [Crop, Crop];
type PDFSection = SectionItem & { load: () => Promise<{ data: string }> };

// The wide pages of paged reading, which shows one half at a time.
const pages = new WeakMap<Document, { index: number; halves: Halves; second: boolean }>();
// The wide pages of vertical scrolling, which shows the halves one below the
// other, by where the second one starts, as a fraction of the frame.
const stacks = new WeakMap<Document, number>();

/** Whether the text is on a page shown one half at a time, which turns to it. */
export const isOnSplitPage = (range: Range) => pages.has(range.startContainer.ownerDocument!);

const isPDFPage = (doc: Document) => !!doc.querySelector('.textLayer');

const showHalf = (doc: Document, second: boolean) => {
  const page = pages.get(doc)!;
  page.second = second;
  const crop = isPDFPage(doc) ? cropPDFPage : cropComicPage;
  crop(doc, page.halves[second ? 1 : 0]);
};

const stackHalves = (
  doc: Document,
  renderer: Renderer,
  size: Omit<Crop, 'left' | 'top'>,
  halves: Halves,
) => {
  const { width, height } = halves[0];
  // As far apart as two pages of the strip are at this width.
  const gap =
    (2 * parseFloat(renderer.getAttribute('scroll-gap') ?? '4') * width) / renderer.clientWidth;
  const parts = halves.map((half, i) => ({ ...half, y: i * (height + gap) }));
  const total = 2 * height + gap;
  setPageSize(doc, size, parts);
  stacks.set(doc, (height + gap) / total);
  // Fit Page fits and stops at each half. PDF.js draws the page and places its
  // text and links that way.
  (doc as Document & { pageParts?: typeof parts }).pageParts = parts;

  if (isPDFPage(doc)) {
    setPDFBodySize(doc, width, total);
    // Trimming has moved the page as a whole.
    for (const layer of doc.body.children)
      Object.assign((layer as HTMLElement).style, { position: '', inset: '' });
  } else {
    Object.assign(doc.body.style, {
      width: `${width}px`,
      height: `${total}px`,
      left: '0',
      top: '0',
      overflow: 'clip',
    });
    const image = doc.images[0]!;
    image.after(image.cloneNode());
    parts.forEach(({ left, top, y }, i) => {
      const right = size.width - left - width;
      const bottom = size.height - top - height;
      Object.assign(doc.images[i]!.style, {
        position: 'absolute',
        left: `${-left}px`,
        top: `${y - top}px`,
        clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px)`,
      });
    });
  }
  // Leave the space between the halves to the strip behind them, as between two
  // pages. A body's background fills the whole frame unless the root has one.
  const [end, start] = [height, height + gap].map((y) => `${(y / total) * 100}%`);
  doc.body.style.clipPath = `polygon(0 0, 100% 0, 100% ${end}, 0 ${end}, 0 ${start}, 100% ${start}, 100% 100%, 0 100%)`;
  doc.documentElement.style.backgroundImage = 'linear-gradient(transparent, transparent)';
};

/**
 * Lay a wide page of a comic or PDF out in two halves as it loads: one at a time in
 * paged reading, one below the other in vertical scrolling. The renderer fits, zooms,
 * pans and turns it like any page, and a page turn, which slides the page in before it
 * lands, already shows the half it lands on.
 */
export const splitWidePage = (
  doc: Document,
  book: BookDoc,
  renderer: Renderer,
  index: number,
  crop?: Crop,
) => {
  if (renderer.scrolled && renderer.getAttribute('scroll-direction') === 'horizontal') return;
  const image = doc.images[0];
  const size = isPDFPage(doc)
    ? getPDFPage(doc)
    : image && { width: image.naturalWidth, height: image.naturalHeight };
  if (!size?.width) return;
  const page = crop ?? { left: 0, top: 0, width: size.width, height: size.height };
  if (size.width <= size.height || page.width <= page.height) return;
  const width = Math.ceil(page.width / 2);
  const left = { ...page, width };
  const right = { ...left, left: page.left + page.width - width };
  const halves: Halves = book.dir === 'rtl' ? [right, left] : [left, right];
  if (renderer.scrolled) {
    stackHalves(doc, renderer, size, halves);
  } else {
    pages.set(doc, { index, halves, second: false });
    showHalf(doc, index < renderer.primaryIndex);
  }
};

/**
 * Show a wide page of a PDF without another beside it, as a comic's wide page is, so
 * that each turn has one half to go to. The renderer pairs pages again after they load.
 */
export const withWidePagesAlone = (book: BookDoc): BookDoc => ({
  ...book,
  // Only these are marked: the book also opens without its pages split.
  sections: book.sections.map((section) =>
    Object.assign(Object.create(section) as SectionItem, {
      async load(this: SectionItem) {
        const page = await (section as PDFSection).load();
        const [, width, height] = page.data.match(/width=([\d.]+), height=([\d.]+)/) ?? [];
        if (Number(width) > Number(height)) this.pageSpread = 'center';
        return page;
      },
    }),
  ),
});

/** Turn through both halves of a split page, and reopen the book on the half it was left on. */
export const bindSplitPages = (view: FoliateView, hash: string) => {
  const { renderer } = view;
  const { next, prev, goTo, beginPageTurn, getPageTurnKey } = renderer;
  // The section left on its second half. Both halves have the same location.
  const key = `comic-half:${hash}`;
  const saved = localStorage.getItem(key);
  let previous = -1;
  let second = false;
  let jump = {};
  const placed = new WeakSet<Document>();

  const docAt = (index: number) =>
    renderer.getContents().find((content) => content.index === index)?.doc;
  const shownDoc = () => {
    const doc = docAt(renderer.primaryIndex);
    return !renderer.scrolled && doc && pages.has(doc) ? doc : undefined;
  };
  // How far down the view the second half of a scrolled page starts.
  const secondHalfTop = (doc: Document) => {
    const { top, height } = doc.defaultView!.frameElement!.getBoundingClientRect();
    return top + stacks.get(doc)! * height - renderer.getBoundingClientRect().top;
  };

  const step = (forward: boolean) => {
    const doc = shownDoc();
    if (!doc || second === forward) return false;
    second = forward;
    showHalf(doc, second);
    renderer.scrollTop = 0;
    // The page's box stays the same. Handwriting measures it again when its style changes,
    // and PDF.js draws the part on screen sharper when what is around the page scrolls.
    const frame = doc.defaultView!.frameElement as HTMLElement;
    frame.style.setProperty('--comic-half', second ? '2' : '1');
    frame.parentElement!.dispatchEvent(new Event('scroll'));
    const { primaryIndex: index } = renderer;
    const detail = { reason: 'page', range: null, index, fraction: 0, size: 1 };
    renderer.dispatchEvent(new CustomEvent('relocate', { detail }));
    return true;
  };
  renderer.next = async (...args) => {
    jump = {};
    if (!step(true)) await next.apply(renderer, args);
  };
  renderer.prev = async (...args) => {
    jump = {};
    if (!step(false)) await prev.apply(renderer, args);
  };
  // Also what atStart and atEnd go by, so a swipe reaches the last half of the book.
  renderer.getPageTurnKey = (delta = 0) => {
    const half = delta ? delta > 0 : second;
    const leaving = delta && half === second;
    if (leaving || !shownDoc()) return getPageTurnKey!.call(renderer, delta);
    return `${getPageTurnKey!.call(renderer)}/${half ? 2 : 1}`;
  };

  // Show the half the text is on. Stacked, the page can be much taller than the view:
  // text out of it goes to its middle.
  const showText = (range: Range) => {
    const doc = range.startContainer.ownerDocument;
    const rect = Array.from(range.getClientRects()).find(({ width, height }) => width && height);
    if (!doc || !rect) return;
    const x = rect.left + rect.width / 2;
    if (doc === shownDoc()) {
      if (x < 0 || x >= doc.defaultView!.innerWidth) step(!second);
    } else if (stacks.has(doc)) {
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
      const view = renderer.getBoundingClientRect();
      const top = frame.top + rect.top - view.top;
      if (top < 0 || top + rect.height > view.height)
        renderer.scrollTop += top + rect.height / 2 - view.height / 2;
    }
  };
  renderer.scrollToAnchor = (anchor) => {
    if (typeof anchor === 'object' && 'startContainer' in anchor && shownDoc()) showText(anchor);
  };
  renderer.goTo = async (target: GoToTarget) => {
    const current = (jump = {});
    const { index, anchor } = await target;
    await goTo.call(renderer, target);
    if (typeof anchor !== 'function') return;
    // The text of a PDF page comes in after the page, and ends with this element.
    for (let tries = 0; tries < 100 && jump === current; tries++) {
      const doc = docAt(index);
      if (doc && !(isPDFPage(doc) && (pages.has(doc) || stacks.has(doc)))) return;
      const text = doc?.querySelector('.textLayer:has(.endOfContent)');
      if (text) {
        const range = anchor(doc!);
        if (range && 'startContainer' in range && text.contains(range.startContainer))
          showText(range);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  renderer.addEventListener('relocate', (event) => {
    // On the page after the last one, the book is still left on that one.
    if (getPageTurnKey?.call(renderer) === 'end') return;
    const { scrolled, primaryIndex } = renderer;
    const { reason } = (event as CustomEvent).detail;
    if (previous < 0) second = saved === String(primaryIndex);
    // Only a page turn back lands on the second half; a jump starts at the first.
    else if (primaryIndex !== previous)
      second = !scrolled && reason === 'page' && primaryIndex < previous;
    previous = primaryIndex;
    const doc = docAt(primaryIndex);
    const stacked = scrolled && !!doc && stacks.has(doc);
    if (stacked) second = secondHalfTop(doc) <= renderer.clientHeight / 2;
    else if (!scrolled) {
      for (const doc of getFixedLayoutDocs(renderer)) {
        const page = pages.get(doc);
        if (!page) continue;
        const half = page.index === primaryIndex ? second : page.index < primaryIndex;
        if (page.second !== half) showHalf(doc, half);
      }
    }
    const split = !!shownDoc();
    // A scrolled page that has yet to load can still be the one left on its second half.
    if ((split || stacked || (scrolled && !doc)) && second)
      localStorage.setItem(key, String(primaryIndex));
    else localStorage.removeItem(key);
    // A retained turn moves a whole page, so the halves turn with next and prev.
    renderer.beginPageTurn = split ? undefined : beginPageTurn;
  });
  // Dispatched first when a scrolled page has its place in the strip.
  renderer.addEventListener('create-overlayer', (event) => {
    const { doc, index } = (event as CustomEvent).detail;
    if (!stacks.has(doc) || placed.has(doc)) return;
    placed.add(doc);
    // It can load before the first relocate.
    const left = previous < 0 ? saved === String(index) : second && index === previous;
    if (left && index === renderer.primaryIndex) renderer.scrollTop += secondHalfTop(doc);
  });
};
