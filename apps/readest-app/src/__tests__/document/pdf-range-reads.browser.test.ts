import { afterEach, beforeEach, expect, it } from 'vitest';
import { makePDF } from 'foliate-js/pdf.js';
import type { BookDoc } from '@/libs/document';

// PDF.js asks for a book in ranges and has no way to hear that one can't be
// read: it waits for it, and with it every call that needs it. These tests run
// the real PDF.js worker over a file whose reads the test holds or fails.

const RealWorker = window.Worker;
let running = 0;
let unhandled: string[] = [];
const onUnhandled = (event: PromiseRejectionEvent) => {
  unhandled.push(String(event.reason?.message ?? event.reason));
  event.preventDefault();
};

beforeEach(() => {
  running = 0;
  unhandled = [];
  window.addEventListener('unhandledrejection', onUnhandled);
  window.Worker = class extends RealWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      running++;
    }
    override terminate() {
      running--;
      super.terminate();
    }
  };
});

afterEach(() => {
  window.removeEventListener('unhandledrejection', onUnhandled);
  window.Worker = RealWorker;
});

const openAlice = async (beforeRead: (begin: number) => Promise<void> | void) => {
  const url = new URL('../fixtures/data/sample-alice.pdf', import.meta.url).href;
  const blob = await (await fetch(url)).blob();
  const file = {
    size: blob.size,
    slice: (begin: number, end: number) => ({
      async arrayBuffer() {
        await beforeRead(begin);
        return blob.slice(begin, end).arrayBuffer();
      },
    }),
  };
  return (await makePDF(file as unknown as File)) as unknown as BookDoc;
};

const settle = (promise: Promise<unknown>, ms = 8000) =>
  Promise.race([
    promise.then(
      () => 'done',
      (error: Error) => error.message,
    ),
    new Promise<string>((resolve) => setTimeout(() => resolve('still waiting'), ms)),
  ]);

const readPages = (book: BookDoc, ms?: number) =>
  Promise.all((book.sections ?? []).map((section) => settle(section.createDocument(), ms)));

it('stops the calls and the worker when a book closes during a read (#9289)', async () => {
  let hold = false;
  let held = 0;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const book = await openAlice(async () => {
    if (!hold) return;
    held++;
    await gate;
  });

  hold = true;
  const pages = readPages(book);
  await expect.poll(() => held).toBeGreaterThan(0);
  book.destroy?.();
  release();

  expect(await pages).not.toContain('still waiting');
  await expect.poll(() => running, { timeout: 3000 }).toBe(0);
  expect(unhandled).toEqual([]);
});

it('fails to open a file that stops being readable, and stops its worker', async () => {
  let reads = 0;
  const opening = openAlice(() => {
    if (++reads > 1) throw new Error('file is gone');
  });

  expect(await settle(opening)).toBe('file is gone');
  await expect.poll(() => running, { timeout: 3000 }).toBe(0);
  expect(unhandled).toEqual([]);
});

it('finishes the pages once a dropped connection is back', async () => {
  let offline = false;
  let failed = 0;
  const book = await openAlice(() => {
    if (!offline) return;
    failed++;
    throw new Error('offline');
  });

  offline = true;
  const pages = readPages(book);
  await expect.poll(() => failed).toBeGreaterThan(0);
  offline = false;

  expect(new Set(await pages)).toEqual(new Set(['done']));
  book.destroy?.();
  await expect.poll(() => running, { timeout: 3000 }).toBe(0);
  expect(unhandled).toEqual([]);
});

it('keeps the pages that need no part of a range that is never read', async () => {
  let damaged: number | null = null;
  let damage = false;
  const book = await openAlice((begin) => {
    if (damage) damaged ??= begin;
    if (begin === damaged) throw new Error('damaged');
  });

  // The first page read brings in what all of them share.
  await book.sections![30]!.createDocument();
  damage = true;
  const pages = await readPages(book, 3000);
  expect(new Set(pages)).toEqual(new Set(['done', 'still waiting']));
  book.destroy?.();
  await expect.poll(() => running, { timeout: 3000 }).toBe(0);
  expect(unhandled).toEqual([]);
});
