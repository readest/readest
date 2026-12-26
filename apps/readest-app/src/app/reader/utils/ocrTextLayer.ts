import {
  getOcrLineSeparator,
  hasOcrText,
  type OcrBoundingBox,
  type OcrPage,
  type OcrTextBlock,
} from '@/services/plugins/ocr';
import { getPDFPage, scaled } from './trimPDFMargins';

export const OCR_TEXT_LAYER_SELECTOR = '[data-readest-ocr-layer]';
const OCR_TEXT_LAYER_STYLE_SELECTOR = '[data-readest-ocr-style]';
const OCR_TEXT_BLOCK_SELECTOR = '[data-readest-ocr-block-id]';
const OCR_TEXT_LINE_SELECTOR = '[data-readest-ocr-line]';
const OCR_TEXT_SELECTED_ATTRIBUTE = 'data-readest-ocr-selected';
const OCR_FONT_FAMILY = '"Noto Sans JP", sans-serif';
const OCR_TEXT_LAYER_CLEANUPS = new WeakMap<HTMLDivElement, () => void>();

const OCR_TEXT_LAYER_STYLES = `
${OCR_TEXT_LAYER_SELECTOR} ${OCR_TEXT_BLOCK_SELECTOR} {
  background-color: transparent;
  color: transparent;
  transition: background-color 100ms ease-out, color 100ms ease-out;
}
${OCR_TEXT_LAYER_SELECTOR} ${OCR_TEXT_BLOCK_SELECTOR}:hover,
${OCR_TEXT_LAYER_SELECTOR} ${OCR_TEXT_BLOCK_SELECTOR}:active,
${OCR_TEXT_LAYER_SELECTOR} ${OCR_TEXT_BLOCK_SELECTOR}[${OCR_TEXT_SELECTED_ATTRIBUTE}] {
  background-color: #fff;
  color: #000;
  z-index: 1;
}
${OCR_TEXT_LAYER_SELECTOR} ${OCR_TEXT_LINE_SELECTOR}:not(:last-child)::after {
  content: '\\A';
  white-space: pre;
}
@media (prefers-reduced-motion: reduce) {
  ${OCR_TEXT_LAYER_SELECTOR} ${OCR_TEXT_BLOCK_SELECTOR} {
    transition: none;
  }
}`;

const clamp = (value: number, maximum: number) => Math.min(maximum, Math.max(0, value));

const normalizeBox = (
  box: OcrBoundingBox,
  page: Pick<OcrPage, 'width' | 'height'>,
): OcrBoundingBox | null => {
  const coordinates = [box.xMin, box.yMin, box.xMax, box.yMax];
  if (!coordinates.every(Number.isFinite)) return null;

  const normalized = {
    xMin: clamp(box.xMin, page.width),
    yMin: clamp(box.yMin, page.height),
    xMax: clamp(box.xMax, page.width),
    yMax: clamp(box.yMax, page.height),
  };
  if (normalized.xMax <= normalized.xMin || normalized.yMax <= normalized.yMin) return null;
  return normalized;
};

const toRelativeUnit = (value: number, total: number, unit: '%' | 'vh' | 'vw') =>
  `${(value / total) * 100}${unit}`;

const createTextBlock = (
  doc: Document,
  page: OcrPage,
  block: OcrTextBlock,
  context: CanvasRenderingContext2D | null,
  wordSeparator: string,
  fontSizeFor: (size: number) => string,
): HTMLSpanElement | null => {
  // Marks without a letter or digit are often part of the drawing.
  if (!hasOcrText(block)) return null;
  const box = normalizeBox(block.box, page);
  if (!box) return null;

  const width = box.xMax - box.xMin;
  const height = box.yMax - box.yMin;
  const vertical = block.writingMode.startsWith('vertical');
  const detectedLines = block.lines?.filter((line) => line.trim());
  const lines = detectedLines?.length ? detectedLines : [block.text];
  const [along, across] = vertical ? [height, width] : [width, height];
  // Measure horizontal lines in the font used by the overlay.
  const length =
    vertical || !context
      ? Math.max(1, ...lines.map((line) => Array.from(line).length)) / 0.9
      : Math.max(...lines.map((line) => context.measureText(line).width)) / 98;
  const fontSize = Math.min(
    block.fontSize ?? Infinity,
    across / lines.length / 1.1,
    along / length,
  );
  const element = doc.createElement('span');
  element.dir = 'auto';
  element.setAttribute('data-readest-ocr-block-id', block.id);
  Object.assign(element.style, {
    position: 'absolute',
    left: toRelativeUnit(box.xMin, page.width, '%'),
    top: toRelativeUnit(box.yMin, page.height, '%'),
    width: toRelativeUnit(width, page.width, '%'),
    height: toRelativeUnit(height, page.height, '%'),
    cursor: vertical ? 'vertical-text' : 'text',
    fontFamily: OCR_FONT_FAMILY,
    fontSize: fontSizeFor(fontSize),
    forcedColorAdjust: 'none',
    // A single line fills its box, centred on the printed one.
    lineHeight: String(lines.length === 1 ? across / fontSize : 1.1),
    overflow: 'hidden',
    pointerEvents: 'auto',
    // Its words spread over the printed ones too.
    textAlignLast: lines.length === 1 ? 'justify' : 'auto',
    textOrientation: 'mixed',
    textSizeAdjust: 'none',
    userSelect: 'text',
    whiteSpace: 'pre-wrap',
    writingMode: block.writingMode,
  });
  if (lines.length === 1) {
    element.textContent = lines[0]!;
    return element;
  }
  for (const [index, line] of lines.entries()) {
    const lineElement = doc.createElement('span');
    lineElement.setAttribute('data-readest-ocr-line', '');
    lineElement.textContent = line + (index < lines.length - 1 ? wordSeparator : '');
    element.append(lineElement);
  }
  return element;
};

// A font other than the one asked for can draw a line taller or longer than planned,
// so a block that still overflows its box is scaled down to fit, in one layout pass.
const fitTextBlocks = (blocks: HTMLElement[]) => {
  const ratios = blocks.map((block) =>
    Math.max(block.scrollWidth / block.clientWidth, block.scrollHeight / block.clientHeight),
  );
  blocks.forEach((block, index) => {
    const ratio = ratios[index]!;
    if (!Number.isFinite(ratio) || ratio <= 1) return;
    block.style.fontSize = `calc(${block.style.fontSize} / ${ratio})`;
    // One line keeps filling its box across.
    if (!block.childElementCount) {
      block.style.lineHeight = String(Number(block.style.lineHeight) * ratio);
    }
  });
};

export const removeOcrTextLayer = (doc: Document): void => {
  for (const element of doc.querySelectorAll(
    `${OCR_TEXT_LAYER_SELECTOR}, ${OCR_TEXT_LAYER_STYLE_SELECTOR}`,
  )) {
    if (element.matches(OCR_TEXT_LAYER_SELECTOR)) {
      OCR_TEXT_LAYER_CLEANUPS.get(element as HTMLDivElement)?.();
    }
    element.remove();
  }
};

export const mountOcrTextLayer = (
  doc: Document,
  page: OcrPage,
  comic?: Pick<OcrPage, 'width' | 'height'>,
): HTMLDivElement | null => {
  removeOcrTextLayer(doc);
  if (!Number.isFinite(page.width) || page.width <= 0) return null;
  if (!Number.isFinite(page.height) || page.height <= 0) return null;

  const layer = doc.createElement('div');
  layer.setAttribute('data-readest-ocr-layer', '');
  layer.setAttribute('data-readest-ocr-page-index', String(page.pageIndex));
  if (page.language) layer.lang = page.language;
  Object.assign(layer.style, {
    // Preserve spaces between blocks for native copy without drawing them at the page origin.
    whiteSpace: 'pre',
    fontSize: '0',
    inset: '0',
    lineHeight: '1',
    overflow: 'hidden',
    pointerEvents: 'none',
    position: 'absolute',
    textAlign: 'initial',
    textSizeAdjust: 'none',
    transformOrigin: '0 0',
    zIndex: '1',
  });

  // An inline comic image leaves baseline space below it. Its viewport can
  // also be narrower than the image, so fit the text to the image itself.
  if (comic) {
    layer.style.width = `${comic.width}px`;
    layer.style.height = `${comic.height}px`;
  }

  // Trimming and paged splits move the whole PDF sheet inside a smaller frame.
  const inset = !comic && doc.getElementById('canvas')?.style.inset;
  const sheet = inset && getPDFPage(doc);
  if (sheet) {
    Object.assign(layer.style, { inset, width: scaled(sheet.width), height: scaled(sheet.height) });
  }
  const fontSizeFor = (size: number) => {
    if (comic) return `${(size * comic.width) / page.width}px`;
    if (sheet) return scaled((size * sheet.width) / page.width);
    return toRelativeUnit(size, page.width, 'vw');
  };

  const style = doc.createElement('style');
  style.setAttribute('data-readest-ocr-style', '');
  style.textContent = OCR_TEXT_LAYER_STYLES;
  (doc.head ?? doc.documentElement).append(style);

  const context = page.blocks.some((block) => block.writingMode === 'horizontal-tb')
    ? doc.createElement('canvas').getContext('2d')
    : null;
  if (context) context.font = `100px ${OCR_FONT_FAMILY}`;
  const wordSeparator = getOcrLineSeparator(page.language);
  const blocks: HTMLElement[] = [];
  for (const block of page.blocks) {
    const element = createTextBlock(doc, page, block, context, wordSeparator, fontSizeFor);
    if (!element) continue;
    // Blocks of a scanned page are its lines, so a selection across them needs the space.
    if (wordSeparator && blocks.length) layer.append(wordSeparator);
    blocks.push(element);
    layer.append(element);
  }
  const syncSelectedBlocks = () => {
    const selection = doc.getSelection();
    const range =
      selection && selection.rangeCount > 0 && !selection.isCollapsed && selection.toString().trim()
        ? selection.getRangeAt(0)
        : null;
    for (const block of blocks) {
      block.toggleAttribute(OCR_TEXT_SELECTED_ATTRIBUTE, !!range && range.intersectsNode(block));
    }
  };
  doc.addEventListener('selectionchange', syncSelectedBlocks);
  let observer: ResizeObserver | undefined;
  OCR_TEXT_LAYER_CLEANUPS.set(layer, () => {
    observer?.disconnect();
    doc.removeEventListener('selectionchange', syncSelectedBlocks);
  });
  let selectedOnRelease = false;
  layer.addEventListener('pointerup', () => {
    selectedOnRelease = doc.getSelection()?.isCollapsed === false;
  });
  layer.addEventListener('click', (event) => {
    // An instant lookup may clear a dragged selection before this trailing click.
    if (selectedOnRelease) {
      selectedOnRelease = false;
      return;
    }
    const block = (event.target as Element | null)?.closest?.(OCR_TEXT_BLOCK_SELECTOR);
    if (!block || !layer.contains(block)) return;
    const selection = doc.getSelection();
    if (!selection) return;
    if (!selection.isCollapsed) {
      if (!selection.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!layer.contains(range.commonAncestorContainer) || range.intersectsNode(block)) return;
    }
    event.preventDefault();
    event.stopPropagation();
    const range = doc.createRange();
    range.selectNodeContents(block);
    selection.removeAllRanges();
    selection.addRange(range);
  });
  doc.body.append(layer);
  // A cached page can arrive while Foliate still hides its frame.
  if (!layer.clientWidth && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => {
      if (!layer.clientWidth) return;
      observer?.disconnect();
      fitTextBlocks(blocks);
    });
    observer.observe(layer);
  } else {
    fitTextBlocks(blocks);
  }
  return layer;
};
