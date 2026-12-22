import type { BookDoc } from '@/libs/document';
import type { ComicPanel, ViewSettings } from '@/types/book';
import type { FoliateView, Renderer } from '@/types/view';
import { getFixedLayoutDocs } from './fixedLayoutDocs';
import { setPageSize } from './pageMargins';
import { cropComicPage, type Crop } from './trimComicMargins';

type Page = {
  index: number;
  position: number;
  count: number;
  panels?: ComicPanel[];
  show: (position: number) => void;
};
const pages = new WeakMap<Document, Page>();

// All panels on a page share one frame. Fit the marked area inside it and
// keep the original image coordinates for handwriting, even over a gutter.
function showPanel(doc: Document, panel: ComicPanel, w: number, h: number) {
  const { naturalWidth: width, naturalHeight: height } = doc.images[0]!;
  const scale = Math.min(w / (panel.w * width), h / (panel.h * height));
  const left = (panel.x + panel.w / 2) * width * scale - w / 2;
  const top = (panel.y + panel.h / 2) * height * scale - h / 2;
  setPageSize(doc, width * scale, height * scale, left, top, w, h);
  Object.assign(doc.body.style, {
    width: width + 'px',
    height: height + 'px',
    left: -left + 'px',
    top: -top + 'px',
    transformOrigin: '0 0',
    scale: String(scale),
    clipPath:
      'inset(' +
      [panel.y, 1 - panel.x - panel.w, 1 - panel.y - panel.h, panel.x]
        .map((value) => value * 100 + '%')
        .join(' ') +
      ')',
  });
}

export const splitWidePage = (
  doc: Document,
  book: BookDoc,
  renderer: Renderer,
  index: number,
  crop?: Crop,
  panels?: ComicPanel[],
) => {
  const image = doc.images[0];
  if (renderer.scrolled || !image?.naturalWidth) return;
  const { naturalWidth: width, naturalHeight: height } = image;
  const page = crop ?? { left: 0, top: 0, width, height };
  const guided = !!panels?.length;
  if (!guided && page.width <= page.height) return;
  const half = Math.ceil(page.width / 2);
  const w = renderer.clientWidth || width;
  const h = renderer.clientHeight || height;
  const count = panels?.length || 2;
  const part: Page = {
    index,
    count,
    panels,
    position: index < renderer.primaryIndex ? count - 1 : 0,
    show(position) {
      part.position = position;
      if (guided) return showPanel(doc, panels[position]!, w, h);
      const left = (position === 1) === (book.dir === 'rtl');
      cropComicPage(doc, {
        ...page,
        width: half,
        left: left ? page.left : page.left + page.width - half,
      });
    },
  };
  pages.set(doc, part);
  part.show(part.position);
};

/** Turn through the marked panels or both halves of a split page. */
export const bindSplitPages = (
  view: FoliateView,
  hash: string,
  guide?: ViewSettings['comicPanels'],
  onPanel?: (page: number, position: number, count: number) => void,
) => {
  const { renderer } = view;
  const { next, prev, beginPageTurn, getPageTurnKey } = renderer;
  const key = `comic-half:${hash}`;
  let previous = -1;
  const shownDoc = () => {
    const { primaryIndex, scrolled } = renderer;
    const doc = renderer.getContents().find(({ index }) => index === primaryIndex)?.doc;
    return !scrolled && doc && pages.has(doc) ? doc : undefined;
  };
  const step = (delta: number) => {
    const doc = shownDoc();
    if (!doc) return false;
    const part = pages.get(doc)!;
    const position = part.position + delta;
    if (position < 0 || position >= part.count) return false;
    part.show(position);
    renderer.scrollTop = 0;
    const frame = doc.defaultView!.frameElement as HTMLElement;
    frame.style.setProperty('--comic-half', String(position + 1));
    const detail = { reason: 'page', range: null, index: part.index, fraction: 0, size: 1 };
    renderer.dispatchEvent(new CustomEvent('relocate', { detail }));
    return true;
  };
  renderer.next = async (...args) => {
    if (!step(1)) await next.apply(renderer, args);
  };
  renderer.prev = async (...args) => {
    if (!step(-1)) await prev.apply(renderer, args);
  };
  renderer.getPageTurnKey = (delta = 0) => {
    const doc = shownDoc();
    if (doc) {
      const part = pages.get(doc)!;
      const position = part.position + delta;
      if (position >= 0 && position < part.count)
        return `${getPageTurnKey!.call(renderer)}/${position + 1}`;
    }
    return getPageTurnKey!.call(renderer, delta);
  };

  renderer.addEventListener('relocate', (event) => {
    if (renderer.scrolled) return;
    const { reason } = (event as CustomEvent).detail;
    const { primaryIndex } = renderer;
    for (const doc of getFixedLayoutDocs(renderer)) {
      const part = pages.get(doc);
      if (!part) continue;
      let position = part.index < primaryIndex ? part.count - 1 : 0;
      if (part.index === primaryIndex) {
        if (previous < 0) {
          if (part.panels)
            position = guide?.page === primaryIndex ? Math.min(guide.position, part.count - 1) : 0;
          else position = localStorage.getItem(key) === String(primaryIndex) ? 1 : 0;
        } else if (previous === primaryIndex) position = part.position;
        else if (reason === 'page' && primaryIndex < previous) position = part.count - 1;
      }
      if (part.position !== position) part.show(position);
    }
    previous = primaryIndex;
    const doc = shownDoc();
    const part = doc && pages.get(doc);
    if (part && !part.panels && part.position === 1)
      localStorage.setItem(key, String(primaryIndex));
    else localStorage.removeItem(key);
    onPanel?.(primaryIndex, part?.position ?? 0, part?.panels?.length ?? 0);
    renderer.beginPageTurn = part ? undefined : beginPageTurn;
  });
};
