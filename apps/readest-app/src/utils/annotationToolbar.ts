import type { AnnotationToolbarItem, AnnotationToolType } from '@/types/annotator';
import { BookFormat, FIXED_LAYOUT_FORMATS } from '@/types/book';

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
  'askai',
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
// (#7497), and 'xray', which asks the X-Ray alone, 'askai', which spends the
// user's tokens on the AI chat, and 'systemdictionary', which hands the word to the OS Look Up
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
): AnnotationToolType[] => {
  const visible = new Set(sanitize(items));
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
