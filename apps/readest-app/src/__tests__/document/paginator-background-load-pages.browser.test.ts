import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// A section loaded in the background ends with a `stabilized` event. Page Curl
// keeps the pictures of the pages it has ready if none of them can have changed
// (readest#9719).

type Section = { load: () => unknown; unload: () => void; size: number };

// `n` pages, each block after the first on a page of its own
const makeSection = (name: string, n: number, ready?: Promise<void>): Section => {
  const blocks = Array.from(
    { length: n },
    (_, i) => `<div${i ? ' style="break-before: column"' : ''}>${name} page ${i}</div>`,
  ).join('');
  const html = `<html xmlns="http://www.w3.org/1999/xhtml"><head/><body>${blocks}</body></html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => ready?.then(() => src) ?? src, unload: () => {}, size: html.length };
};

let el: Renderer;
let ends: unknown[];

beforeAll(async () => {
  await import('foliate-js/paginator.js');
}, 30000);

afterEach(() => {
  el.destroy();
  el.remove();
});

const open = async (sections: Section[], columns: number, index = 0) => {
  el = document.createElement('foliate-paginator') as Renderer;
  Object.assign(el.style, { width: '800px', height: '600px', display: 'block' });
  el.setAttribute('max-column-count', String(columns));
  document.body.append(el);
  el.open({ sections } as unknown as BookDoc);
  await el.goTo({ index });
  expect(el.columnCount).toBe(columns);
  ends = [];
  el.addEventListener('stabilized', (e) => ends.push((e as CustomEvent).detail?.samePages));
};
const loaded = () => el.getContents().map((c) => c.index);

it('says that the pages stay the same when a section loads away from them', async () => {
  await open([makeSection('a', 12), makeSection('b', 12)], 1);
  expect(loaded()).toEqual([0]);
  while (!loaded().includes(1)) await el.next();
  await vi.waitFor(() => expect(ends).toEqual([true]));

  // The turn into the section, which has nothing left to load
  while (el.primaryIndex === 0) await el.next();
  await vi.waitFor(() => expect(ends).toEqual([true, true]));
});

it('still says so after a book opens with the section before the page loaded', async () => {
  await open([makeSection('a', 3), makeSection('b', 12), makeSection('c', 12)], 1, 1);
  await vi.waitFor(() => expect(loaded()).toEqual([0, 1]));
  // The end of the opening itself, which lays the pages out
  await vi.waitFor(() => expect(ends).toEqual([undefined]));
  while (!loaded().includes(2)) await el.next();
  await vi.waitFor(() => expect(ends).toEqual([undefined, true]));
});

it('does not say so when the section fills a page that was blank until then', async () => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => (release = resolve));
  // The last spread of a has a blank second page until b is there
  await open([makeSection('a', 19), makeSection('b', 12, ready)], 2);
  while (el.page < el.pages - 1) await el.next();
  expect(loaded()).toEqual([0]);
  release();
  await vi.waitFor(() => expect(loaded()).toEqual([0, 1]), { timeout: 5000 });
  await vi.waitFor(() => expect(ends).toEqual([false]));
});
