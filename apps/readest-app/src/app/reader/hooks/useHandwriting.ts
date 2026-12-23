import { useCallback, useEffect, useRef, useState } from 'react';

import { useBookDataStore, useBookConfig, useBookData } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookProgressValue } from '@/store/readerProgressStore';
import { useEnv } from '@/context/EnvContext';
import { saveSysSettings } from '@/helpers/settings';
import { HandwritingEditor } from '@/services/handwriting/editor';
import { HandwritingService, nextInkSession } from '@/services/handwriting/handwritingService';
import { inkSignature, loadInkEditor, withInkNotes } from '@/services/handwriting/persistence';
import { fixedPageKey, sectionPageKey } from '@/services/handwriting/pageKey';
import { createInkAnchoring } from '../utils/inkAnchoring';
import { originalPageRect, originalPageRects } from '../utils/pageMargins';
import { inkHostOf, toRect, type InkLayer, type PlacedStroke } from '../utils/inkSheets';
import { inkInBox, inkSelectionOf } from '../utils/inkSelection';
import { boundsOf } from '@/services/handwriting/anchor';
import type { PageRect } from '@/services/handwriting/coords';
import type { InkStroke, InkTool } from '@/services/handwriting/model';
import type { ReadSettings } from '@/types/settings';
import type { FoliateView } from '@/types/view';

const EMPTY_RECT: PageRect = { left: 0, top: 0, width: 0, height: 0 };
const SAVE_DELAY_MS = 1000;

/** The text an ink annotation marks, for its sidebar entry. */
const describeInk = (view: FoliateView, cfi: string): string => {
  try {
    const { index, anchor } = view.resolveCFI(cfi);
    const doc = view.renderer.getContents().find((c) => c.index === index)?.doc;
    if (!doc || !cfi.includes('!')) return '';
    return anchor(doc).toString().replace(/\s+/g, ' ').trim().slice(0, 200);
  } catch {
    return '';
  }
};

const sameRect = (a: PageRect, b: PageRect) =>
  a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

/** The frames of a fixed-layout page (two in a spread), as on screen now. */
const pageFrames = (view: FoliateView | null): Element[] =>
  (view?.renderer.getContents() ?? []).flatMap(({ doc }) => {
    const frame = doc?.defaultView?.frameElement;
    return frame ? [frame] : [];
  });

/**
 * Bounds of the fixed-layout page (or spread) on screen. Ink is normalized to
 * the page itself, so zoom, pan, rotation and window size never move it
 * relative to the page content.
 */
const measureFixedPage = (view: FoliateView | null): PageRect | null => {
  const rects = pageFrames(view)
    .map((frame) => originalPageRect(frame))
    .filter((r) => r.width && r.height);
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return { left, top, width: right - left, height: bottom - top };
};

export function useHandwriting(bookKey: string) {
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const { getView, getViewSettings } = useReaderStore();
  const { settings } = useSettingsStore();
  const { envConfig } = useEnv();
  const isFixedLayout = !!useBookData(bookKey)?.isFixedLayout;
  // Scrolled views show several pages at once; strokes are routed per page.
  const scrolled = !!getViewSettings(bookKey)?.scrolled;
  // Each tool keeps its own color and width; the dock shows the active one's.
  const readSettings = settings.globalReadSettings;
  const tool = readSettings.handwritingTool;
  const marker = tool === 'marker';
  const penColor = marker ? readSettings.handwritingMarkerColor : readSettings.handwritingColor;
  const penWidth = marker ? readSettings.handwritingMarkerWidth : readSettings.handwritingWidth;

  const editorRef = useRef<HandwritingEditor | null>(null);
  // The ink notes as this hook last wrote or read them.
  const inkSignatureRef = useRef('');
  const serviceRef = useRef<HandwritingService | null>(null);
  const [cellEl, setCellEl] = useState<HTMLDivElement | null>(null);
  const cellElRef = useRef(cellEl);
  cellElRef.current = cellEl;
  const [cellRect, setCellRect] = useState<PageRect>(EMPTY_RECT);
  const [pageRect, setPageRect] = useState<PageRect>(EMPTY_RECT);
  const [editorVersion, setEditorVersion] = useState(0);
  const [, forceRender] = useState(0);
  // Bumped when content moves without a page change (scroll, pinch preview).
  const [layoutTick, setLayoutTick] = useState(0);
  // In the reader store so the viewer can make room for the drawing bars.
  const enabled = useReaderStore((state) => !!state.viewStates[bookKey]?.drawingEnabled);
  const setDrawingEnabled = useReaderStore((state) => state.setDrawingEnabled);
  const setEnabled = useCallback(
    (on: boolean) => setDrawingEnabled(bookKey, on),
    [bookKey, setDrawingEnabled],
  );
  const [mode, setMode] = useState<'draw' | 'erase' | 'select'>('draw');
  const erasing = mode === 'erase';
  const selecting = mode === 'select';
  const setErasing = useCallback((on: boolean) => setMode(on ? 'erase' : 'draw'), []);
  const setSelecting = useCallback((on: boolean) => setMode(on ? 'select' : 'draw'), []);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const committedRef = useRef<InkLayer[]>([]);

  const loadEditor = useCallback(() => {
    const booknotes = getConfig(bookKey)?.booknotes;
    inkSignatureRef.current = inkSignature(booknotes);
    editorRef.current = loadInkEditor(booknotes ?? [], isFixedLayout);
  }, [bookKey, getConfig, isFixedLayout]);

  if (!editorRef.current) loadEditor();

  // Ink is re-anchored to the text whenever the layout may have moved it. A
  // page turn writes styles across the paginator many times, so with no ink in
  // the book and the pen off (nothing to place, no stroke to anchor) that work
  // and its re-renders are skipped.
  const needsAnchoring = enabled || editorRef.current!.pageKeys().length > 0;
  const activeView = needsAnchoring ? getView(bookKey) : null;
  // The section picks the ink to show. The page within it matters only while ink
  // is placed or drawn: with none and the pen off, a turn within a section
  // re-renders nothing here.
  const sectionIndex = useBookProgressValue(bookKey, (p) => p.section?.current);
  const location = useBookProgressValue(needsAnchoring ? bookKey : null, (p) => p.location);
  // Fixed layout pins ink to the page; reflowable ink is kept per section and
  // each stroke is bound to the text or element under it.
  const pageKey =
    sectionIndex === undefined
      ? ''
      : isFixedLayout
        ? fixedPageKey(sectionIndex)
        : sectionPageKey(sectionIndex);

  const visible = !!pageKey;
  const editable = visible;
  useEffect(() => {
    if (!editable) setEnabled(false);
  }, [editable]);

  // Each visit to drawing mode is one drawing session: one ink annotation.
  useEffect(() => {
    if (enabled) serviceRef.current?.setSession(nextInkSession());
  }, [enabled]);

  /** Finish the drawing as one annotation and keep drawing; true when it had ink. */
  const saveDrawing = useCallback(() => serviceRef.current?.endSession() ?? false, []);

  /** Re-read the ink from the booknotes after they changed elsewhere. */
  const reload = useCallback(() => {
    loadEditor();
    serviceRef.current?.setEditor(editorRef.current!);
    setEditorVersion((n) => n + 1);
  }, [loadEditor]);

  // An ink annotation deleted from the sidebar, or ink pulled by sync,
  // changes the notes without this hook; pick it up.
  const booknotes = useBookConfig(bookKey)?.booknotes;
  useEffect(() => {
    if (inkSignature(booknotes) !== inkSignatureRef.current) reload();
  }, [booknotes, reload]);

  // Write to the store on every committed edit, and to disk shortly after, so
  // ink survives the app being killed before the next page turn.
  useEffect(() => {
    const editor = editorRef.current!;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const save = () => {
      timer = null;
      const config = getConfig(bookKey);
      if (config) void saveConfig(envConfig, bookKey, config, useSettingsStore.getState().settings);
    };
    const unsubscribe = editor.subscribe(() => {
      const config = getConfig(bookKey);
      const view = getView(bookKey);
      if (!config || !view) return;
      const booknotes = withInkNotes(config.booknotes ?? [], editor, {
        cfiOf: (index) => view.getCFI(index),
        describe: (cfi) => describeInk(view, cfi),
      });
      inkSignatureRef.current = inkSignature(booknotes);
      setConfig(bookKey, { booknotes });
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, SAVE_DELAY_MS);
    });
    return () => {
      unsubscribe();
      if (timer) {
        clearTimeout(timer);
        save();
      }
    };
  }, [editorVersion, bookKey, envConfig, getConfig, getView, setConfig, saveConfig]);

  // The rects last measured. An unchanged rect sets no state: right after a
  // render React can't drop an equal update unseen, and each took a commit.
  const rectsRef = useRef({ cell: EMPTY_RECT, page: EMPTY_RECT });
  const measure = useCallback(() => {
    if (!cellEl) return;
    const cell = toRect(cellEl.getBoundingClientRect());
    // A scrolled view shows many pages: input spans the whole view and each
    // stroke is routed to the page it is drawn over.
    const page = (isFixedLayout && !scrolled && measureFixedPage(getView(bookKey))) || cell;
    const rects = rectsRef.current;
    if (!sameRect(rects.cell, cell)) setCellRect((rects.cell = cell));
    if (!sameRect(rects.page, page)) setPageRect((rects.page = page));
  }, [cellEl, isFixedLayout, getView, bookKey, scrolled, sectionIndex]);

  // Re-measure on layout changes: window/cell resize, a page turn, scrolling,
  // fixed-layout frames resizing (zoom), and the live transform a pinch
  // applies before the zoom commits, so ink tracks the page frame by frame.
  useEffect(() => {
    if (!cellEl || !needsAnchoring) return;
    let frameRequest = 0;
    const update = () => {
      if (frameRequest) return;
      frameRequest = requestAnimationFrame(() => {
        frameRequest = 0;
        measure();
        setLayoutTick((n) => n + 1);
      });
    };
    measure();
    update();
    const ro = new ResizeObserver(update);
    ro.observe(cellEl);
    const view = activeView;
    const renderer = view?.renderer;
    for (const frame of isFixedLayout ? pageFrames(view) : []) ro.observe(frame);
    renderer?.addEventListener('scroll', update);
    const mo = new MutationObserver(update);
    // A push page turn slides the whole view in and writes its resting
    // transform there when it lands; a page measured mid-slide is off screen.
    if (view) mo.observe(view, { attributes: true, attributeFilter: ['style'] });
    if (renderer?.shadowRoot) {
      mo.observe(renderer.shadowRoot, {
        attributes: true,
        attributeFilter: ['style'],
        subtree: true,
      });
    }
    return () => {
      cancelAnimationFrame(frameRequest);
      ro.disconnect();
      mo.disconnect();
      renderer?.removeEventListener('scroll', update);
    };
  }, [cellEl, measure, isFixedLayout, activeView, location, sectionIndex, needsAnchoring]);

  /**
   * Every loaded page or section shows its ink, placed from its own frame or
   * text, with the element it is painted in so the two move as one.
   */
  const placedRef = useRef(new Map<Element, { key: unknown[]; strokes: PlacedStroke[] }>());
  const committedLayers = (): InkLayer[] => {
    const view = getView(bookKey);
    const editor = editorRef.current;
    if (!view || !editor || !cellRect.width) return [];
    if (isFixedLayout && !scrolled) {
      // A spread keeps its ink under one key, across both of its pages.
      const strokes = editor.strokes(pageKey);
      const rect = strokes.length ? measureFixedPage(view) : null;
      if (!rect) return [];
      return [{ strokes: [...strokes], rect, hosts: pageFrames(view).flatMap(inkHostOf) }];
    }
    const contents = view.renderer.getContents();
    const frames = new Set<Element>();
    const layers = contents.flatMap(({ doc, index }, i): InkLayer[] => {
      const frame = doc?.defaultView?.frameElement;
      if (index === undefined || !frame) return [];
      const strokes = editor.strokes(isFixedLayout ? fixedPageKey(index) : sectionPageKey(index));
      if (!strokes.length) return [];
      frames.add(frame);
      const hosts = inkHostOf(frame);
      if (isFixedLayout) {
        // A wide page split in two has the ink of each half on that half: placed
        // from the other one's, it would be a page's width away.
        const frameRect = frame.getBoundingClientRect();
        const middle = frameRect.left + frameRect.width / 2;
        const rects = originalPageRects(frame, frameRect).map(toRect);
        const placeOf = ({ points }: InkStroke) => {
          const { left, width } = boundsOf(points);
          const isOff = (r: PageRect) => Math.abs(r.left + (left + width / 2) * r.width - middle);
          return rects.reduce((r, other) => (isOff(other) < isOff(r) ? other : r));
        };
        return rects.map((rect) => ({
          strokes: strokes.filter((stroke) => placeOf(stroke) === rect),
          rect,
          hosts,
        }));
      }
      // A huge section is rendered as chunks, each a document of its own with
      // the text of a part of it: its ink lands in the one holding its text.
      // Ink with no text goes in the one being read, listed first.
      const first = contents.findIndex((c) => c.index === index) === i;
      const placed = placeIn(view, index, doc, frame, strokes, first);
      return [{ strokes: placed, rect: cellRect, hosts }];
    });
    for (const frame of placedRef.current.keys()) {
      if (!frames.has(frame)) placedRef.current.delete(frame);
    }
    return layers;
  };

  /**
   * A section's ink where its text is now. Resolving every stroke takes a
   * while, and a render for the stroke being drawn moves none of them: the
   * placement is kept until the ink or the layout changes.
   */
  const placeIn = (
    view: FoliateView,
    index: number,
    doc: Document,
    frame: Element,
    strokes: readonly InkStroke[],
    unanchored: boolean,
  ): PlacedStroke[] => {
    const { left, top, width, height } = frame.getBoundingClientRect();
    const key = [strokes, cellRect, location, layoutTick, scrolled, left, top, width, height];
    const kept = placedRef.current.get(frame);
    if (kept?.key.every((value, i) => value === key[i])) return kept.strokes;
    const anchoring = createInkAnchoring(view, index, cellRect, doc);
    if (!anchoring) return [];
    // Ink with no text to pin it to stays where it was drawn on the page; a
    // scrolled view has no such place.
    const fallback = unanchored && !scrolled;
    const placed = strokes.flatMap((stroke) => {
      const at = stroke.anchor ? anchoring.place(stroke) : fallback ? [stroke.points] : null;
      const screen = at && anchoring.screenOf(stroke);
      return (at ?? []).map((points) => ({ ...stroke, points, ...(screen && { screen }) }));
    });
    placedRef.current.set(frame, { key, strokes: placed });
    return placed;
  };

  useEffect(() => {
    if (!serviceRef.current) {
      serviceRef.current = new HandwritingService(editorRef.current!, pageKey, pageRect, {
        tool,
        color: penColor,
        widthFraction: penWidth,
      });
      serviceRef.current.onNeedsRender(() => forceRender((n) => n + 1));
      serviceRef.current.setObstructions(() =>
        [...(cellElRef.current?.parentElement?.querySelectorAll('[data-ink-exclude]') ?? [])].map(
          (el) => toRect(el.getBoundingClientRect()),
        ),
      );
    } else {
      serviceRef.current.setPage(pageKey);
      serviceRef.current.updateRect(pageRect);
    }
    // Pen options are applied by their own effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageKey, pageRect]);

  // Re-resolve text anchors whenever the layout may have moved them: a page
  // turn, a relayout (font, margins, spacing) or a resize.
  useEffect(() => {
    if (isFixedLayout || sectionIndex === undefined || !needsAnchoring) return;
    const view = getView(bookKey);
    serviceRef.current?.setAnchoring(
      view && pageRect.width ? createInkAnchoring(view, sectionIndex, pageRect) : null,
    );
  }, [
    isFixedLayout,
    sectionIndex,
    location,
    pageRect,
    layoutTick,
    needsAnchoring,
    getView,
    bookKey,
  ]);

  // Pen choice is a device-wide setting, so a change here retargets the live
  // session without disturbing the ink already committed.
  useEffect(() => {
    serviceRef.current?.setOptions({ tool, color: penColor, widthFraction: penWidth });
  }, [tool, penColor, penWidth]);

  const attach = useCallback(async (el: HTMLElement | null) => {
    if (!el || !serviceRef.current) return;
    await serviceRef.current.attach(el);
  }, []);

  /** Whether a window point (CSS px) lands on ink shown on this page. */
  const hitTest = useCallback(
    (x: number, y: number) => serviceRef.current?.hitTest(x, y) ?? false,
    [],
  );

  /** Turn the page (or scroll a screen) from drawing mode, by its on-screen side. */
  const turnPage = useCallback(
    (side: 'left' | 'right') => {
      const view = getView(bookKey);
      if (scrolled) void (side === 'left' ? view?.prev() : view?.next());
      else if (side === 'left') view?.goLeft();
      else view?.goRight();
    },
    [getView, bookKey, scrolled],
  );

  useEffect(() => {
    serviceRef.current?.onGesture((gesture) => {
      if (gesture.action !== 'swipe') return;
      const { dx, dy } = gesture;
      const view = getView(bookKey);
      if (scrolled && view?.renderer.scrollProp !== 'scrollLeft') {
        if (Math.abs(dy) > Math.abs(dx)) void (dy > 0 ? view?.prev() : view?.next());
      } else if (Math.abs(dx) > Math.abs(dy)) {
        if (dx > 0) view?.goLeft();
        else view?.goRight();
      }
    });
  }, [scrolled, getView, bookKey]);

  // Scrolled views show several sections or pages at once: send each stroke
  // to the one it is drawn over, pinned to that section's text or page.
  useEffect(() => {
    const service = serviceRef.current;
    if (!service) return;
    if (!scrolled) {
      service.setRouter(null);
      return;
    }
    service.setRouter((points) => {
      const view = getView(bookKey);
      if (!view || !points.length || !cellRect.width) return null;
      const box = boundsOf(points);
      const [cx, cy] = [box.left + box.width / 2, box.top + box.height / 2];
      let best: { index: number; rect: PageRect } | null = null;
      let bestDistance = Infinity;
      for (const { doc, index } of view.renderer.getContents()) {
        const frame = doc?.defaultView?.frameElement;
        if (!frame || index === undefined) continue;
        const rect = frame.getBoundingClientRect();
        const dx = Math.max(rect.left - cx, 0, cx - (rect.left + rect.width));
        const dy = Math.max(rect.top - cy, 0, cy - (rect.top + rect.height));
        const distance = Math.hypot(dx, dy);
        if (distance < bestDistance) {
          bestDistance = distance;
          // Route by the visible frame, then save in the original page.
          best = { index, rect: isFixedLayout ? originalPageRect(frame, rect, cy) : rect };
        }
      }
      if (!best) return null;
      return isFixedLayout
        ? { page: fixedPageKey(best.index), rect: best.rect, anchoring: null }
        : {
            page: sectionPageKey(best.index),
            rect: cellRect,
            anchoring: createInkAnchoring(view, best.index, cellRect),
          };
    });
  }, [scrolled, isFixedLayout, cellRect, getView, bookKey]);

  const detach = useCallback(async () => {
    await serviceRef.current?.detach();
  }, []);

  useEffect(() => {
    serviceRef.current?.setEraseMode(erasing);
    serviceRef.current?.setSelectMode(selecting);
    serviceRef.current?.onSelect((box) => setSelectedIds(inkInBox(committedRef.current, box)));
    setSelectedIds([]);
  }, [erasing, selecting]);

  const refreshObstructions = useCallback(() => serviceRef.current?.refreshObstructions(), []);

  /** Persist the tool choice globally, matching how highlight colors persist. */
  const saveReadSettings = useCallback(
    (changes: Partial<ReadSettings>) =>
      saveSysSettings(envConfig, 'globalReadSettings', {
        ...settings.globalReadSettings,
        ...changes,
      }),
    [envConfig, settings.globalReadSettings],
  );

  const selectPenColor = useCallback(
    (color: string) =>
      saveReadSettings(marker ? { handwritingMarkerColor: color } : { handwritingColor: color }),
    [marker, saveReadSettings],
  );

  const selectPenWidth = useCallback(
    (width: number) =>
      saveReadSettings(marker ? { handwritingMarkerWidth: width } : { handwritingWidth: width }),
    [marker, saveReadSettings],
  );

  const selectTool = useCallback(
    (next: InkTool) => {
      setErasing(false);
      saveReadSettings({ handwritingTool: next });
    },
    [saveReadSettings, setErasing],
  );

  const committed = committedLayers();
  committedRef.current = committed;
  const layers: InkLayer[] = [
    ...committed,
    { strokes: serviceRef.current?.liveStrokes() ?? [], rect: pageRect },
  ];
  // Where the layer that moves with the pages is, measured with the ink so the
  // two agree on where the pages are.
  const outerLayer = committed.length ? getView(bookKey)?.renderer.outerLayer : undefined;
  const outer = outerLayer
    ? { element: outerLayer, rect: toRect(outerLayer.getBoundingClientRect()) }
    : null;

  const selection = inkSelectionOf(committed, selectedIds, cellRect);

  return {
    layers,
    outer,
    cellRect,
    pageRect,
    containerRef: setCellEl,
    attach,
    detach,
    refreshObstructions,
    hitTest,
    turnPage,
    visible,
    editable,
    enabled,
    setEnabled,
    reload,
    erasing,
    setErasing,
    selecting,
    setSelecting,
    selectBox: serviceRef.current?.selectBox() ?? null,
    selection,
    recolorSelected: (color: string) => serviceRef.current?.recolor(selection?.ids ?? [], color),
    deleteSelected: () => {
      serviceRef.current?.remove(selection?.ids ?? []);
      setSelectedIds([]);
    },
    penColor,
    penWidth,
    selectPenColor,
    selectPenWidth,
    tool,
    selectTool,
    saveDrawing,
    undo: () => serviceRef.current?.undo(),
    redo: () => serviceRef.current?.redo(),
  };
}
