import type { TranslationFunc } from '@/hooks/useTranslation';
import type { FoliateView } from '@/types/view';
import { type Crop, originalPageRect } from './pageMargins';
import { panelRenderers } from './pageOverflow';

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
  let activeDoc: Document | undefined;
  let disposed = false;
  const inactive = () => disposed || !renderer.isConnected;
  // A page the worker breaks on stays whole.
  const stopped = new AbortController();
  worker.onerror = () => stopped.abort();
  const found = new Map<number, Panel[]>();
  const reading = new Map<number, Promise<void>>();
  let page = -1;
  let position = 0;
  let isWhole = false;
  // What the renderer lays the page out in, while it shows a panel.
  let box: HTMLElement | undefined;
  // The zoom the panel was opened at.
  let zoom = '';
  const getZoom = () => `${renderer.getAttribute('zoom')} ${renderer.getAttribute('scale-factor')}`;

  // Scrolled mode places its strip at once, so it can't wait for this to be taken off.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(":host(:not([flow='scrolled'])) { overflow: clip !important; }");
  sheet.disabled = true;
  const root = renderer.shadowRoot!;
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];

  const status = document.createElement('div');
  status.className = 'sr-only';
  status.setAttribute('role', 'status');
  view.parentElement?.append(status);

  const findPanels = async (image: HTMLImageElement, index: number) => {
    const pixels = await sample(image);
    if (inactive()) return;
    let panels: Panel[] = [];
    if (!stopped.signal.aborted) {
      const { port1, port2 } = new MessageChannel();
      const request = { image: pixels, rtl: view.book.dir === 'rtl', port: port2 };
      try {
        worker.postMessage(request, [pixels.data.buffer, port2]);
        panels = await new Promise<Panel[]>((resolve) => {
          if (stopped.signal.aborted) return resolve([]);
          const fail = () => resolve([]);
          stopped.signal.addEventListener('abort', fail, { once: true });
          port1.onmessage = ({ data }) => {
            stopped.signal.removeEventListener('abort', fail);
            resolve(data);
          };
        });
      } finally {
        port1.close();
      }
    }
    if (inactive()) return;
    found.set(index, panels);
    if (index === renderer.primaryIndex) layout();
  };
  // Pages load before the turn to them, so most have their panels by then.
  const readPage = (doc: Document, index: number) => {
    const image = doc.images[0];
    if (renderer.scrolled || found.has(index) || reading.has(index) || !image?.naturalWidth) return;
    if (stopped.signal.aborted || image.naturalWidth >= image.naturalHeight) {
      found.set(index, []);
      return;
    }
    // A page unloaded meanwhile is read when it is next on screen.
    const done = () => void reading.delete(index);
    reading.set(index, findPanels(image, index).then(done, done));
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
    if (activeDoc) pages.delete(activeDoc);
    activeDoc = undefined;
    for (const name of ['clip-path', 'scale', 'translate']) box?.style.removeProperty(name);
    box = undefined;
    sheet.disabled = true;
    panelRenderers.delete(renderer);
    // For usePanelShown.
    renderer.dispatchEvent(new Event('panel-change'));
  };

  const layout = (isBack = false) => {
    const index = renderer.primaryIndex;
    const doc = renderer.getContents().find((content) => content.index === index)?.doc;
    if (!box || index !== page) zoom = getZoom();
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
      activeDoc = doc;
      pages.set(doc, { open, close });
      if (!isWhole) {
        sheet.disabled = false;
        panelRenderers.add(renderer);
        box = fitPanel(doc.defaultView!.frameElement!, panels[position]!);
        renderer.dispatchEvent(new Event('panel-change'));
      }
    }
    // A retained turn moves a whole page, which may yet turn out to have panels.
    // Split Wide Pages, bound first, has already decided for a wide one.
    const isUnread = isShown && reading.has(index) && !found.has(index);
    const image = doc.images[0];
    const isSplit = splitWidePages && image && image.naturalWidth > image.naturalHeight;
    if (!isSplit) renderer.beginPageTurn = box || isUnread ? undefined : beginPageTurn;
    renderer.previewPage = box || isUnread ? undefined : previewPage;

    // On a backward turn, Infinity means the last panel until we know the count.
    if (box || (isUnread && !isWhole)) localStorage.setItem(key, `${page}/${position}`);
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
    // Also for a page still being read.
    isWhole = true;
    if (!box) {
      if (reading.has(page) && !found.has(page)) localStorage.removeItem(key);
      return false;
    }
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
      if (inactive()) return;
      const from = renderer.primaryIndex;
      const pending = page === from && isWhole ? undefined : reading.get(from);
      if (pending && !found.has(from) && !stopped.signal.aborted) {
        let timer = 0;
        const wait = new Promise<void>((resolve) => {
          stopped.signal.onabort = () => resolve();
          timer = window.setTimeout(resolve, MAX_WAIT);
        });
        await Promise.race([pending, wait]);
        stopped.signal.onabort = null;
        clearTimeout(timer);
        if (inactive() || renderer.primaryIndex !== from) return;
        // The wait ended on a panel. It has yet to be read.
        if (box && found.get(page)![position + delta]) return;
      }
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
  const changed = new MutationObserver(() => {
    // A page turn sets the same zoom again.
    if (getZoom() !== zoom) close();
  });
  changed.observe(renderer, { attributeFilter: ['zoom', 'scale-factor'] });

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
    changed.disconnect();
    renderer.removeEventListener('load', onLoad);
    renderer.removeEventListener('relocate', onRelocate);
    disposed = true;
    stopped.abort();
    worker.terminate();
    showWholePage();
    status.remove();
    Object.assign(renderer, { next, prev, beginPageTurn, getPageTurnKey, previewPage, pinchZoom });
  };
};
