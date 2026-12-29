import type { TranslationFunc } from '@/hooks/useTranslation';
import type { FoliateView } from '@/types/view';
import { type Crop, originalPageRect } from './pageMargins';
import { hasReaderOverlay } from './readerOverlay';

export type Panel = Crop & { outline?: [number, number][] };

const taps = new WeakMap<Document, (event: MouseEvent, overview: boolean) => boolean>();

export function panelTap(event: MouseEvent, overview: boolean) {
  const doc = (event.target as Node | null)?.ownerDocument;
  return doc && taps.get(doc)?.(event, overview);
}

// Only the small analysis raster crosses the worker boundary. The displayed
// image remains the original, including when the reader goes back a panel.
function sample(image: HTMLImageElement, limit: number) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, limit / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  return pixels;
}

export function bindComicPanels(
  view: FoliateView,
  hash: string,
  _: TranslationFunc,
  splitWidePages = false,
  canEscape = () => true,
) {
  const { renderer } = view;
  const { next, prev, beginPageTurn, getPageTurnKey, previewPage } = renderer;
  const key = 'comic-panel:' + hash;
  const status = document.createElement('div');
  status.className = 'sr-only';
  status.setAttribute('role', 'status');
  view.parentElement?.append(status);
  let worker: Worker | undefined;
  let reading: Promise<boolean> | undefined;
  let settle: ((ready: boolean) => void) | undefined;
  let deadline = 0;
  let doc: Document | undefined;
  let frame: HTMLElement | undefined;
  let page = -1;
  let position = -1;
  let panels: Panel[] = [];
  let pending = 0;
  // Cache only the last few sets of coordinates. Foliate can discard the page itself.
  const cache = new Map<number, Panel[]>();

  function reset() {
    if (!frame) return;
    frame.style.removeProperty('scale');
    frame.style.removeProperty('translate');
    frame.style.removeProperty('clip-path');
    frame = undefined;
  }

  function fitPanel() {
    reset();
    const panel = panels[position];
    const element = doc?.defaultView?.frameElement;
    const box = element?.parentElement;
    if (!panel || !element || !box) return;
    const image = originalPageRect(element);
    const bounds = box.getBoundingClientRect();
    const area = renderer.getBoundingClientRect();
    if (!image.width || !image.height || !area.width || !area.height) return;
    const width = panel.width * image.width,
      height = panel.height * image.height;
    const left = image.left + panel.left * image.width - bounds.left;
    const top = image.top + panel.top * image.height - bounds.top;
    const scale = Math.min(area.width / width, area.height / height);
    const x =
      area.left -
      bounds.left +
      (area.width - bounds.width) / 2 +
      scale * ((bounds.width - width) / 2 - left);
    const y =
      area.top -
      bounds.top +
      (area.height - bounds.height) / 2 +
      scale * ((bounds.height - height) / 2 - top);
    box.style.clipPath = panel.outline
      ? `polygon(${panel.outline.map(([x, y]) => `${left + x * width}px ${top + y * height}px`).join(',')})`
      : `inset(${top}px ${bounds.width - left - width}px ${bounds.height - top - height}px ${left}px)`;
    box.style.scale = String(scale);
    box.style.translate = `${x}px ${y}px`;
    frame = box;
    renderer.beginPageTurn = undefined;
    renderer.previewPage = undefined;
  }

  function show(index: number) {
    position = index;
    fitPanel();
    if (frame) {
      localStorage.setItem(key, page + '/' + position);
      status.textContent = [
        view.lastLocation?.tocItem?.label,
        _('Page {{number}}', { number: page + 1 }),
        _('Panel {{n}} of {{count}}', { n: position + 1, count: panels.length }),
      ]
        .filter(Boolean)
        .join(', ');
    } else {
      renderer.beginPageTurn = beginPageTurn;
      renderer.previewPage = previewPage;
      localStorage.removeItem(key);
      status.textContent = _('Page {{number}}', { number: page + 1 });
    }
  }

  function tap(event: MouseEvent, overview: boolean) {
    if (overview) {
      if (!frame) return false;
      show(-1);
      return true;
    }
    const image = doc?.images[0];
    if (frame || event.target !== image || !image) return false;
    const rect = image.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width,
      y = (event.clientY - rect.top) / rect.height;
    const index = panels.findIndex((b) => {
      const u = (x - b.left) / b.width,
        v = (y - b.top) / b.height;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) return false;
      // Hit test the same convex boundary used to clip the panel.
      return (
        !b.outline ||
        b.outline.every(([x1, y1], i, points) => {
          const [x2, y2] = points[(i + 1) % points.length]!;
          return (x2 - x1) * (v - y1) <= (y2 - y1) * (u - x1);
        })
      );
    });
    if (index < 0) return false;
    show(index);
    return true;
  }

  function onEscape(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !frame || e.defaultPrevented || !canEscape() || hasReaderOverlay())
      return;
    if (
      e.currentTarget === view.ownerDocument &&
      e.target !== view.ownerDocument &&
      e.target !== view.ownerDocument.body &&
      !view.contains(e.target as Node)
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    show(-1);
  }

  function finish(ready: boolean) {
    clearTimeout(deadline);
    settle?.(ready);
    reading = undefined;
    settle = undefined;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
    }
  }

  function discard() {
    worker?.terminate();
    worker = undefined;
  }

  function leave() {
    if (reading) discard();
    if (doc) {
      taps.delete(doc);
      doc.removeEventListener('keydown', onEscape, true);
      view.ownerDocument.removeEventListener('keydown', onEscape, true);
    }
    if (frame || reading) {
      // Split Wide Pages takes ownership during its own relocate listener.
      if (!splitWidePages || renderer.primaryIndex === page) renderer.beginPageTurn = beginPageTurn;
      renderer.previewPage = previewPage;
    }
    finish(false);
    reset();
    doc = undefined;
    panels = [];
    position = -1;
    status.textContent = '';
  }

  function layout(back = false) {
    const index = renderer.primaryIndex;
    if (index < 0 || getPageTurnKey?.call(renderer) === 'end') {
      leave();
      return;
    }
    // Rotation and the end screen can hide a page without changing its index.
    const resume = page < 0 || page === index;
    const contents = renderer
      .getContents()
      .filter((c) => c.doc?.defaultView?.frameElement?.clientWidth);
    const current = contents.find((c) => c.index === index)?.doc;
    const image = current?.images[0];
    if (!current || !image?.naturalWidth) {
      leave();
      return;
    }
    if (current === doc && !renderer.scrolled && contents.length === 1) {
      fitPanel();
      return;
    }
    leave();
    page = index;
    if (renderer.scrolled || contents.length !== 1 || image.naturalWidth >= image.naturalHeight)
      return;
    doc = current;
    const install = (boxes: Panel[]) => {
      if (!cache.has(index) && cache.size >= 16) cache.delete(cache.keys().next().value!);
      cache.set(index, boxes);
      if (!boxes.length) {
        renderer.beginPageTurn = beginPageTurn;
        renderer.previewPage = previewPage;
        return;
      }
      panels = boxes;
      taps.set(current, tap);
      current.addEventListener('keydown', onEscape, true);
      view.ownerDocument.addEventListener('keydown', onEscape, true);
      const [savedPage, savedIndex] = localStorage.getItem(key)?.split('/').map(Number) ?? [];
      const saved =
        savedPage === page && savedIndex !== undefined && panels[savedIndex] ? savedIndex : 0;
      show(back ? panels.length - 1 : resume ? saved : 0);
    };
    const cached = cache.get(index);
    if (cached) {
      install(cached);
      return;
    }
    const rtl = view.book.dir === 'rtl';
    // A retained turn would advance the entire page before the worker answers.
    renderer.beginPageTurn = undefined;
    renderer.previewPage = undefined;
    reading = new Promise((resolve) => {
      settle = resolve;
    });
    let retried = false;
    let first: Panel[] | undefined;
    const initialSize = Math.min(768, Math.floor((image.naturalHeight * 6) / 7));
    function fail() {
      discard();
      if (doc !== current || renderer.primaryIndex !== index) return leave();
      if (!retried) {
        retried = true;
        analyze(first ? 896 : initialSize);
        return;
      }
      renderer.beginPageTurn = beginPageTurn;
      renderer.previewPage = previewPage;
      finish(true);
    }
    deadline = window.setTimeout(() => {
      retried = true;
      fail();
    }, 1200);
    function analyze(limit: number) {
      try {
        worker ??= new Worker(new URL('../../../workers/comic-panels.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = receive;
        const onError = (event: Event) => {
          if (worker === event.target) fail();
        };
        worker.onerror = onError;
        worker.onmessageerror = onError;
        const pixels = sample(image!, limit);
        worker.postMessage({ image: pixels, rtl }, [pixels.data.buffer]);
      } catch {
        fail();
      }
    }
    function receive({ data, target: eventSource }: MessageEvent<Panel[]>) {
      if (
        !worker ||
        worker !== eventSource ||
        doc !== current ||
        renderer.primaryIndex !== index ||
        renderer.scrolled ||
        getPageTurnKey?.call(renderer) === 'end'
      )
        return;
      if (data.length && !first) {
        first = data;
        analyze(896);
        return;
      }
      finish(true);
      // Borderless art, lettering across gutters and image noise can give
      // different frames at nearby resolutions. Keep these pages whole.
      if (
        !first ||
        first.length !== data.length ||
        !first.every((p, i) => {
          const q = data[i]!;
          return (
            Math.abs(p.left - q.left) < 0.02 &&
            Math.abs(p.top - q.top) < 0.02 &&
            Math.abs(p.width - q.width) < 0.02 &&
            Math.abs(p.height - q.height) < 0.02
          );
        })
      )
        return install([]);
      install(data);
    }
    analyze(initialSize);
  }

  const relocate = (e: Event) => {
    const back = (e as CustomEvent).detail.reason === 'page' && renderer.primaryIndex < page;
    layout(back);
  };
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => layout());
  });
  resize.observe(renderer);
  renderer.addEventListener('relocate', relocate);
  // Each turn must see the page and detection started by the preceding turn.
  let turns = Promise.resolve();
  let disposed = false;
  function turn(delta: number, args: Parameters<typeof next>) {
    const result = turns.then(async () => {
      if (disposed || (reading && !(await reading))) return;
      if (frame && renderer.primaryIndex === page && panels[position + delta]) {
        show(position + delta);
      } else await (delta > 0 ? next : prev).apply(renderer, args);
    });
    turns = result.catch(() => {});
    return result;
  }
  renderer.next = (...args) => turn(1, args);
  renderer.prev = (...args) => turn(-1, args);
  renderer.getPageTurnKey = (delta = 0) => {
    if (frame && renderer.primaryIndex === page && panels[position + delta])
      return getPageTurnKey?.call(renderer) + '/' + (position + delta);
    return getPageTurnKey?.call(renderer, delta) ?? null;
  };
  return () => {
    disposed = true;
    cancelAnimationFrame(pending);
    resize.disconnect();
    renderer.removeEventListener('relocate', relocate);
    leave();
    discard();
    status.remove();
    renderer.next = next;
    renderer.prev = prev;
    renderer.getPageTurnKey = getPageTurnKey;
  };
}
