import type { AnnotationToolbarItem, AnnotationToolType } from '@/types/annotator';
import { BookFormat, FIXED_LAYOUT_FORMATS, ViewSettings } from '@/types/book';
import type { PositionDir, Rect } from '@/utils/sel';

// Proofread rewrites the rendered text through the content transformers, which
// every reflowable format runs (Markdown wires the same pipeline in utils/md.ts
// without an EPUB conversion). Only the fixed-layout formats are out: they
// render pages, not text. The toolbar button used to require EPUB, the sole
// format the feature shipped for (#2725).
export const supportsProofread = (format: BookFormat | undefined): boolean =>
  !!format && !FIXED_LAYOUT_FORMATS.has(format);

// Canonical order of every annotation tool. Kept in sync with
// `annotationToolButtons` in AnnotationTools.tsx (asserted by a unit test).
export const ALL_ANNOTATION_TOOL_TYPES: AnnotationToolType[] = [
  'copy',
  'copylink',
  'highlight',
  'annotate',
  'search',
  'dictionary',
  'contextdictionary',
  'xray',
  'systemdictionary',
  'vocabulary',
  'translate',
  'tts',
  'proofread',
  'share',
  'shareqr',
  'quotecard',
];

// Default toolbar: the eight pre-existing tools in their original order.
// 'share' starts hidden in the Available tray per the #4014 design, and
// 'copylink' is opt-in the same way (#5452) — a niche action most readers
// never need, reachable by adding it in Customize Toolbar. So is
// 'contextdictionary', which asks the AI alone and spends the user's tokens
// (#7497), and 'xray', which asks the X-Ray alone, and 'systemdictionary', which hands the word to the OS Look Up
// while Dictionary keeps the in-app dictionaries (#6728), and 'vocabulary', which
// saves the word to the vocabulary list without opening the dictionary.
export const DEFAULT_ANNOTATION_TOOLBAR_ITEMS: AnnotationToolType[] = [
  'copy',
  'highlight',
  'annotate',
  'search',
  'dictionary',
  'translate',
  'tts',
  'proofread',
];

const isTool = (item: AnnotationToolbarItem): item is AnnotationToolType => item !== 'separator';

// Drop unknown entries and repeated tools (separators may repeat); fall back to
// the default when unset (a pre-existing per-book config may not carry the
// field yet). An older app drops the separators as unknown entries.
const sanitize = (items: AnnotationToolbarItem[] | undefined): AnnotationToolbarItem[] => {
  const source = items ?? DEFAULT_ANNOTATION_TOOLBAR_ITEMS;
  const seen = new Set<AnnotationToolType>();
  const out: AnnotationToolbarItem[] = [];
  for (const item of source) {
    if (!isTool(item)) {
      out.push(item);
    } else if (ALL_ANNOTATION_TOOL_TYPES.includes(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
};

// Share needs a share sheet, and the system dictionary tool the macOS, iOS or
// Android handoff: elsewhere neither is offered.
const isOffered = (type: AnnotationToolType, canShare: boolean, canLookUpSystem: boolean) =>
  (canShare || type !== 'share') && (canLookUpSystem || type !== 'systemdictionary');

// The toolbar as arranged, separators included, less the tools not offered here.
export const getToolbarItems = (
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
): AnnotationToolbarItem[] =>
  sanitize(items).filter((item) => !isTool(item) || isOffered(item, canShare, canLookUpSystem));

// Visible tools to render in the live selection toolbar, in order.
export const getToolbarToolTypes = (
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
): AnnotationToolType[] => getToolbarItems(items, canShare, canLookUpSystem).filter(isTool);

// The tools behind the toolbar's More button, in order. A tool on the toolbar
// too stays there: an older version, which doesn't know More, can put it back.
export const getMoreToolTypes = (
  moreItems: AnnotationToolType[] | undefined,
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
): AnnotationToolType[] => {
  const onToolbar = sanitize(items);
  return getToolbarToolTypes(moreItems ?? [], canShare, canLookUpSystem).filter(
    (type) => !onToolbar.includes(type),
  );
};

/** The tool is on the toolbar or in its More drawer. */
export const hasTool = (
  settings:
    | Partial<Pick<ViewSettings, 'annotationToolbarItems' | 'annotationToolbarMoreItems'>>
    | null
    | undefined,
  type: AnnotationToolType,
): boolean =>
  !!settings?.annotationToolbarItems?.includes(type) ||
  !!settings?.annotationToolbarMoreItems?.includes(type);

// The tools drawn with a separator before them. A separator with no tool on
// one side, at either end of the toolbar, draws nothing, and a run of them
// draws one.
export const getToolbarGroupStarts = (
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
): Set<AnnotationToolType> => {
  const shown = getToolbarItems(items, canShare, canLookUpSystem);
  return new Set(
    shown
      .filter(isTool)
      .filter((type, index) => index > 0 && shown[shown.indexOf(type) - 1] === 'separator'),
  );
};

// One-tap highlighting (#5983): whenever the highlight tool is on the toolbar,
// the style/color strip shows as soon as text is selected, so picking a color
// needs no prior tap on Highlight. A popup-window selection without a CFI
// (synthesized footnote text) can't anchor a highlight and keeps the plain
// bar; an already-annotated selection always gets the strip, as before.
export const shouldShowHighlightOptions = (
  toolTypes: AnnotationToolType[],
  selection: { annotated?: boolean; popup?: boolean; cfi?: string } | null,
): boolean => {
  if (!selection) return false;
  if (selection.annotated) return true;
  return toolTypes.includes('highlight') && !(selection.popup && !selection.cfi);
};

// Hidden tools (the "Available" tray), in canonical order.
export const getAvailableToolTypes = (
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
  moreItems: AnnotationToolType[] = [],
): AnnotationToolType[] => {
  const visible = new Set([...sanitize(items), ...moreItems]);
  return ALL_ANNOTATION_TOOL_TYPES.filter(
    (type) => !visible.has(type) && isOffered(type, canShare, canLookUpSystem),
  );
};

// Add `type` to the visible list at `atIndex` (default: end). No-op if present.
export const addToolToToolbar = <T extends string>(
  visible: T[],
  type: T,
  atIndex?: number,
): T[] => {
  if (visible.includes(type)) return visible;
  const next = [...visible];
  next.splice(atIndex ?? next.length, 0, type);
  return next;
};

// Remove `type` from the visible list. No-op if absent.
export const removeToolFromToolbar = <T extends string>(visible: T[], type: T): T[] =>
  visible.filter((type_) => type_ !== type);

// Move `fromType` to where `toType` currently sits within the visible list.
export const reorderToolbar = <T extends string>(visible: T[], fromType: T, toType: T): T[] => {
  const from = visible.indexOf(fromType);
  const to = visible.indexOf(toType);
  if (from < 0 || to < 0 || from === to) return visible;
  const next = [...visible];
  const spliced = next.splice(from, 1);
  next.splice(to, 0, spliced[0]!);
  return next;
};

// The selection toolbar's 32px tools and its 8px padding. Rows of even length
// hold the tools that don't fit `maxWidth`, which used to scroll out of sight
// with no scrollbar (#8013).
export const getToolbarGrid = (count: number, maxWidth: number) => {
  const perRow = Math.max(1, Math.floor((maxWidth - 16) / 32));
  const rows = Math.max(1, Math.ceil(count / perRow));
  return { rows, columns: Math.ceil(count / rows) };
};

const MORE_PANEL_WIDTH = 360;
const MORE_PANEL_MIN_WIDTH = 160;
const MORE_PANEL_TWO_COLUMNS = 260;
const MORE_PANEL_GAP = 8;
const MORE_PANEL_PADDING = 8;

// Where the More panel of `count` tools opens, in the coordinates of `toolbar`
// and `bounds`: past the toolbar, away from the text, when all of it fits
// there, and otherwise wherever most of it shows, over the text included. A
// vertical toolbar has it beside it, or above or below where that is too narrow.
// In a book too short for a row on either side, it covers the toolbar.
export const getMorePanelBox = (
  toolbar: Rect,
  bounds: Rect,
  dir: PositionDir,
  count: number,
  rowHeight: number,
  pagePadding: number,
) => {
  const page = {
    left: bounds.left + pagePadding,
    top: bounds.top + pagePadding,
    right: bounds.right - pagePadding,
    bottom: bounds.bottom - pagePadding,
  };
  const room = {
    up: toolbar.top - MORE_PANEL_GAP - page.top,
    down: page.bottom - toolbar.bottom - MORE_PANEL_GAP,
    left: toolbar.left - MORE_PANEL_GAP - page.left,
    right: page.right - toolbar.right - MORE_PANEL_GAP,
  };
  const isBeside = (side: PositionDir) => side === 'left' || side === 'right';
  const maxWidth = Math.min(
    count > 1 ? MORE_PANEL_WIDTH : MORE_PANEL_WIDTH / 2 + 2 * MORE_PANEL_PADDING,
    page.right - page.left,
  );

  const fit = (side: PositionDir) => {
    const width = isBeside(side) ? Math.min(maxWidth, room[side]) : maxWidth;
    const columns = count > 1 && width >= MORE_PANEL_TWO_COLUMNS ? 2 : 1;
    const full = Math.ceil(count / columns) * rowHeight + 2 * MORE_PANEL_PADDING;
    const available = isBeside(side) ? page.bottom - page.top : room[side];
    // A panel that scrolls ends on half a row, which tells there is more, or on
    // what there is of the second. With no room for the first, the side is out.
    const rowsOfRoom = (available - MORE_PANEL_PADDING) / rowHeight;
    const rows = rowsOfRoom < 1.5 ? rowsOfRoom : Math.floor(rowsOfRoom - 0.5) + 0.5;
    const scrolled = rows >= 1 ? MORE_PANEL_PADDING + rows * rowHeight : 0;
    const height = full <= available ? full : scrolled;
    return { side, width, columns, full, height, shown: height / full };
  };

  const upDown: PositionDir[] = room.up > room.down ? ['up', 'down'] : ['down', 'up'];
  const sides = isBeside(dir)
    ? [...(room[dir] >= MORE_PANEL_MIN_WIDTH ? [dir] : []), ...upDown]
    : ([dir, dir === 'up' ? 'down' : 'up'] satisfies PositionDir[]);
  const best = sides.map(fit).reduce((best, next) => (next.shown > best.shown ? next : best));
  const { side, width, columns } = best;
  const height = best.height || Math.min(best.full, page.bottom - page.top);

  const within = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
  const centeredLeft = (toolbar.left + toolbar.right - width) / 2;
  const centeredTop = (toolbar.top + toolbar.bottom - height) / 2;
  const left = {
    up: within(centeredLeft, page.left, page.right - width),
    down: within(centeredLeft, page.left, page.right - width),
    left: toolbar.left - MORE_PANEL_GAP - width,
    right: toolbar.right + MORE_PANEL_GAP,
  }[side];
  const top = {
    up: Math.max(page.top, toolbar.top - MORE_PANEL_GAP - height),
    down: Math.min(page.bottom - height, toolbar.bottom + MORE_PANEL_GAP),
    left: within(centeredTop, page.top, page.bottom - height),
    right: within(centeredTop, page.top, page.bottom - height),
  }[side];
  return { left, top, width, height, columns };
};
