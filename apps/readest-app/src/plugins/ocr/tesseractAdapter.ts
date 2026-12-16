import type { Bbox, Line } from 'tesseract.js';
import type { OcrImagePage, OcrPage, OcrTextBlock } from '@/services/plugins/ocr';

type TesseractLine = Pick<Line, 'text' | 'bbox'> & { confidence?: number };

interface TesseractParagraph {
  lines?: readonly TesseractLine[];
}

interface TesseractBlock {
  blocktype?: unknown;
  paragraphs?: readonly TesseractParagraph[];
}

export interface TesseractPageData {
  blocks?: readonly TesseractBlock[] | null;
}

const isValidBox = ({ x0, y0, x1, y1 }: Bbox) =>
  [x0, y0, x1, y1].every(Number.isFinite) && x1 > x0 && y1 > y0;

const isVerticalLine = (block: TesseractBlock, box: Bbox) => {
  if (typeof block.blocktype === 'string' && block.blocktype.toLowerCase().includes('vertical')) {
    return true;
  }
  return box.y1 - box.y0 > (box.x1 - box.x0) * 1.5;
};

export const adaptTesseractPage = (
  data: TesseractPageData,
  {
    pageIndex,
    width,
    height,
    minimumConfidence = 0,
  }: OcrImagePage & { minimumConfidence?: number },
): OcrPage => {
  const blocks: OcrTextBlock[] = [];
  for (const [blockIndex, block] of (data.blocks ?? []).entries()) {
    for (const [paragraphIndex, paragraph] of (block.paragraphs ?? []).entries()) {
      for (const [lineIndex, line] of (paragraph.lines ?? []).entries()) {
        const text = line.text.trim();
        if (!text || !isValidBox(line.bbox)) continue;

        const confidence = Number.isFinite(line.confidence) ? line.confidence : undefined;
        if (minimumConfidence > 0 && (confidence === undefined || confidence < minimumConfidence)) {
          continue;
        }
        blocks.push({
          id: `tesseract-${blockIndex}-${paragraphIndex}-${lineIndex}`,
          text,
          ...(confidence === undefined ? {} : { confidence }),
          box: {
            xMin: line.bbox.x0,
            yMin: line.bbox.y0,
            xMax: line.bbox.x1,
            yMax: line.bbox.y1,
          },
          writingMode: isVerticalLine(block, line.bbox) ? 'vertical-rl' : 'horizontal-tb',
        });
      }
    }
  }

  return { pageIndex, width, height, blocks };
};
