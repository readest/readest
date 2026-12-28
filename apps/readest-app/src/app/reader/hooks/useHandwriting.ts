import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useBookDataStore, useBookConfig, useBookData } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookProgressValue } from '@/store/readerProgressStore';
import { useEnv } from '@/context/EnvContext';
import { saveSysSettings } from '@/helpers/settings';
import { HandwritingEditor } from '@/services/handwriting/editor';
import { HandwritingService, type InkTarget } from '@/services/handwriting/handwritingService';
import { joinInk } from '@/services/handwriting/inkFile';
import { loadInkEditor, sameInkNotes, withInkNotes } from '@/services/handwriting/persistence';
import { fixedPageKey, pageDrawingId, sectionPageKey } from '@/services/handwriting/pageKey';
import { boxAround, splitSpreadInk, type ShownPage } from '@/services/handwriting/spreadInk';
import { boundsOf, isNoteShape } from '@/services/handwriting/anchor';
import type { PageRect } from '@/services/handwriting/coords';
import type { InkPoint, InkStroke, InkTool } from '@/services/handwriting/model';
import type { BookNote } from '@/types/book';
import type { DrawingToolsPlaces, ReadSettings } from '@/types/settings';
import type { FoliateView } from '@/types/view';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import { isCJKLang } from '@/utils/lang';
import { isCJKEnv } from '@/utils/misc';
import { createInkAnchoring, expandToWords } from '../utils/inkAnchoring';
import { viewPagination } from './usePagination';
import { InkNotes, foldMark, roomOf, type MarginNote, type PlacedNote } from '../utils/inkNotes';
import { originalPageRect, originalPageRects } from '../utils/pageMargins';
import { inkHostOf, toRect, type InkLayer, type PlacedStroke } from '../utils/inkSheets';
import { inkInBox, inkOnPath, inkSelectionOf, isTap } from '../utils/inkSelection';

const EMPTY_RECT: PageRect = { left: 0, top: 0, width: 0, height: 0 };
const SAVE_DELAY_MS = 1000;
/** The narrowest (CSS px) a margin note can be set to. */
const MIN_NOTE_WIDTH = 80;

const hasId = (id: string) => (stroke: InkStroke) => stroke.id === id;

/** The text an ink annotation marks, for its sidebar entry. */
const describeInk = (view: FoliateView, cfi: string): string => {
  try {
    const { index, anchor } = view.resolveCFI(cfi);
    const doc = view.renderer.getContents().find((c) => c.index === index)?.doc;
    if (!doc || !cfi.includes('!')) return '';
    const range = anchor(doc).cloneRange();
    // An arrow, tick or letter is bound to one character of what it is on.
    expandToWords(range);
    return range.toString().replace(/\s+/g, ' ').trim().slice(0, 200);
  } catch {
    return '';
  }
};

const sameRect = (a: PageRect, b: PageRect) =>
  a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

/** The sections on screen and near it, each in its frame; a fixed-layout page is one. */
const framesOf = (view: FoliateView | null) =>
  (view?.renderer.getContents() ?? []).flatMap(({ doc, index }) => {
    const frame = doc?.defaultView?.frameElement;
    return frame && index !== undefined ? [{ doc, index, frame }] : [];
  });

/**
 * The fixed-layout pages on screen, two in a spread. Ink is normalized to the
 * page itself, so zoom, pan, rotation and window size never move it relative
 * to the page content.
 */
const shownPages = (view: FoliateView | null): ShownPage[] =>
  framesOf(view)
    .map(({ index, frame }) => ({ index, rect: toRect(originalPageRect(frame)) }))
    .filter(({ rect }) => rect.width && rect.height);

/** Whether handwriting beside a section is wrapped by words; other scripts shrink. */
const wrapsByWords = ({ documentElement: { lang, dir } }: Document) =>
  dir !== 'rtl' && !isCJKLang(lang) && !isCJKEnv();

/** A section's ink where it is now, kept until the ink or the layout changes. */
interface PlacedSection {
  key: unknown[];
  strokes: PlacedStroke[];
  margin: InkNotes;
  notes: PlacedNote[];
}

export function useHandwriting(bookKey: string) {
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const { getView, getViewSettings } = useReaderStore();
  const { settings } = useSettingsStore();
  const { envConfig } = useEnv();
  const bookData = useBookData(bookKey);
  const isFixedLayout = !!bookData?.isFixedLayout;
  const bookDoc = bookData?.bookDoc ?? undefined;
  // Scrolled views show several pages at once; strokes are routed per page.
  const scrolled = !!getViewSettings(bookKey)?.scrolled;
  // Each tool keeps its own color and width; the dock shows the active one's.
  const readSettings = settings.globalReadSettings;
  const tool = readSettings.handwritingTool;
  const marker = tool === 'marker';
  const penColor = marker ? readSettings.handwritingMarkerColor : readSettings.handwritingColor;
  const penWidth = marker ? readSettings.handwritingMarkerWidth : readSettings.handwritingWidth;

  const editorRef = useRef<HandwritingEditor | null>(null);
  // The booknotes as this hook last wrote or read them.
  const booknotesRef = useRef<BookNote[] | undefined>(undefined);
  // The sections it filed their ink under: a feed gets more while it is open.
  const sectionsRef = useRef(bookDoc?.sections);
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
  // The folded margin note that is open, and the width one is being dragged to.
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const [draftWrap, setDraftWrap] = useState<{ id: string; width: number } | null>(null);
  const committedRef = useRef<InkLayer[]>([]);

  const loadEditor = useCallback(() => {
    const booknotes = getConfig(bookKey)?.booknotes;
    booknotesRef.current = booknotes;
    sectionsRef.current = bookDoc?.sections;
    editorRef.current = loadInkEditor(booknotes ?? [], isFixedLayout, bookDoc);
  }, [bookKey, getConfig, isFixedLayout, bookDoc]);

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

  /** Re-read the ink from the booknotes after they changed elsewhere. */
  const reload = useCallback(() => {
    loadEditor();
    serviceRef.current?.setEditor(editorRef.current!);
    setEditorVersion((n) => n + 1);
  }, [loadEditor]);

  // An ink annotation deleted from the sidebar, or ink pulled by sync,
  // changes the notes without this hook; pick it up.
  const booknotes = useBookConfig(bookKey)?.booknotes;
  const sections = bookDoc?.sections;
  useEffect(() => {
    const filed = sectionsRef.current ?? [];
    sectionsRef.current = sections;
    // New articles at the end leave the ink where it is, unless some waited for
    // one of them. Reading it again drops the undo history and a stroke underway.
    const waiting = editorRef.current!.pageKeys();
    const isMoved =
      sections !== filed &&
      (filed.some(({ id }, i) => id !== sections?.[i]?.id) ||
        !!sections
          ?.slice(filed.length)
          .some(({ id }) => waiting.includes(sectionPageKey(Number(id)))));
    if (isMoved || !sameInkNotes(booknotes, booknotesRef.current)) reload();
  }, [booknotes, sections, reload]);

  // Write to the store on every committed edit, and to disk shortly after, so
  // ink survives the app being killed before the next page turn.
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveNow = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    const config = getConfig(bookKey);
    if (config) void saveConfig(envConfig, bookKey, config, useSettingsStore.getState().settings);
  }, [bookKey, envConfig, getConfig, saveConfig]);
  // `known`: the notes the editor has, when they aren't all of these.
  const write = useCallback(
    (booknotes: BookNote[], known: BookNote[] | undefined = booknotes) => {
      booknotesRef.current = known;
      setConfig(bookKey, { booknotes });
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(saveNow, SAVE_DELAY_MS);
    },
    [bookKey, setConfig, saveNow],
  );
  useEffect(
    () => () => {
      if (saveTimerRef.current) saveNow();
    },
    [saveNow],
  );
  useEffect(() => {
    const editor = editorRef.current!;
    return editor.subscribe(() => {
      const config = getConfig(bookKey);
      const view = getView(bookKey);
      if (!config || !view) return;
      const pages = isFixedLayout ? shownPages(view) : [];
      const edited = editor.takeEdited();
      const { booknotes = [] } = config;
      const known = booknotesRef.current ?? [];
      // Ink from sync that this editor hasn't taken up yet isn't ink it erased:
      // what was drawn goes with the notes it knows, and merges into the rest.
      const isStale = !sameInkNotes(booknotes, known);
      const written = withInkNotes(isStale ? known : booknotes, editor, edited, {
        cfiOf: (index) => view.getCFI(index),
        describe: (cfi) => describeInk(view, cfi),
        ratioOf: (index) => {
          const rect = pages.find((page) => page.index === index)?.rect;
          return rect && Math.round((rect.height / rect.width) * 1e4) / 1e4;
        },
      });
      if (!isStale) return write(written);
      const drawn = written.filter(({ id }) => edited.has(id));
      // Still not what the editor has, so the next render reloads it.
      write(joinInk({ booknotes }, drawn).booknotes, written);
    });
  }, [editorVersion, bookKey, getConfig, getView, isFixedLayout, write]);

  // The rects last measured. An unchanged rect sets no state: right after a
  // render React can't drop an equal update unseen, and each took a commit.
  const rectsRef = useRef({ cell: EMPTY_RECT, page: EMPTY_RECT });
  const measure = useCallback(() => {
    if (!cellEl) return;
    const cell = toRect(cellEl.getBoundingClientRect());
    // A scrolled view shows many pages: input spans the whole view and each
    // stroke is routed to the page it is drawn over.
    const pages = isFixedLayout && !scrolled ? shownPages(getView(bookKey)) : [];
    const page = pages.length ? boxAround(pages.map(({ rect }) => rect)) : cell;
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
    for (const { frame } of isFixedLayout ? framesOf(view) : []) ro.observe(frame);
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

  // Ink drawn over two pages at once used to be kept as if they were one: the
  // first time both are on screen, each stroke goes to the page it is over.
  useEffect(() => {
    if (!isFixedLayout || scrolled || sectionIndex === undefined || !needsAnchoring) return;
    const view = getView(bookKey);
    const booknotes = getConfig(bookKey)?.booknotes;
    const pages = shownPages(view);
    if (!view || !booknotes || pages.length < 2) return;
    if (!pages.some(({ index }) => index === sectionIndex)) return;
    const converted = splitSpreadInk(booknotes, sectionIndex, pages, (i) => view.getCFI(i));
    if (converted === booknotes) return;
    write(converted);
    reload();
  }, [
    isFixedLayout,
    scrolled,
    sectionIndex,
    needsAnchoring,
    pageRect,
    booknotes,
    getView,
    getConfig,
    bookKey,
    write,
    reload,
  ]);

  // How wide the reader set each margin note.
  const wraps = useMemo(
    () =>
      new Map(
        booknotes?.flatMap(({ id, inkMeta }) => (inkMeta?.wrap ? [[id, inkMeta.wrap.width]] : [])),
      ),
    [booknotes],
  );
  const wrapOf = (id: string) => (draftWrap?.id === id ? draftWrap.width : wraps.get(id));

  /**
   * Every loaded page or section shows its ink, placed from its own frame or
   * text, with the element it is painted in so the two move as one.
   */
  const placedRef = useRef(new Map<Element, PlacedSection>());
  const placedNotes = useCallback(
    () => [...placedRef.current.values()].flatMap(({ notes }) => notes),
    [],
  );
  const isFolded = useCallback(
    (id: string) => placedNotes().some((note) => note.folded && note.id === id),
    [placedNotes],
  );
  const committedLayers = (): InkLayer[] => {
    const view = getView(bookKey);
    const editor = editorRef.current;
    if (!view || !editor || !cellRect.width) return [];
    const sections = framesOf(view);
    const frames = new Set(sections.map(({ frame }) => frame));
    for (const frame of placedRef.current.keys()) {
      if (!frames.has(frame)) placedRef.current.delete(frame);
    }
    return sections.flatMap(({ doc, index, frame }, i): InkLayer[] => {
      const strokes = editor.strokes(isFixedLayout ? fixedPageKey(index) : sectionPageKey(index));
      if (!strokes.length) {
        placedRef.current.delete(frame);
        return [];
      }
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
      const first = sections.findIndex((section) => section.index === index) === i;
      return [{ strokes: placeIn(view, index, doc, frame, strokes, first), rect: cellRect, hosts }];
    });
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
    const layout = [cellRect, location, layoutTick, scrolled, left, top, width, height];
    const key = [strokes, enabled, [...wraps].join(), draftWrap, ...layout];
    const kept = placedRef.current.get(frame);
    if (kept?.key.every((value, i) => value === key[i])) return kept.strokes;
    const margin = kept?.margin ?? new InkNotes();
    const anchoring = createInkAnchoring(view, index, cellRect, doc, margin);
    if (!anchoring) return [];
    // Ink with no text to pin it to stays where it was drawn on the page; a
    // scrolled view has no such place.
    const fallback = unanchored && !scrolled;
    const marginNotes = new Map<string, MarginNote>();
    const show = (stroke: InkStroke) => {
      const at = stroke.anchor ? anchoring.place(stroke) : fallback ? [stroke.points] : null;
      return (at ?? []).flatMap((points) =>
        (stroke.anchor ? anchoring.screensOf(stroke, points) : [null]).map(
          (screen): PlacedStroke => ({ ...stroke, points, ...(screen && { screen }) }),
        ),
      );
    };
    const placed = strokes.flatMap((stroke): PlacedStroke[] => {
      // A line can lead to a margin note, which has no place yet.
      if (stroke.to) return [];
      const id = stroke.session!;
      const note = marginNotes.get(id);
      const noteFrame = note ? note.frame : anchoring.noteFrameOf(stroke);
      if (noteFrame && isNoteShape(stroke.shape)) {
        if (note) note.strokes.push(stroke);
        else marginNotes.set(id, { id, strokes: [stroke], frame: noteFrame, wrap: wrapOf(id) });
        return [];
      }
      return show(stroke);
    });
    const toCell = (points: InkPoint[]) =>
      points.map(([x, y, p]): InkPoint => {
        const at: InkPoint = [
          (x - cellRect.left) / cellRect.width,
          (y - cellRect.top) / cellRect.height,
        ];
        return p === undefined ? at : [at[0], at[1], p];
      });
    const notes = margin.place([...marginNotes.values()], enabled, wrapsByWords(doc));
    for (const note of notes) {
      const screen = anchoring.screenOf(note.strokes[0]!);
      const on = screen && { screen };
      if (note.folded) {
        const { points, width } = foldMark(note);
        const { color } = note.strokes[0]!;
        const mark = { id: note.id, color, width: width / cellRect.width, points: toCell(points) };
        placed.push({ ...mark, ...on, folded: true });
      } else {
        note.strokes.forEach((stroke, i) => {
          const width = stroke.width * note.scale;
          placed.push({ ...stroke, width, points: toCell(note.points[i]!), ...on });
        });
      }
    }
    placed.push(...strokes.filter(({ to }) => to).flatMap(show));
    placedRef.current.set(frame, { key, strokes: placed, margin, notes });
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

  // Pen choice is a device-wide setting, so a change here retargets the live
  // session without disturbing the ink already committed.
  useEffect(() => {
    serviceRef.current?.setOptions({ tool, color: penColor, widthFraction: penWidth });
  }, [tool, penColor, penWidth]);

  const attach = useCallback(async (el: HTMLElement | null) => {
    if (!el || !serviceRef.current) return;
    await serviceRef.current.attach(el);
  }, []);

  /**
   * A tap at a window point (CSS px) while reading: on ink it starts drawing,
   * on a folded margin note it opens the note. False when it hits neither.
   */
  const tapInk = useCallback(
    (x: number, y: number) => {
      const [hit] = inkInBox(committedRef.current, { left: x, top: y, width: 0, height: 0 });
      if (!hit) return false;
      if (isFolded(hit)) setOpenNoteId(hit);
      else setEnabled(true);
      return true;
    },
    [setEnabled, isFolded],
  );
  const closeNote = useCallback(() => setOpenNoteId(null), []);

  /** Turn the page (or scroll a screen) from drawing mode, by its on-screen side. */
  const turnPage = useCallback(
    (side: 'left' | 'right') => {
      void viewPagination(
        getView(bookKey),
        getViewSettings(bookKey),
        side,
        'page',
        undefined,
        true,
      );
    },
    [getView, getViewSettings, bookKey],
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

  // Several sections or pages can be on screen: each stroke goes to the one it
  // is drawn over, pinned to that section's text or normalized to that page.
  useEffect(() => {
    const target = (points: InkPoint[]): InkTarget | null => {
      const view = getView(bookKey);
      if (!view || !cellRect.width) return null;
      const box = boundsOf(points);
      let cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      const sections = framesOf(view);
      const pages = sections[0]?.frame.parentElement?.parentElement?.getBoundingClientRect();
      if (!isFixedLayout && !scrolled && pages) {
        // Beside the pages lie the frames of sections not shown.
        cx = Math.max(pages.left + 1, Math.min(cx, pages.right - 1));
      }
      let best: { section: (typeof sections)[0]; rect: DOMRect } | null = null;
      let nearest = Infinity;
      for (const section of sections) {
        const rect = section.frame.getBoundingClientRect();
        const dx = Math.max(rect.left - cx, 0, cx - rect.right);
        const dy = Math.max(rect.top - cy, 0, cy - rect.bottom);
        if (Math.hypot(dx, dy) >= nearest) continue;
        nearest = Math.hypot(dx, dy);
        best = { section, rect };
      }
      if (!best) return null;
      const { index, frame, doc } = best.section;
      if (isFixedLayout) {
        return {
          page: fixedPageKey(index),
          // Route by the visible frame, then save in the original page.
          rect: toRect(originalPageRect(frame, best.rect, cy)),
          drawing: pageDrawingId(index),
        };
      }
      const margin = placedRef.current.get(frame)?.margin;
      return {
        page: sectionPageKey(index),
        rect: cellRect,
        anchoring: createInkAnchoring(view, index, cellRect, doc, margin),
      };
    };
    serviceRef.current?.setPages(target, (path, reach) =>
      inkOnPath(committedRef.current, path, reach),
    );
  }, [scrolled, isFixedLayout, cellRect, getView, bookKey]);

  const detach = useCallback(async () => {
    await serviceRef.current?.detach();
  }, []);

  useEffect(() => {
    serviceRef.current?.setEraseMode(erasing);
    serviceRef.current?.setSelectMode(selecting);
    serviceRef.current?.onSelect((box) => {
      const ids = inkInBox(committedRef.current, box);
      const tapped = isTap(box) ? ids.at(-1) : undefined;
      if (tapped && isFolded(tapped)) {
        setOpenNoteId(tapped);
        setSelectedIds([]);
        return;
      }
      // A tap takes a margin note whole.
      const note = tapped && placedNotes().find(({ strokes }) => strokes.some(hasId(tapped)));
      setSelectedIds(note ? note.strokes.map(({ id }) => id) : ids);
    });
    setSelectedIds([]);
  }, [erasing, selecting, isFolded, placedNotes]);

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

  const placeTools = useCallback(
    (handwritingToolsPlaces: DrawingToolsPlaces) => saveReadSettings({ handwritingToolsPlaces }),
    [saveReadSettings],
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

  // A margin note selected whole can be set to another width, if there is room.
  const selectedNote =
    selection &&
    placedNotes().find(
      ({ folded, strokes }) =>
        !folded &&
        strokes.length === selection.ids.length &&
        strokes.every(({ id }) => selection.ids.includes(id)),
    );
  const room = selectedNote ? roomOf(selectedNote.frame) : 0;
  const noteWidth =
    selectedNote && room > MIN_NOTE_WIDTH
      ? {
          side: selectedNote.frame.side,
          value: selectedNote.rect.width,
          max: room,
          min: MIN_NOTE_WIDTH,
        }
      : null;
  // A width being dragged goes with its handle, which hides with the selection
  // or when a turned device leaves the margin too narrow.
  const resizable = !!noteWidth;
  useEffect(() => setDraftWrap(null), [enabled, selectedIds, resizable]);
  /** Sets the selected note's width (CSS px); it is saved once the drag ends. */
  const setNoteWidth = (px: number, done: boolean) => {
    if (!selectedNote || !noteWidth) return;
    const { id, frame } = selectedNote;
    const width = Math.max(noteWidth.min, Math.min(px, noteWidth.max)) / frame.unit;
    setDraftWrap(done ? null : { id, width });
    const notes = getConfig(bookKey)?.booknotes;
    if (!done || !notes) return;
    write(
      notes.map((note) => {
        if (note.id !== id) return note;
        const updatedAt = nextBooknoteStamp(note);
        const wrap = { width: Math.round(width * 100) / 100, t: updatedAt };
        return { ...note, inkMeta: { ...note.inkMeta, wrap }, updatedAt };
      }),
      booknotesRef.current,
    );
  };

  const openNote = placedNotes().find(({ id, folded }) => folded && id === openNoteId) ?? null;

  return {
    layers,
    outer,
    cellRect,
    pageRect,
    containerRef: setCellEl,
    attach,
    detach,
    refreshObstructions,
    tapInk,
    openNote,
    closeNote,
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
    toolsPlaces: readSettings.handwritingToolsPlaces,
    placeTools,
    noteWidth,
    setNoteWidth,
    turnsBySwipe: serviceRef.current?.turnsBySwipe() ?? false,
    rtl: !!getViewSettings(bookKey)?.rtl,
    canUndo: serviceRef.current?.canUndo() ?? false,
    canRedo: serviceRef.current?.canRedo() ?? false,
    undo: () => serviceRef.current?.undo(),
    redo: () => serviceRef.current?.redo(),
  };
}
