import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// readest#8950: a turn waits while the section it heads into loads. A turn
// asked for meanwhile used to be dropped, and so was a jump. The last turn
// asked for is now taken once the section is in, and a jump goes then.

type Section = { load: () => unknown; unload: () => void; size: number };

const makeSection = (body: string): Section => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>body { font: 16px/1.5 serif; }</style></head>
  <body>${body}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

// `n` pages, each block after the first on a page of its own
const pages = (name: string, n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<div id="${name}-${i}"${i ? ' style="break-before: column"' : ''}>${name} page ${i}</div>`,
  ).join('');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('paginator turns and jumps asked for while a section loads (browser)', () => {
  let paginator: Renderer | null = null;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(() => {
    paginator?.destroy();
    paginator?.remove();
    paginator = null;
  });

  const at = (el: Renderer) => [el.primaryIndex, el.page];

  // a, b and c, one page a column. b's content comes only once released.
  // Opened on a's last page, with the load of b, the fill's, held.
  const openOnLastPage = async () => {
    const sections = [pages('a', 3), pages('b', 6), pages('c', 6)].map(makeSection);
    const src = sections[1]!.load();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    sections[1]!.load = () => gate.then(() => src);
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, { width: '800px', height: '600px', display: 'block' });
    document.body.append(el);
    paginator = el;
    el.setAttribute('max-column-count', '1');
    el.open({ sections } as unknown as BookDoc);
    await el.goTo({ index: 0 });
    await el.next();
    await el.next();
    expect(at(el)).toEqual([0, 2]);
    const landed: number[][] = [];
    el.addEventListener('relocate', () => landed.push(at(el)));
    return { el, release, landed };
  };

  it('takes the last turn asked for while a turn waits for the next section', async () => {
    const { el, release } = await openOnLastPage();
    const first = el.next();
    await sleep(100);
    expect(at(el)).toEqual([0, 2]);
    const second = el.next();
    const third = el.next();
    await sleep(100);
    release();
    // Settles once the turn it asked for has landed
    await third;
    expect(at(el)).toEqual([1, 1]);
    await Promise.all([first, second]);
    await sleep(300);
    // one turn kept, not each one asked for
    expect(at(el)).toEqual([1, 1]);
  });

  it('jumps once the turn lands, in place of the turn kept after it', async () => {
    const { el, release, landed } = await openOnLastPage();
    const turn = el.next();
    await sleep(100);
    void el.next();
    const jump = el.goTo({ index: 2 });
    await sleep(100);
    release();
    await jump;
    await turn;
    await sleep(300);
    expect(at(el)).toEqual([2, 0]);
    expect(landed).not.toContainEqual([1, 1]);
  });

  // Starts on section a with a jump to c, whose load waits for `release`
  const jumpingToLastSection = async () => {
    const sections = [pages('a', 3), pages('b', 6), pages('c', 6)].map(makeSection);
    const src = sections[2]!.load();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    sections[2]!.load = () => gate.then(() => src);
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, { width: '800px', height: '600px', display: 'block' });
    document.body.append(el);
    paginator = el;
    el.setAttribute('max-column-count', '1');
    el.open({ sections } as unknown as BookDoc);
    await el.goTo({ index: 0 });
    const jump = el.goTo({ index: 2 });
    await sleep(100);
    return { el, release, jump };
  };

  it('turns from where a jump lands, asked for while it loads', async () => {
    const { el, release, jump } = await jumpingToLastSection();
    const turn = el.next();
    await sleep(100);
    release();
    await jump;
    await turn;
    await sleep(300);
    expect(at(el)).toEqual([2, 1]);
  });

  it('takes the last turn asked for while a jump loads', async () => {
    const { el, release, jump } = await jumpingToLastSection();
    const back = el.prev();
    await sleep(50);
    const forward = el.next();
    await sleep(50);
    release();
    await jump;
    await back;
    await forward;
    await sleep(300);
    expect(at(el)).toEqual([2, 1]);
  });

  it('goes to the section after the one a turn lands in', async () => {
    const { el, release } = await openOnLastPage();
    const turn = el.next();
    await sleep(100);
    const section = el.nextSection!();
    await sleep(100);
    release();
    await section;
    await turn;
    expect(el.primaryIndex).toBe(2);
  });
});
