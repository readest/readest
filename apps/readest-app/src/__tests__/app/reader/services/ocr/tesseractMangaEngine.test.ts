import { afterEach, describe, expect, it, vi } from 'vitest';
import { PSM } from 'tesseract.js';

import { makeMangaTextCrops } from '@/plugins/ocr/mangaTextCrop';
import { decodeLine } from '@/plugins/ocr/paddleLines';
import {
  TesseractOcrEngine,
  type MangaRecognizerFactory,
  type MangaTextDetector,
  type MangaTextDetectorFactory,
  type TesseractWorker,
} from '@/plugins/ocr/tesseractEngine';
import { getOcrTextLanguage, getTesseractLanguages } from '@/plugins/ocr/tesseractLanguages';

vi.mock('@/plugins/ocr/modelAssets', () => ({
  MODELS_URL: 'https://models',
  loadModelAsset: vi.fn(async () => new ArrayBuffer(1)),
}));

const page = { pageIndex: 2, width: 1200, height: 1800 };
const line = {
  box: { xMin: 900, yMin: 100, xMax: 960, yMax: 500 },
  polygon: [
    { x: 900, y: 100 },
    { x: 960, y: 100 },
    { x: 960, y: 500 },
    { x: 900, y: 500 },
  ],
  score: 0.9,
  vertical: true,
};
const secondLine = {
  ...line,
  box: { xMin: 840, yMin: 100, xMax: 900, yMax: 500 },
  polygon: [
    { x: 840, y: 100 },
    { x: 900, y: 100 },
    { x: 900, y: 500 },
    { x: 840, y: 500 },
  ],
};
const blockBox = { xMin: 840, yMin: 100, xMax: 960, yMax: 500 };

const makeWorker = (): TesseractWorker => ({
  setParameters: vi.fn(async () => undefined),
  recognize: vi.fn(async () => ({ data: { text: '縦書き', confidence: 91 } })),
  terminate: vi.fn(async () => undefined),
});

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
    installCanvas();
    const source = document.createElement('canvas');
    source.width = page.width;
    source.height = page.height;
    const detector = {
      detect: vi.fn(async () => [
        {
          box: blockBox,
          score: 0.9,
          language: 'ja' as const,
          vertical: true,
          lines: [line, secondLine],
        },
      ]),
      terminate: vi.fn(async () => undefined),
    };
    const worker = makeWorker();
    const createWorker = vi.fn(async () => worker);
    const recognizer = {
      prepare: vi.fn(),
      recognize: vi.fn().mockResolvedValueOnce([
        { text: '一行目', confidence: 91 },
        { text: '二行目', confidence: 89 },
      ]),
      terminate: vi.fn(async () => undefined),
    };
    const engine = new TesseractOcrEngine(
      { mangaMode: true, textLanguage: 'ja' },
      createWorker,
      () => detector,
      undefined,
      undefined,
      () => recognizer,
    );

    const result = await engine.recognize(source, page);

    expect(createWorker).not.toHaveBeenCalled();
    expect(recognizer.recognize).toHaveBeenCalledOnce();
    expect(recognizer.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      detector.detect.mock.invocationCallOrder[0]!,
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

  it('reads a page once, also after the book is opened again', async () => {
    installCanvas();
    const stored = new Map<string, string>();
    const cache = {
      match: async (key: string) => (stored.has(key) ? new Response(stored.get(key)) : undefined),
      put: async (key: string, response: Response) => void stored.set(key, await response.text()),
      keys: async () => [...stored.keys()],
      delete: async (key: string) => stored.delete(key),
    };
    vi.stubGlobal('caches', {
      keys: async () => [],
      open: async () => cache,
      delete: vi.fn(),
    });
    const source = document.createElement('canvas');
    source.width = page.width;
    source.height = page.height;
    const detector = {
      detect: vi.fn(async () => []),
      terminate: vi.fn(async () => undefined),
    };
    const open = () =>
      new TesseractOcrEngine({ mangaMode: true, textLanguage: 'ja' }, vi.fn(), () => detector);
    const first = await open().recognize(source, page);
    await vi.waitFor(() => expect(stored.size).toBe(1));
    const again = await open().recognize(source, { ...page, pageIndex: 7 });
    expect(detector.detect).toHaveBeenCalledOnce();
    expect(again).toEqual({ ...first, pageIndex: 7 });
    // Another language reads it again.
    await new TesseractOcrEngine(
      { mangaMode: true, textLanguage: 'en' },
      vi.fn(),
      () => detector,
    ).recognize(source, page);
    expect(detector.detect).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it('uses vertical Tesseract crops when Japanese recognition is unavailable', async () => {
    installCanvas();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const longLine = {
      ...line,
      box: { xMin: 900, yMin: 100, xMax: 960, yMax: 1380 },
      polygon: [
        { x: 900, y: 100 },
        { x: 960, y: 100 },
        { x: 960, y: 1380 },
        { x: 900, y: 1380 },
      ],
    };

    for (const failure of ['low confidence', 'throws', 'unreadable', 'tesseract throws'] as const) {
      const source = document.createElement('canvas');
      source.width = page.width;
      source.height = page.height;
      const detector = {
        detect: vi.fn(async () => [
          {
            box: longLine.box,
            score: 0.9,
            language: 'ja' as const,
            vertical: true,
            lines: [longLine],
          },
        ]),
        terminate: vi.fn(async () => undefined),
      };
      const worker = makeWorker();
      // A chunk neither reads still keeps the chunk after it.
      vi.mocked(worker.recognize).mockResolvedValue({
        data:
          failure === 'unreadable' ? { text: '', confidence: 0 } : { text: '二', confidence: 90 },
      });
      // A Tesseract failure keeps what the reader read, to read the page again later.
      if (failure === 'tesseract throws')
        vi.mocked(worker.recognize).mockRejectedValue(new Error('no language data'));
      const recognizer = {
        prepare: vi.fn(),
        recognize: vi.fn(async () => {
          if (failure === 'throws') throw new Error('recognizer failed');
          if (failure === 'unreadable') return [null, { text: '三', confidence: 90 }];
          return [
            { text: '一', confidence: 90 },
            { text: '弱い', confidence: 10 },
          ];
        }),
        terminate: vi.fn(async () => undefined),
      };
      const engine = new TesseractOcrEngine(
        { mangaMode: true, textLanguage: 'ja-JP' },
        vi.fn(async () => worker),
        () => detector,
        undefined,
        undefined,
        () => recognizer,
      );

      const result = await engine.recognize(source, page);
      const fallbackCrop = vi.mocked(worker.recognize).mock.calls[0]?.[0] as HTMLCanvasElement;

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
        score: 0.9,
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
    installCanvas();
    const source = document.createElement('canvas');
    source.width = page.width;
    source.height = page.height;
    for (const [textLanguage, reader] of [
      ['ar', false],
      ['th', true],
    ] as const) {
      const detector = {
        detect: vi.fn<MangaTextDetector['detect']>(async () => [
          {
            box: blockBox,
            score: 0.9,
            vertical: false,
            lines: [{ ...line, vertical: false }],
          },
        ]),
        terminate: vi.fn(async () => undefined),
      };
      const worker = makeWorker();
      vi.mocked(worker.recognize).mockResolvedValue({
        data: {
          blocks: [
            {
              paragraphs: [
                {
                  lines: [
                    {
                      text: 'نص',
                      confidence: 90,
                      bbox: { x0: 0, y0: 4, x1: 9, y1: 9 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      });
      const recognizer = {
        prepare: vi.fn(),
        recognize: vi.fn(async () => [{ text: 'ไทย', confidence: 90 }]),
        terminate: vi.fn(async () => undefined),
      };
      const createRecognizer = vi.fn<MangaRecognizerFactory>(() => recognizer);
      const engine = new TesseractOcrEngine(
        { textLanguage, languages: getTesseractLanguages(textLanguage) },
        vi.fn(async () => worker),
        () => detector,
        undefined,
        undefined,
        createRecognizer,
      );

      const result = await engine.recognize(source, page);

      expect(detector.detect.mock.calls.map((call) => call[2])).toEqual(
        reader ? [{ japanese: false, rightToLeft: false, document: true }] : [],
      );
      expect(result.blocks[0]?.text).toBe(reader ? 'ไทย' : 'نص');
      expect(createRecognizer).toHaveBeenCalledTimes(reader ? 1 : 0);
      expect(worker.setParameters).toHaveBeenCalledTimes(reader ? 0 : 1);
      await engine.terminate();
    }
  });

  it('finds no text on a page without any', async () => {
    installCanvas();
    const source = document.createElement('canvas');
    source.width = page.width;
    source.height = page.height;
    const worker = makeWorker();
    vi.mocked(worker.recognize).mockResolvedValue({ data: wholePageResult });
    const engine = new TesseractOcrEngine(
      { mangaMode: true },
      vi.fn(async () => worker),
      () => ({
        detect: async () => [],
        terminate: async () => undefined,
      }),
    );

    expect((await engine.recognize(source, page)).blocks).toEqual([]);
    expect(worker.recognize).not.toHaveBeenCalled();
  });

  it('stops waiting for a page when it is cancelled while Tesseract reads it', async () => {
    installCanvas();
    const source = document.createElement('canvas');
    source.width = page.width;
    source.height = page.height;
    const worker = makeWorker();
    // A terminated tesseract.js worker never settles the job it was running.
    vi.mocked(worker.recognize).mockReturnValue(new Promise(() => undefined));
    const engine = new TesseractOcrEngine(
      { textLanguage: 'en' },
      vi.fn(async () => worker),
    );
    const controller = new AbortController();

    const reading = engine.recognize(source, page, controller.signal);
    await vi.waitFor(() => expect(worker.recognize).toHaveBeenCalled());
    controller.abort();
    await engine.terminate();

    await expect(reading).rejects.toThrow();
  });

  it('falls back to whole-page Tesseract for the rest of the session after detector failure', async () => {
    const source = document.createElement('canvas');
    source.width = page.width;
    source.height = page.height;
    const detector = {
      detect: vi.fn(async () => {
        throw new Error('detector download failed');
      }),
      terminate: vi.fn(async () => undefined),
    };
    const worker = makeWorker();
    vi.mocked(worker.recognize).mockResolvedValue({ data: wholePageResult });
    const createDetector = vi.fn<MangaTextDetectorFactory>(() => detector);
    const engine = new TesseractOcrEngine(
      { mangaMode: true },
      vi.fn(async () => worker),
      createDetector,
    );

    const first = await engine.recognize(source, page);
    const second = await engine.recognize(source, { ...page, pageIndex: 3 });

    expect(first.blocks[0]?.text).toBe('fallback');
    expect(second.blocks[0]?.text).toBe('fallback');
    expect(createDetector).toHaveBeenCalledOnce();
    expect(detector.terminate).toHaveBeenCalledOnce();
  });
});
