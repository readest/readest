import type { TranslationFunc } from '@/hooks/useTranslation';
import type { FoliateView } from '@/types/view';
import { type Crop, originalPageRect } from './pageMargins';

/** A part of a page, with its corners within it from the top left down and around. */
export type Panel = Crop & { corners: [number, number][] };

// The page on screen in Panel View.
const pages = new WeakMap<
  Document,
  { open: (event: MouseEvent) => boolean; close: () => boolean }
>();

/** Show the panel tapped on a whole page. */
export const openPanel = (event: MouseEvent) =>
  !!pages.get((event.target as Node).ownerDocument!)?.open(event);

/** Go back to the whole page from a panel of it. */
export const closePanel = (doc: Document) => !!pages.get(doc)?.close();

// Tall enough to tell a gutter from the line around a panel.
const SAMPLE_HEIGHT = 1100;
// How long a page turn waits for the panels of the page it leaves.
const MAX_WAIT = 1200;

const sample = async (image: HTMLImageElement) => {
  const scale = Math.min(1, SAMPLE_HEIGHT / image.naturalHeight);
  const width = Math.round(image.naturalWidth * scale);
  const height = Math.round(image.naturalHeight * scale);
  // Drawing a large scan straight away would hold up the page being read.
  const bitmap = await createImageBitmap(image, {
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: 'medium',
  });
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return ctx.getImageData(0, 0, width, height);
};

/** Turn through the panels of each page, and reopen the book at the one it was left on. */
export const bindComicPanels = (
  view: FoliateView,
  hash: string,
  _: TranslationFunc,
  splitWidePages = false,
) => {
  const { renderer } = view;
  const { next, prev, beginPageTurn, getPageTurnKey, previewPage, pinchZoom } = renderer;
  const key = `comic-panel:${hash}`;
  const [savedPage, savedPosition] = localStorage.getItem(key)?.split('/').map(Number) ?? [];
  const worker = new Worker(new URL('../../../workers/comic-panels.worker.ts', import.meta.url), {
    type: 'module',
  });
  const found = new Map<number, Panel[]>();
  const reading = new Map<number, Promise<void>>();
  let page = -1;
  let position = 0;
  let isWhole = false;
  // What the renderer lays the page out in, while it shows a panel.
  let box: HTMLElement | undefined;

  const status = document.createElement('div');
  status.className = 'sr-only';
  status.setAttribute('role', 'status');
  view.parentElement?.append(status);

  const findPanels = async (image: HTMLImageElement, index: number) => {
    const pixels = await sample(image);
    const panels = await new Promise<Panel[]>((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => resolve(data);
      const request = { image: pixels, rtl: view.book.dir === 'rtl', port: port2 };
      worker.postMessage(request, [pixels.data.buffer, port2]);
    });
    found.set(index, panels);
    if (index === renderer.primaryIndex) layout();
  };
  // Pages load before the turn to them, so most have their panels by then.
  const readPage = (doc: Document, index: number) => {
    const image = doc.images[0];
    if (renderer.scrolled || reading.has(index) || !image?.naturalWidth) return;
    const isTall = image.naturalHeight > image.naturalWidth;
    // A page unloaded meanwhile is read when it is next on screen.
    const retry = () => void reading.delete(index);
    reading.set(index, isTall ? findPanels(image, index).catch(retry) : Promise.resolve());
  };

  /** Scale and move the page so that the panel fills the view, and hide the rest of it. */
  const fitPanel = (frame: Element, panel: Panel) => {
    const element = frame.parentElement!;
    const image = originalPageRect(frame);
    const bounds = element.getBoundingClientRect();
    const area = renderer.getBoundingClientRect();
    const width = panel.width * image.width;
    const height = panel.height * image.height;
    const left = image.left + panel.left * image.width - bounds.left;
    const top = image.top + panel.top * image.height - bounds.top;
    const scale = Math.min(area.width / width, area.height / height);
    const x = area.left + area.width / 2 - (bounds.left + bounds.width / 2);
    const y = area.top + area.height / 2 - (bounds.top + bounds.height / 2);
    const corners = panel.corners.map(([u, v]) => `${left + u * width}px ${top + v * height}px`);
    element.style.clipPath = `polygon(${corners.join()})`;
    element.style.scale = `${scale}`;
    element.style.translate = `${x + scale * (bounds.width / 2 - left - width / 2)}px ${y + scale * (bounds.height / 2 - top - height / 2)}px`;
    return element;
  };

  const showWholePage = () => {
    for (const name of ['clip-path', 'scale', 'translate']) box?.style.removeProperty(name);
    box = undefined;
    renderer.style.overflow = '';
    Reflect.deleteProperty(renderer, 'isOverflowX');
    Reflect.deleteProperty(renderer, 'isOverflowY');
  };

  const layout = (isBack = false) => {
    const index = renderer.primaryIndex;
    const doc = renderer.getContents().find((content) => content.index === index)?.doc;
    showWholePage();
    if (!doc) return;
    if (index !== page) {
      const isResumed = page < 0 && index === savedPage;
      position = isResumed ? savedPosition! : isBack ? Infinity : 0;
      page = index;
      isWhole = false;
    }
    readPage(doc, index);
    const isShown = !renderer.scrolled && getPageTurnKey?.call(renderer) !== 'end';
    const panels = (isShown && found.get(index)) || [];
    if (panels.length) {
      position = Math.min(position, panels.length - 1);
      pages.set(doc, { open, close });
      if (!isWhole) {
        // A page zoomed in on pans and scrolls. The panel doesn't.
        renderer.style.overflow = 'clip';
        const value = false;
        Object.defineProperty(renderer, 'isOverflowX', { value, configurable: true });
        Object.defineProperty(renderer, 'isOverflowY', { value, configurable: true });
        box = fitPanel(doc.defaultView!.frameElement!, panels[position]!);
      }
    }
    // A retained turn moves a whole page. Split Wide Pages, bound first, has
    // already decided for a wide one.
    const image = doc.images[0];
    const isSplit = splitWidePages && image && image.naturalWidth > image.naturalHeight;
    if (!isSplit) renderer.beginPageTurn = box ? undefined : beginPageTurn;
    renderer.previewPage = box ? undefined : previewPage;

    if (box) localStorage.setItem(key, `${page}/${position}`);
    else if (found.has(index)) localStorage.removeItem(key);
    // The reader announces the page as it turns.
    const text = box
      ? _('Panel {{n}} of {{total}}', { n: position + 1, total: panels.length })
      : isWhole
        ? _('Page {{number}}', { number: page + 1 })
        : '';
    if (status.textContent !== text) status.textContent = text;
  };

  // As Split Wide Pages does for a half: the reader follows the page through this event.
  const relocate = () => {
    const detail = { reason: 'page', range: null, index: page, fraction: 0, size: 1 };
    renderer.dispatchEvent(new CustomEvent('relocate', { detail }));
  };
  const close = () => {
    if (!box) return false;
    isWhole = true;
    relocate();
    return true;
  };
  const open = (event: MouseEvent) => {
    const image = event.target as Element;
    if (box || image.nodeName !== 'IMG') return false;
    const rect = image.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    const index = found.get(page)!.findIndex(({ left, top, width, height, corners }) => {
      const [u, v] = [(x - left) / width, (y - top) / height];
      return corners.every(([x1, y1], i) => {
        const [x2, y2] = corners[(i + 1) % corners.length]!;
        return (x2 - x1) * (v - y1) <= (y2 - y1) * (u - x1);
      });
    });
    if (index < 0) return false;
    position = index;
    isWhole = false;
    relocate();
    return true;
  };

  // Each turn starts from where the one before it ended.
  let turns = Promise.resolve();
  const turn = (delta: 1 | -1, args: Parameters<typeof next>) => {
    const result = turns.then(async () => {
      const wait = new Promise((resolve) => setTimeout(resolve, MAX_WAIT));
      await Promise.race([reading.get(renderer.primaryIndex), wait]);
      if (box && found.get(page)![position + delta]) {
        position += delta;
        relocate();
      } else await (delta > 0 ? next : prev).apply(renderer, args);
    });
    turns = result.catch(() => {});
    return result;
  };
  renderer.next = (...args) => turn(1, args);
  renderer.prev = (...args) => turn(-1, args);
  renderer.getPageTurnKey = (delta = 0) =>
    box && found.get(page)![position + delta]
      ? `${getPageTurnKey?.call(renderer)}/${position + delta}`
      : (getPageTurnKey?.call(renderer, delta) ?? null);
  // Zooming is for the whole page: a panel already fills the view.
  renderer.pinchZoom = (...args) => {
    close();
    pinchZoom?.apply(renderer, args);
  };
  const zoomed = new MutationObserver(close);
  zoomed.observe(renderer, { attributeFilter: ['zoom', 'scale-factor'] });

  const onLoad = (event: Event) => {
    const { doc, index } = (event as CustomEvent<{ doc: Document; index: number }>).detail;
    readPage(doc, index);
  };
  const onRelocate = (event: Event) =>
    layout((event as CustomEvent).detail.reason === 'page' && renderer.primaryIndex < page);
  renderer.addEventListener('load', onLoad);
  renderer.addEventListener('relocate', onRelocate);
  let pending = 0;
  const resized = new ResizeObserver(() => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => layout());
  });
  resized.observe(renderer);

  return () => {
    cancelAnimationFrame(pending);
    resized.disconnect();
    zoomed.disconnect();
    renderer.removeEventListener('load', onLoad);
    renderer.removeEventListener('relocate', onRelocate);
    worker.terminate();
    showWholePage();
    status.remove();
    Object.assign(renderer, { next, prev, beginPageTurn, getPageTurnKey, previewPage, pinchZoom });
  };
};
