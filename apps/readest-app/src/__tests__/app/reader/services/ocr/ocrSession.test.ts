import { describe, expect, it, vi } from 'vitest';

import { OcrSession, type OcrEngine } from '@/app/reader/services/ocr/ocrSession';
import { OCR_TEXT_LAYER_SELECTOR } from '@/app/reader/utils/ocrTextLayer';

const addFrame = () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  return frame;
};

const addImage = (doc: Document, src = 'blob:manga-page') => {
  const image = doc.createElement('img');
  image.src = src;
  Object.defineProperties(image, {
    naturalWidth: { value: 1200 },
    naturalHeight: { value: 1800 },
  });
  doc.body.append(image);
  return image;
};

const addImageFrame = () => {
  const iframe = addFrame();
  const doc = iframe.contentDocument!;
  return { iframe, doc, image: addImage(doc) };
};

const mockEngine = (recognize: OcrEngine['recognize']) => ({
  recognize: vi.fn(recognize),
  terminate: vi.fn(async () => undefined),
});

const mangaEngine = () =>
  mockEngine(async () => ({
    pageIndex: 3,
    width: 1200,
    height: 1800,
    language: 'ja',
    blocks: [
      {
        id: 'line-0',
        text: '日本語',
        box: { xMin: 100, yMin: 200, xMax: 600, yMax: 280 },
        writingMode: 'horizontal-tb',
      },
    ],
  }));

describe('OcrSession', () => {
  it('interrupts stale work and reprioritizes a rapid page reversal without concurrent inference', async () => {
    const docs = Array.from({ length: 10 }, (_, index) => {
      const doc = document.implementation.createHTMLDocument();
      addImage(doc, `blob:page-${index}`);
      return doc;
    });
    const { promise: running, resolve: finish } = Promise.withResolvers<void>();
    const engine = mockEngine(async (_source, page, signal) => {
      if (page.pageIndex === 4) await running;
      signal?.throwIfAborted();
      return { ...page, blocks: [] };
    });
    const pageOrder = () => engine.recognize.mock.calls.map(([, page]) => page.pageIndex);
    const onError = vi.fn();
    const session = new OcrSession({ createEngine: () => engine, onError });
    try {
      await session.setEnabled(true);
      const first = session.processDocument(docs[4]!, 4, { priority: true });
      await vi.waitFor(() => expect(engine.recognize).toHaveBeenCalledOnce());
      const queued = docs.map((doc, index) => session.processDocument(doc, index));
      const next = session.processDocument(docs[5]!, 5, { priority: true });
      expect(engine.recognize.mock.calls[0]?.[2]?.aborted).toBe(true);
      const jump = session.processDocument(docs[9]!, 9, { priority: true });
      const reverse = session.processDocument(docs[3]!, 3, { priority: true });
      const nearby = docs.map((doc, index) => session.processDocument(doc, index));
      finish();
      await Promise.all([first, next, jump, reverse, ...queued, ...nearby]);
      expect(pageOrder()).toEqual([4, 3, 4, 2, 5, 1]);

      const { promise: paused, resolve: resume } = Promise.withResolvers<void>();
      engine.recognize.mockImplementationOnce(async (_source, page, signal) => {
        await paused;
        signal?.throwIfAborted();
        return { ...page, blocks: [] };
      });
      const neighbour = session.processDocument(docs[7]!, 7, { priority: true });
      await vi.waitFor(() => expect(engine.recognize).toHaveBeenCalledTimes(7));
      const current = session.processDocument(docs[8]!, 8, { priority: true });
      resume();
      await Promise.all([neighbour, current]);
      expect(pageOrder().slice(-3)).toEqual([7, 8, 7]);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      finish();
      await session.terminate();
    }
  });

  it('keeps recognition and its selectable layer inside the active session', async () => {
    const doc = document.implementation.createHTMLDocument();
    const image = addImage(doc);
    const engine = mangaEngine();
    const onError = vi.fn();
    const session = new OcrSession({ createEngine: () => engine, onError });

    await session.processDocument(doc, 3);
    expect(engine.recognize).not.toHaveBeenCalled();

    await session.setEnabled(true);
    expect(engine.recognize).not.toHaveBeenCalled();
    await session.processDocument(doc, 3);
    const layer = doc.querySelector<HTMLElement>(OCR_TEXT_LAYER_SELECTOR)!;
    expect(layer.textContent).toBe('日本語');
    expect([layer.style.width, layer.style.height]).toEqual(['1200px', '1800px']);
    expect(layer.querySelector('span')!.style.fontSize).toMatch(/px$/);

    await session.setEnabled(false);
    expect(doc.querySelector(OCR_TEXT_LAYER_SELECTOR)).toBeNull();
    expect(engine.terminate).toHaveBeenCalledOnce();

    image.src = 'blob:another-page';
    engine.recognize.mockImplementationOnce(
      (_source, _page, signal) =>
        new Promise((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
        }),
    );
    const termination = Promise.withResolvers<never>();
    engine.terminate.mockReturnValueOnce(termination.promise);
    await session.setEnabled(true);
    const active = session.processDocument(doc, 3);
    await vi.waitFor(() => expect(engine.recognize).toHaveBeenCalledTimes(2));
    const disabled = session.setEnabled(false);
    expect(engine.recognize.mock.calls[1]?.[2]?.aborted).toBe(true);
    await vi.waitFor(() =>
      expect(engine.terminate.mock.results.at(-1)?.value).toBe(termination.promise),
    );
    await session.setEnabled(true);
    const resumed = session.processDocument(doc, 3);
    termination.reject(new Error('Old engine cleanup failed'));
    await Promise.all([active, disabled, resumed]);
    expect(onError).not.toHaveBeenCalled();
    expect(doc.querySelector(OCR_TEXT_LAYER_SELECTOR)?.textContent).toBe('日本語');
    await session.terminate();
  });

  it('retains the 32 most recently used results after their documents unload', async () => {
    const { iframe, doc, image } = addImageFrame();
    const engine = mockEngine(async (_source, page) => ({ ...page, blocks: [] }));
    const session = new OcrSession({ createEngine: () => engine });
    const visit = async (index: number) => {
      image.src = `blob:page-${index}`;
      await session.processDocument(doc, index, { priority: true });
      iframe.contentWindow!.dispatchEvent(new Event('pagehide'));
    };
    try {
      await session.setEnabled(true);
      for (let index = 0; index < 33; index++) await visit(index);
      await visit(1);
      expect(engine.recognize).toHaveBeenCalledTimes(33);
      await visit(33);
      await visit(1);
      expect(engine.recognize).toHaveBeenCalledTimes(34);
      await visit(2);
      expect(engine.recognize).toHaveBeenCalledTimes(35);
    } finally {
      await session.terminate();
      iframe.remove();
    }
  });

  it('reuses cached pages without remounting and releases hidden documents', async () => {
    const firstPage = addImageFrame();
    const secondPage = addImageFrame();
    const engine = mangaEngine();
    const onError = vi.fn();
    const options = { createEngine: () => engine, onError, ocrPages: new Map() };
    let session = new OcrSession(options);

    try {
      await session.setEnabled(true);
      const append = vi.spyOn(firstPage.doc.body, 'append');
      const first = session.processDocument(firstPage.doc, 3);
      const pending = session.processDocument(firstPage.doc, 3, { priority: true });
      await Promise.all([first, pending]);
      expect(append).toHaveBeenCalledOnce();

      const layer = firstPage.doc.querySelector(OCR_TEXT_LAYER_SELECTOR)!;
      const block = layer.querySelector('[data-readest-ocr-block-id]')!;
      const selection = firstPage.doc.getSelection()!;
      const range = firstPage.doc.createRange();
      range.selectNodeContents(block);
      selection.removeAllRanges();
      selection.addRange(range);
      const anchorNode = selection.anchorNode;

      await session.processDocument(firstPage.doc, 3);
      expect(firstPage.doc.querySelector(OCR_TEXT_LAYER_SELECTOR)).toBe(layer);
      expect(selection.toString()).toBe('日本語');
      expect(selection.anchorNode).toBe(anchorNode);

      firstPage.iframe.contentWindow!.dispatchEvent(new Event('pagehide'));
      await session.processDocument(secondPage.doc, 3);
      expect(engine.recognize).toHaveBeenCalledOnce();
      expect(secondPage.doc.querySelector(OCR_TEXT_LAYER_SELECTOR)?.textContent).toBe('日本語');

      await session.terminate();
      expect(secondPage.doc.querySelector(OCR_TEXT_LAYER_SELECTOR)).toBeNull();
      session = new OcrSession(options);
      await session.setEnabled(true);
      await session.processDocument(secondPage.doc, 3);
      expect(engine.recognize).toHaveBeenCalledOnce();
      expect(secondPage.doc.querySelector(OCR_TEXT_LAYER_SELECTOR)?.textContent).toBe('日本語');

      const oldLayer = secondPage.doc.querySelector(OCR_TEXT_LAYER_SELECTOR);
      secondPage.image.src = 'blob:replacement-page';
      const replacementAppend = vi.spyOn(secondPage.doc.body, 'append');
      await Promise.all([
        session.processDocument(secondPage.doc, 3),
        session.processDocument(secondPage.doc, 3),
      ]);
      expect(engine.recognize).toHaveBeenCalledTimes(2);
      expect(secondPage.doc.querySelector(OCR_TEXT_LAYER_SELECTOR)).not.toBe(oldLayer);
      expect(replacementAppend).toHaveBeenCalledOnce();

      secondPage.image.src = 'blob:failed-page';
      engine.recognize.mockRejectedValueOnce(new Error('Recognition failed'));
      await Promise.all([
        session.processDocument(secondPage.doc, 3),
        session.processDocument(secondPage.doc, 3, { priority: true }),
      ]);
      expect(onError).toHaveBeenCalledOnce();

      const obsolete = Promise.withResolvers<never>();
      engine.recognize.mockReturnValueOnce(obsolete.promise);
      const stale = session.processDocument(secondPage.doc, 3);
      await vi.waitFor(() =>
        expect(engine.recognize.mock.results.at(-1)?.value).toBe(obsolete.promise),
      );
      secondPage.image.src = 'blob:recovered-page';
      const recovered = session.processDocument(secondPage.doc, 3);
      obsolete.reject(new Error('Obsolete recognition failed'));
      await Promise.all([stale, recovered]);
      expect(onError).toHaveBeenCalledOnce();
    } finally {
      await session.terminate();
      firstPage.iframe.remove();
      secondPage.iframe.remove();
    }
  });

  it('skips obsolete queued pages and releases unloaded canvas results', async () => {
    const frames = Array.from({ length: 3 }, addFrame);
    const [active, changed, hidden] = frames.map((frame) => frame.contentDocument!);
    for (const doc of [active!, hidden!]) {
      const container = doc.createElement('div');
      container.id = 'canvas';
      const canvas = doc.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 1800;
      container.append(canvas);
      doc.body.append(container);
    }
    const image = addImage(changed!, 'blob:obsolete-page');

    const { promise: firstRun, resolve: finishFirst } = Promise.withResolvers<void>();
    const engine = mockEngine(async (_source, page) => {
      if (page.pageIndex === 0) await firstRun;
      return { ...page, blocks: [] };
    });
    const session = new OcrSession({ createEngine: () => engine });
    try {
      await session.setEnabled(true);
      const current = session.processDocument(active!, 0);
      await vi.waitFor(() => expect(engine.recognize).toHaveBeenCalledOnce());
      const canceled: unknown[] = [];
      const obsolete = session.processDocument(changed!, 1).then((page) => canceled.push(page));
      image.src = 'blob:current-page';
      const replacement = session.processDocument(changed!, 1);
      const unloaded = session.processDocument(hidden!, 2).then((page) => canceled.push(page));
      frames[2]!.contentWindow!.dispatchEvent(new Event('pagehide'));
      await vi.waitFor(() => expect(canceled).toEqual([null, null]));

      finishFirst();
      await Promise.all([current, obsolete, replacement, unloaded]);
      expect(engine.recognize.mock.calls.map(([source, page]) => [source, page.pageIndex])).toEqual(
        [
          [active!.querySelector('canvas'), 0],
          ['blob:current-page', 1],
        ],
      );

      frames[0]!.contentWindow!.dispatchEvent(new Event('pagehide'));
      await session.processDocument(active!, 0);
      expect(engine.recognize).toHaveBeenCalledTimes(3);
    } finally {
      finishFirst();
      await session.terminate();
      for (const frame of frames) frame.remove();
    }
  });
});
