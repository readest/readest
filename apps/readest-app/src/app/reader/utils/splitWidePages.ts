import type { BookDoc } from '@/libs/document';
import type { FoliateView, Renderer } from '@/types/view';
import { getFixedLayoutDocs } from './fixedLayoutDocs';
import { cropComicPage, type Crop } from './trimComicMargins';

// The wide pages split in two. Each keeps the part of its image to split:
// all of it, or what Trim White Margins left.
const pages = new WeakMap<Document, Crop & { index: number; second: boolean; rtl: boolean }>();

const showHalf = (doc: Document, second: boolean) => {
  const page = pages.get(doc)!;
  page.second = second;
  const { left, top, height, rtl } = page;
  const width = Math.ceil(page.width / 2);
  cropComicPage(doc, {
    left: second === rtl ? left : left + page.width - width,
    top,
    width,
    height,
  });
};

/**
 * Lay a wide comic page out as one of its halves as it loads. The renderer fits,
 * zooms, pans and turns the half like any page, and a page turn, which slides the
 * page in before it lands, already shows the half it lands on.
 */
export const splitWidePage = (
  doc: Document,
  book: BookDoc,
  renderer: Renderer,
  index: number,
  crop?: Crop,
) => {
  const image = doc.images[0];
  if (renderer.scrolled || !image?.naturalWidth) return;
  const { naturalWidth: width, naturalHeight: height } = image;
  const page = crop ?? { left: 0, top: 0, width, height };
  if (page.width <= page.height) return;
  pages.set(doc, { ...page, index, second: false, rtl: book.dir === 'rtl' });
  showHalf(doc, index < renderer.primaryIndex);
};

/** Turn through both halves of a split page, and reopen the book on the half it was left on. */
export const bindSplitPages = (view: FoliateView, hash: string) => {
  const { renderer } = view;
  const { next, prev, beginPageTurn, getPageTurnKey } = renderer;
  // The section left on its second half. Both halves have the same location.
  const key = `comic-half:${hash}`;
  let previous = -1;
  let second = false;

  const shownDoc = () => {
    const { primaryIndex, scrolled } = renderer;
    const doc = renderer.getContents().find(({ index }) => index === primaryIndex)?.doc;
    return !scrolled && doc && pages.has(doc) ? doc : undefined;
  };

  const step = (forward: boolean) => {
    const doc = shownDoc();
    if (!doc || second === forward) return false;
    second = forward;
    showHalf(doc, second);
    renderer.scrollTop = 0;
    // The page's box stays the same. Handwriting measures it again when its style changes.
    const frame = doc.defaultView!.frameElement as HTMLElement;
    frame.style.setProperty('--comic-half', second ? '2' : '1');
    const { primaryIndex: index } = renderer;
    const detail = { reason: 'page', range: null, index, fraction: 0, size: 1 };
    renderer.dispatchEvent(new CustomEvent('relocate', { detail }));
    return true;
  };
  renderer.next = async (...args) => {
    if (!step(true)) await next.apply(renderer, args);
  };
  renderer.prev = async (...args) => {
    if (!step(false)) await prev.apply(renderer, args);
  };
  // Also what atStart and atEnd go by, so a swipe reaches the last half of the book.
  renderer.getPageTurnKey = (delta = 0) => {
    const half = delta ? delta > 0 : second;
    const leaving = delta && half === second;
    if (leaving || !shownDoc()) return getPageTurnKey!.call(renderer, delta);
    return `${getPageTurnKey!.call(renderer)}/${half ? 2 : 1}`;
  };

  renderer.addEventListener('relocate', (event) => {
    if (renderer.scrolled) return;
    const { reason } = (event as CustomEvent).detail;
    const { primaryIndex } = renderer;
    if (previous < 0) second = localStorage.getItem(key) === String(primaryIndex);
    // Only a page turn back lands on the second half; a jump starts at the first.
    else if (primaryIndex !== previous) second = reason === 'page' && primaryIndex < previous;
    previous = primaryIndex;
    for (const doc of getFixedLayoutDocs(renderer)) {
      const page = pages.get(doc);
      if (!page) continue;
      const half = page.index === primaryIndex ? second : page.index < primaryIndex;
      if (page.second !== half) showHalf(doc, half);
    }
    const split = !!shownDoc();
    if (split && second) localStorage.setItem(key, String(primaryIndex));
    else localStorage.removeItem(key);
    // A retained turn moves a whole page, so the halves turn with next and prev.
    renderer.beginPageTurn = split ? undefined : beginPageTurn;
  });
};
