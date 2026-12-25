import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountOcrTextLayer } from '@/app/reader/utils/ocrTextLayer';
import { ComicTextDetector } from '@/plugins/ocr/comicTextDetector';
import { PaddleRecognizer } from '@/plugins/ocr/paddleRecognizer';
import { TesseractOcrEngine } from '@/plugins/ocr/tesseractEngine';
import { getTesseractLanguages } from '@/plugins/ocr/tesseractLanguages';
import { getTextFromRange } from '@/utils/sel';

const createWorker = vi.hoisted(() => vi.fn());
vi.mock('tesseract.js', async (original) => ({
  ...(await original<typeof import('tesseract.js')>()),
  createWorker,
}));

vi.mock('@/plugins/ocr/modelAssets', () => ({
  MODELS_URL: 'https://models',
  loadModelAsset: async () => new ArrayBuffer(1),
}));

let frame: HTMLIFrameElement;
let doc: Document;

beforeEach(() => {
  frame = document.createElement('iframe');
  frame.style.cssText = 'width:1000px;height:1000px;border:0';
  document.body.append(frame);
  doc = frame.contentDocument!;
  doc.body.style.cssText = 'margin:0;position:relative;width:1000px;height:1000px';
});
afterEach(() => frame.remove());

it('fits recognised lines even when a cached page loads in a hidden frame', async () => {
  for (const vertical of [true, false]) {
    doc.body.style.letterSpacing = vertical ? '' : '0.25em';
    frame.style.display = vertical ? 'block' : 'none';
    const layer = mountOcrTextLayer(doc, {
      pageIndex: 0,
      width: 1000,
      height: 1000,
      language: 'ja',
      blocks: [
        {
          id: 'dialogue',
          text: 'ホントだな！？',
          lines: ['ホント', 'だな！？'],
          fontSize: 33,
          box: { xMin: 0, yMin: 0, xMax: vertical ? 73 : 97, yMax: vertical ? 97 : 73 },
          writingMode: vertical ? 'vertical-rl' : 'horizontal-tb',
        },
      ],
    });
    const block = layer!.firstElementChild as HTMLElement;
    frame.style.display = 'block';
    await vi.waitFor(() => {
      expect(block.clientWidth).toBeGreaterThan(0);
      expect(block.scrollWidth).toBeLessThanOrEqual(block.clientWidth + 1);
      expect(block.scrollHeight).toBeLessThanOrEqual(block.clientHeight + 1);
    });
    expect(block.textContent).toBe('ホントだな！？');
  }
});

it('preserves word boundaries from manga recognition through native text selection', async () => {
  const source = doc.createElement('canvas');
  source.width = source.height = 1000;
  const page = { pageIndex: 0, width: 1000, height: 1000 };
  for (const [language, lines, separator] of [
    ['en', ['uninterrupted hello', 'world'], ' '],
    ['ko-KR', ['안녕하세요', '반갑습니다'], ' '],
    ['jpn', ['一行目', '二行目'], ''],
    ['zh-TW', ['你好', '世界'], ''],
  ] as const) {
    let index = 0;
    const recognize = vi.fn(async () => ({
      text: lines[index++] ?? 'unexpected crop',
      confidence: 95,
    }));
    createWorker.mockResolvedValue({
      FS: async () => undefined,
      setParameters: async () => undefined,
      recognize: async () => ({ data: await recognize() }),
      terminate: async () => undefined,
    });
    const width = language === 'jpn' ? 300 : 900;
    vi.spyOn(ComicTextDetector.prototype, 'detect').mockResolvedValue([
      {
        box: { xMin: 0, yMin: 0, xMax: width, yMax: 100 },
        vertical: false,
        lines: [0, 50].map((y) => ({
          box: { xMin: 0, yMin: y, xMax: width, yMax: y + 40 },
          polygon: [
            { x: 0, y },
            { x: width, y },
            { x: width, y: y + 40 },
            { x: 0, y: y + 40 },
          ],
          vertical: false,
        })),
      },
    ]);
    vi.spyOn(PaddleRecognizer.prototype, 'prepare').mockImplementation(() => {});
    vi.spyOn(PaddleRecognizer.prototype, 'recognize').mockImplementation((crops) =>
      Promise.all(crops.map(recognize)),
    );
    const engine = new TesseractOcrEngine({
      mangaMode: true,
      textLanguage: language,
      languages: getTesseractLanguages(language),
    });
    try {
      const result = await engine.recognize(source, page);
      const expected = lines.join(separator);
      expect(result.blocks[0]?.text).toBe(expected);
      expect(recognize).toHaveBeenCalledTimes(2);
      const layer = mountOcrTextLayer(doc, result)!;
      const block = layer.firstElementChild as HTMLElement;
      block.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(doc.getSelection()!.toString()).toBe(expected);
      expect(block.scrollHeight).toBeLessThanOrEqual(block.clientHeight + 1);
      doc.getSelection()!.removeAllRanges();
    } finally {
      await engine.terminate();
      vi.restoreAllMocks();
    }
  }
});

it('keeps a selected OCR block visible while its popup is open', async () => {
  const layer = mountOcrTextLayer(doc, {
    pageIndex: 0,
    width: 1000,
    height: 1000,
    blocks: [
      {
        id: 'dialogue',
        text: '日本語',
        box: { xMin: 100, yMin: 100, xMax: 300, yMax: 300 },
        writingMode: 'horizontal-tb',
      },
    ],
  });
  const block = layer!.firstElementChild as HTMLElement;
  const selection = doc.getSelection()!;
  const range = doc.createRange();
  range.selectNodeContents(block);
  selection.removeAllRanges();
  selection.addRange(range);
  doc.dispatchEvent(new Event('selectionchange'));
  expect(block).toHaveAttribute('data-readest-ocr-selected', '');
  const style = doc.defaultView!.getComputedStyle(block);
  await vi.waitFor(() => {
    expect(style.color).toBe('rgb(0, 0, 0)');
    expect(style.backgroundColor).toBe('rgb(255, 255, 255)');
  });

  selection.removeAllRanges();
  doc.dispatchEvent(new Event('selectionchange'));
  expect(block).not.toHaveAttribute('data-readest-ocr-selected');
});

it('lays the lines of a scanned page over the printed ones and joins them with a space', () => {
  const lines = ['Every evening the', 'keeper climbed the stairs'];
  const layer = mountOcrTextLayer(doc, {
    pageIndex: 0,
    width: 1000,
    height: 1000,
    language: 'en',
    blocks: lines.map((text, index) => ({
      id: `line-${index}`,
      text,
      box: { xMin: 0, yMin: index * 40, xMax: text.length * 14, yMax: index * 40 + 33 },
      writingMode: 'horizontal-tb' as const,
    })),
  })!;
  for (const block of layer.children) {
    const text = doc.createRange();
    text.selectNodeContents(block);
    expect(text.getBoundingClientRect().width / block.clientWidth).toBeCloseTo(1, 1);
    expect(text.getBoundingClientRect().height).toBeGreaterThan(20);
  }
  const range = doc.createRange();
  range.selectNodeContents(layer);
  expect(getTextFromRange(range)).toBe(lines.join(' '));
});
