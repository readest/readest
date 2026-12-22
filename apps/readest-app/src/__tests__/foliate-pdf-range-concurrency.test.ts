// @vitest-environment happy-dom
// Regression test for readest/readest issue #3470.
//
// Opening a large PDF makes pdf.js request hundreds of small byte ranges at
// once while it parses the cross-reference and object streams. foliate-js'
// `makePDF` used to fulfil every `requestDataRange` immediately via an
// un-awaited `file.slice(begin, end).arrayBuffer()`, so all of those reads ran
// concurrently. On Android each read is a `fetch()` to the custom `rangefile`
// scheme that the WebView serves through `shouldInterceptRequest`; firing
// hundreds at once floods that native handler and exhausts the 512 MB Java
// heap, crashing the app on 50 MB+ PDFs.
//
// A real HTTP transport is implicitly throttled by the browser's per-host
// connection limit (~6); the custom file scheme bypasses that. `makePDF` must
// therefore throttle the concurrent range reads itself. This test drives a
// flood of `requestDataRange` calls and asserts the number of simultaneous
// `file.slice()` reads stays bounded while every requested range is still
// served.

import { afterEach, describe, expect, it, vi } from 'vitest';

// The number of range requests pdf.js fires in the simulated parse burst.
const FLOOD = 200;
// The ranges leave a byte between them, except where a test closes the gaps.
const STRIDE = 1000;
let LENGTH = 999;

// Captured by the @pdfjs mock so the test can drive requestDataRange.
let rangeTransport: {
  requestDataRange: (b: number, e: number) => void;
  onDataRange: (b: number, c: ArrayBuffer) => void;
};

// Minimal stand-in for the vendored pdf.js build. foliate-js/pdf.js loads it
// from makePDF() for the side effect of setting globalThis.pdfjsLib, then reads from
// that global — so the mock installs a controllable fake there.
vi.mock('@pdfjs/pdf.min.mjs', () => {
  class PDFDataRangeTransport {
    requestDataRange!: (begin: number, end: number) => void;
    onDataRange = vi.fn();
    constructor(
      public length: number,
      public initialData: unknown,
    ) {}
  }
  const fakePdf = {
    numPages: 100,
    getPage: vi.fn(async () => ({
      getViewport: () => ({ width: 600, height: 800 }),
      cleanup: vi.fn(),
    })),
    getMetadata: vi.fn(async () => ({ metadata: undefined, info: {} })),
    getViewerPreferences: vi.fn(async () => null),
    getOutline: vi.fn(async () => null),
    getPageLabels: vi.fn(async () => null),
    getDestination: vi.fn(),
    getPageIndex: vi.fn(),
    destroy: vi.fn(),
  };
  const getDocument = vi.fn(({ range }: { range: typeof rangeTransport }) => {
    rangeTransport = range;
    const promise = (async () => {
      // pdf.js fires a burst of range requests as it parses the PDF structure.
      for (let i = 0; i < FLOOD; i++) range.requestDataRange(i * STRIDE, i * STRIDE + LENGTH);
      await new Promise((r) => setTimeout(r, 0));
      return fakePdf;
    })();
    return { promise };
  });
  (globalThis as unknown as { pdfjsLib: unknown }).pdfjsLib = {
    GlobalWorkerOptions: {},
    PDFDataRangeTransport,
    getDocument,
  };
  return {};
});

afterEach(() => {
  LENGTH = 999;
  vi.restoreAllMocks();
});

describe('makePDF range-read concurrency (#3470)', () => {
  it('bounds simultaneous range reads and still serves every request', async () => {
    const { makePDF } = await import('foliate-js/pdf.js');

    let inFlight = 0;
    let maxInFlight = 0;
    let served = 0;
    const file = {
      size: FLOOD * 1000,
      slice(begin: number, end: number) {
        return {
          async arrayBuffer() {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((r) => setTimeout(r, 5));
            inFlight--;
            served++;
            return new ArrayBuffer(end - begin);
          },
        };
      },
    };

    await makePDF(file as unknown as File);

    // Wait for the throttled queue to drain every requested range.
    const start = Date.now();
    while (served < FLOOD && Date.now() - start < 5000) {
      await new Promise((r) => setTimeout(r, 5));
    }

    // Every range pdf.js asked for must still be delivered…
    expect(served).toBe(FLOOD);
    // …but never more than a browser-like per-host connection limit at once.
    expect(maxInFlight).toBeGreaterThan(0);
    expect(maxInFlight).toBeLessThanOrEqual(6);
  });

  it.each([
    { provider: 'reads any length', limit: Infinity },
    { provider: 'cuts a long read short', limit: STRIDE },
  ])('joins adjacent ranges into fewer reads of a file that $provider', async ({ limit }) => {
    const { makePDF } = await import('foliate-js/pdf.js');
    LENGTH = STRIDE;
    const bytes = new Uint8Array(FLOOD * STRIDE).map((_, i) => i / STRIDE);
    const reads: number[] = [];
    const file = {
      size: bytes.length,
      slice(begin: number, end: number) {
        return {
          async arrayBuffer() {
            reads.push(end - begin);
            await new Promise((r) => setTimeout(r, 1));
            return bytes.slice(begin, Math.min(end, begin + limit)).buffer;
          },
        };
      },
    };

    await makePDF(file as unknown as File);
    const { onDataRange } = rangeTransport;
    await vi.waitFor(() => expect(onDataRange).toHaveBeenCalledTimes(FLOOD));

    // Every range arrives once, at its own size, with its own bytes.
    const replies = vi.mocked(onDataRange).mock.calls.sort(([a], [b]) => a - b);
    replies.forEach(([begin, chunk], i) => {
      expect(begin).toBe(i * STRIDE);
      expect(chunk.byteLength).toBe(STRIDE);
      expect(new Set(new Uint8Array(chunk))).toEqual(new Set([i]));
    });
    expect(Math.max(...reads)).toBeLessThanOrEqual(256 * 1024);
    if (limit === Infinity) expect(reads.length).toBeLessThan(FLOOD / 2);
  });
});
