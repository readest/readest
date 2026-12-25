import { afterEach, describe, expect, it, vi } from 'vitest';
import { PSM } from 'tesseract.js';
import { makeMangaTextCrops } from '@/plugins/ocr/mangaTextCrop';
import { decodeLine } from '@/plugins/ocr/paddleLines';
import { ComicTextDetector } from '@/plugins/ocr/comicTextDetector';
import { PaddleRecognizer } from '@/plugins/ocr/paddleRecognizer';
import { TesseractOcrEngine } from '@/plugins/ocr/tesseractEngine';
import { getOcrTextLanguage, getTesseractLanguages } from '@/plugins/ocr/tesseractLanguages';

const createWorker = vi.hoisted(() => vi.fn());
vi.mock('tesseract.js', async (original) => ({
  ...(await original<typeof import('tesseract.js')>()),
  createWorker,
}));

vi.mock('@/plugins/ocr/modelAssets', () => ({
  MODELS_URL: 'https://models',
  loadModelAsset: vi.fn(async () => new ArrayBuffer(1)),
}));

const page = { pageIndex: 2, width: 1200, height: 1800 };
const column = (x: number, height = 400) => ({
  box: { xMin: x, yMin: 100, xMax: x + 60, yMax: 100 + height },
  polygon: [
    { x, y: 100 },
    { x: x + 60, y: 100 },
    { x: x + 60, y: 100 + height },
    { x, y: 100 + height },
  ],
  vertical: true,
});
const line = column(900);
const blockBox = { ...line.box, xMin: 840 };

const setup = () => {
  installCanvas();
  const source = Object.assign(document.createElement('canvas'), {
    width: page.width,
    height: page.height,
  });
  const worker = {
    FS: vi.fn().mockResolvedValue(undefined),
    setParameters: vi.fn(),
    recognize: vi.fn(),
    terminate: vi.fn(),
  };
  createWorker.mockReset().mockResolvedValue(worker);
  const detect = vi.spyOn(ComicTextDetector.prototype, 'detect').mockResolvedValue([]);
  const recognizer = {
    prepare: vi.spyOn(PaddleRecognizer.prototype, 'prepare').mockImplementation(() => {}),
    recognize: vi.spyOn(PaddleRecognizer.prototype, 'recognize').mockResolvedValue([]),
    terminate: vi.spyOn(PaddleRecognizer.prototype, 'terminate').mockResolvedValue(),
  };
  return { source, worker, detect, recognizer };
};

const installCanvas = () =>
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    createImageData: vi.fn((width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
      width,
      height,
    })),
    getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4).fill(255),
      width,
      height,
    })),
    putImageData: vi.fn(),
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext);

const wholePageResult = {
  blocks: [
    {
      blocktype: 'FLOWING_TEXT',
      paragraphs: [
        {
          lines: [
            {
              text: 'fallback',
              confidence: 90,
              bbox: { x0: 10, y0: 20, x1: 210, y1: 60 },
            },
          ],
        },
      ],
    },
  ],
};

describe('Tesseract manga OCR', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps Japanese OCR isolated from the English model', () => {
    expect(getTesseractLanguages(undefined, { mangaFallback: true })).toEqual(['jpn', 'jpn_vert']);
    expect(getTesseractLanguages('ja')).toEqual(['jpn', 'jpn_vert']);
  });

  it('reads Traditional Chinese with its own data', () => {
    expect(getTesseractLanguages('chi_tra')).toEqual(['chi_tra', 'chi_tra_vert', 'eng']);
    expect(getOcrTextLanguage('chi_tra')).toBe('zh-TW');
  });

  it('recognizes Japanese text blocks without loading Tesseract', async () => {
    const { source, detect, recognizer } = setup();
    detect.mockResolvedValue([{ box: blockBox, vertical: true, lines: [line, column(840)] }]);
    recognizer.recognize.mockResolvedValueOnce([
      { text: '一行目', confidence: 91 },
      { text: '二行目', confidence: 89 },
    ]);
    const engine = new TesseractOcrEngine({ mangaMode: true, textLanguage: 'ja' });

    const result = await engine.recognize(source, page);

    expect(createWorker).not.toHaveBeenCalled();
    expect(recognizer.recognize).toHaveBeenCalledOnce();
    expect(recognizer.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      detect.mock.invocationCallOrder[0]!,
    );
    expect(recognizer.recognize.mock.calls[0]![0]).toMatchObject([
      { width: 64, height: 427, vertical: true },
      { width: 64, height: 427, vertical: true },
    ]);
    expect(result).toMatchObject({
      language: 'ja',
      blocks: [
        {
          id: 'bubble-0',
          text: '一行目二行目',
          lines: ['一行目', '二行目'],
          confidence: 90,
          fontSize: 60,
          box: blockBox,
          writingMode: 'vertical-rl',
        },
      ],
    });

    const cancellation = new AbortController();
    recognizer.recognize.mockImplementationOnce(async () => {
      cancellation.abort();
      return [null, null];
    });
    await expect(engine.recognize(source, page, cancellation.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(recognizer.recognize.mock.calls[1]?.[1]?.signal).toBe(cancellation.signal);
    recognizer.recognize.mockResolvedValue([
      { text: '再', confidence: 91 },
      { text: '開', confidence: 91 },
    ]);
    expect((await engine.recognize(source, page)).blocks[0]?.text).toBe('再開');
    expect(recognizer.terminate).not.toHaveBeenCalled();
    expect(createWorker).not.toHaveBeenCalled();
    await engine.terminate();
  });

  it('uses vertical Tesseract crops when Japanese recognition is unavailable', async () => {
    const longLine = column(900, 1280);

    for (const failure of ['low confidence', 'throws', 'unreadable', 'tesseract throws'] as const) {
      vi.restoreAllMocks();
      const { source, worker, detect, recognizer } = setup();
      detect.mockResolvedValue([{ box: longLine.box, vertical: true, lines: [longLine] }]);
      // A chunk neither reads still keeps the chunk after it.
      worker.recognize.mockResolvedValue({
        data:
          failure === 'unreadable' ? { text: '', confidence: 0 } : { text: '二', confidence: 90 },
      });
      // A Tesseract failure keeps what the reader read, to read the page again later.
      if (failure === 'tesseract throws')
        worker.recognize.mockRejectedValue(new Error('no language data'));
      recognizer.recognize.mockImplementation(async () => {
        if (failure === 'throws') throw new Error('recognizer failed');
        if (failure === 'unreadable') return [null, { text: '三', confidence: 90 }];
        return [
          { text: '一', confidence: 90 },
          { text: '弱い', confidence: 10 },
        ];
      });
      const engine = new TesseractOcrEngine({ mangaMode: true, textLanguage: 'ja-JP' });

      const result = await engine.recognize(source, page);
      const fallbackCrop = worker.recognize.mock.calls[0]?.[0] as HTMLCanvasElement;

      const text = {
        'low confidence': '一二',
        throws: '二二',
        unreadable: '三',
        'tesseract throws': '一',
      }[failure];
      expect(result).toMatchObject({ language: 'ja-JP', blocks: [{ text }] });
      expect(result.incomplete).toBe(failure.includes('throws') || undefined);
      expect(recognizer.recognize).toHaveBeenCalledOnce();
      expect(fallbackCrop.width).toBeLessThan(fallbackCrop.height);
      expect(worker.setParameters).toHaveBeenCalledWith({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK_VERT_TEXT,
        preserve_interword_spaces: '1',
      });
      await engine.terminate();
    }
  });

  it('keeps the spaces between Latin words in Japanese text', () => {
    const characters = [...'第1話DRAGONBL', ' '];
    // One step per character, with a blank between the repeated L.
    const steps = [...'第1話DRAGON BAL_L'].map((character) =>
      character === '_' ? 0 : characters.indexOf(character) + 1,
    );
    const read = (ids: number[], dictionary: string[]) =>
      decodeLine(Int32Array.from(ids), new Float32Array(ids.length).fill(1), dictionary)?.text;

    expect(read(steps, characters)).toBe('第1話DRAGON BALL');
    const latin = [...'U.SAmry', ' '];
    const army = [...'U.S. Army'].map((character) => latin.indexOf(character) + 1);
    expect(read(army, latin)).toBe('U.S. Army');
  });

  it('keeps vertical crops upright and splits long text before recognition', () => {
    for (const height of [256, 1280]) {
      const longLine = {
        box: { xMin: 0, yMin: 0, xMax: 64, yMax: height },
        polygon: [
          { x: 0, y: 0 },
          { x: 64, y: 0 },
          { x: 64, y: height },
          { x: 0, y: height },
        ],
        vertical: true,
      };
      const data = new Uint8ClampedArray(64 * height * 4);
      for (let i = 0; i < data.length; i++) data[i] = i % 251;
      const image = { data, width: 64, height };
      const crops = makeMangaTextCrops(image, longLine);

      expect(crops).toHaveLength(height === 256 ? 1 : 2);
      expect(crops.every((crop) => crop.width === 64 && crop.height < 1_000)).toBe(true);
      const [whole] = makeMangaTextCrops(image, longLine, { split: false });
      expect(crops.flatMap((crop) => [...crop.data])).toEqual([...whole!.data]);
    }
  });

  it('reads a scanned page whole with Tesseract, or its lines with a PP-OCR reader for Thai', async () => {
    for (const [textLanguage, reader] of [
      ['ar', false],
      ['th', true],
    ] as const) {
      const { source, worker, detect, recognizer } = setup();
      detect.mockResolvedValue([
        { box: blockBox, vertical: false, lines: [{ ...line, vertical: false }] },
      ]);
      worker.recognize.mockResolvedValue({ data: wholePageResult });
      recognizer.recognize.mockResolvedValue([{ text: 'ไทย', confidence: 90 }]);
      const engine = new TesseractOcrEngine({
        textLanguage,
        languages: getTesseractLanguages(textLanguage),
      });

      const result = await engine.recognize(source, page);

      expect(detect.mock.calls.map((call) => call[2])).toEqual(
        reader ? [{ japanese: false, rightToLeft: false, document: true }] : [],
      );
      expect(result.blocks[0]?.text).toBe(reader ? 'ไทย' : 'fallback');
      expect(recognizer.recognize).toHaveBeenCalledTimes(reader ? 1 : 0);
      expect(worker.setParameters).toHaveBeenCalledTimes(reader ? 0 : 1);
      await engine.terminate();
    }
  });

  it('finds no text on a page without any', async () => {
    const { source, worker } = setup();
    const engine = new TesseractOcrEngine({ mangaMode: true });

    expect((await engine.recognize(source, page)).blocks).toEqual([]);
    expect(worker.recognize).not.toHaveBeenCalled();
  });

  it('stops waiting for a page when it is cancelled while Tesseract reads it', async () => {
    const { source, worker } = setup();
    // A terminated tesseract.js worker never settles the job it was running.
    worker.recognize.mockReturnValue(new Promise(() => undefined));
    const engine = new TesseractOcrEngine({ textLanguage: 'en' });
    const controller = new AbortController();

    const reading = engine.recognize(source, page, controller.signal);
    await vi.waitFor(() => expect(worker.recognize).toHaveBeenCalled());
    controller.abort();
    await engine.terminate();

    await expect(reading).rejects.toThrow();
  });

  it('falls back to whole-page Tesseract for the rest of the session after detector failure', async () => {
    const { source, worker, detect } = setup();
    detect.mockRejectedValue(new Error('detector download failed'));
    const terminate = vi.spyOn(ComicTextDetector.prototype, 'terminate');
    worker.recognize.mockResolvedValue({ data: wholePageResult });
    const engine = new TesseractOcrEngine({ mangaMode: true });

    const first = await engine.recognize(source, page);
    const second = await engine.recognize(source, { ...page, pageIndex: 3 });

    expect(first.blocks[0]?.text).toBe('fallback');
    expect(second.blocks[0]?.text).toBe('fallback');
    expect(detect).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledOnce();
  });
});
