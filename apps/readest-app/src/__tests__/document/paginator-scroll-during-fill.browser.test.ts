import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Renderer } from '@/types/view';

// In scrolled mode a jump goes on loading the chapters around it once it has
// landed. A scroll made meanwhile is the reader's: it has to stay, and to
// report the reading progress (#9048).

const LAST = 5;
const LINES = 80;
const urls: string[] = [];
let paginator: Renderer;
let relocations: { reason: string; text: string }[];
let heldLoads: number;
let release: () => void;

const container = () => paginator.shadowRoot!.getElementById('container')!;
const chapter = (index: number) =>
  paginator.getContents().find((c) => c.index === index && c.doc.getElementById('p0'));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Six chapters, one of them held back until `release()`
const open = async (vertical: boolean, held: number) => {
  relocations = [];
  heldLoads = 0;
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, { width: '800px', height: '600px', display: 'block' });
  paginator.setAttribute('flow', 'scrolled');
  for (const side of ['top', 'right', 'bottom', 'left'])
    paginator.setAttribute(`margin-${side}`, '0px');
  document.body.append(paginator);
  paginator.addEventListener('relocate', (e) => {
    const { reason, range } = (e as CustomEvent).detail;
    relocations.push({ reason, text: range.toString() });
  });
  const released = new Promise<void>((resolve) => (release = resolve));
  const sections = Array.from({ length: LAST + 1 }, (_, i) => {
    const lines = Array.from({ length: LINES }, (_, n) => `<p id="p${n}">c${i} line ${n}.</p>`);
    const html = `<!doctype html><html><head><style>html,body{margin:0}${vertical ? 'html{writing-mode:vertical-rl}' : ''}p{margin:0;line-height:32px;font-size:16px}</style></head><body>${lines.join('')}</body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    urls.push(url);
    const load = async () => {
      if (i === held) {
        heldLoads++;
        await released;
      }
      return url;
    };
    return { id: `c${i}`, linear: 'yes', size: html.length, load };
  });
  paginator.open({ dir: vertical ? 'rtl' : 'ltr', sections } as unknown as Parameters<
    Renderer['open']
  >[0]);
};

const jump = (index: number, line: number) =>
  paginator.goTo({
    index,
    anchor: (doc: Document) => doc.getElementById(`p${line}`)!,
  } as unknown as Parameters<Renderer['goTo']>[0]);

// How far into the view a line starts
const offset = (index: number, line: number, vertical: boolean) => {
  const el = chapter(index)!.doc.getElementById(`p${line}`)!;
  const frame = el.ownerDocument.defaultView!.frameElement!.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  const view = container().getBoundingClientRect();
  return vertical ? view.right - (frame.left + rect.right) : frame.top + rect.top - view.top;
};
const landed = (index: number, line: number, vertical: boolean) =>
  vi.waitFor(
    () => expect(Math.abs(offset(index, line, vertical)), 'landed').toBeLessThan(32),
    5000,
  );

const scroll = (vertical: boolean) => {
  if (vertical) container().scrollLeft -= 200;
  else container().scrollTop += 200;
};

// Until the strip has been still for longer than a scroll takes to settle
const settle = async () => {
  const state = () =>
    `${container().scrollTop} ${container().scrollLeft} ${container().scrollWidth} ${container().scrollHeight} ${relocations.length}`;
  for (let last = '', still = 0; still < 5; ) {
    await pause(100);
    still = state() === last ? still + 1 : 0;
    last = state();
  }
};
const finishLoading = async (held: number) => {
  release();
  await vi.waitFor(() => expect(chapter(held), 'the held chapter').toBeTruthy(), 5000);
  await settle();
};

beforeAll(async () => {
  await import('foliate-js/paginator.js');
}, 30000);

afterEach(() => {
  release();
  paginator.destroy();
  paginator.remove();
  urls.splice(0).forEach(URL.revokeObjectURL);
});

describe.each([
  ['horizontal', false],
  ['vertical-rl', true],
])('scrolling on while a jump loads chapters (%s)', (_, vertical) => {
  // The chapter after the one jumped to is held back
  const jumpTwice = async (line: number) => {
    await open(vertical, LAST);
    await jump(4, 10);
    await jump(4, line);
  };

  it('keeps the scroll when the next chapter comes in', async () => {
    await jumpTwice(35);
    await landed(4, 35, vertical);
    await settle();
    scroll(vertical);
    await settle();
    const before = offset(4, 35, vertical);
    expect(before, 'scrolled on').toBeLessThan(-150);
    await finishLoading(LAST);
    expect(Math.abs(offset(4, 35, vertical) - before), 'the scroll undone').toBeLessThan(2);
  });

  it('keeps a scroll that has not settled when it comes in', async () => {
    await jumpTwice(35);
    await landed(4, 35, vertical);
    await settle();
    scroll(vertical);
    const before = offset(4, 35, vertical);
    await finishLoading(LAST);
    expect(Math.abs(offset(4, 35, vertical) - before), 'the scroll undone').toBeLessThan(2);
  });

  it('keeps a scroll made while the chapter before loads', async () => {
    await open(vertical, 0);
    await jump(2, 10);
    await settle();
    const jumped = jump(1, 35);
    await landed(1, 35, vertical);
    await vi.waitFor(() => expect(heldLoads, 'loads of the chapter before').toBe(1));
    await settle();
    scroll(vertical);
    await settle();
    const before = offset(1, 35, vertical);
    expect(before, 'scrolled on').toBeLessThan(-150);
    await finishLoading(0);
    await jumped;
    await settle();
    expect(Math.abs(offset(1, 35, vertical) - before), 'the scroll undone').toBeLessThan(2);
    expect(relocations.at(-1)).toMatchObject({ reason: 'scroll' });
    expect(relocations.at(-1)!.text).toMatch(/^c?1 line 4[1-3]\./);
  });

  it.each([
    ['a second jump', true],
    ['a single jump', false],
  ])('reports the progress of a scroll after %s', async (_, twice) => {
    await open(vertical, LAST);
    if (twice) await jump(4, 10);
    await jump(4, 35);
    await landed(4, 35, vertical);
    await settle();
    scroll(vertical);
    await vi.waitFor(() => expect(relocations.at(-1)).toMatchObject({ reason: 'scroll' }), 2000);
    expect(relocations.at(-1)!.text).toMatch(/^c?4 line 4[1-3]\./);
    expect(chapter(LAST), 'the chapter held').toBeFalsy();
  });

  // The last line can't reach the start of the view until there's more after it
  it('finishes a jump to the end of the strip, and takes no scroll of its own for the reader', async () => {
    await jumpTwice(LINES - 1);
    await settle();
    expect(offset(4, LINES - 1, vertical), 'held at the end').toBeGreaterThan(500);
    await finishLoading(LAST);
    await landed(4, LINES - 1, vertical);
    expect(relocations.map((r) => r.reason)).not.toContain('scroll');
  });

  // A run of scroll events is checked more than once, mid-run and at its end
  it('finishes it after scroll events that moved nothing', async () => {
    await jumpTwice(LINES - 1);
    await settle();
    for (let i = 0; i < 15; i++) {
      container().dispatchEvent(new Event('scroll'));
      await pause(100);
    }
    await finishLoading(LAST);
    await landed(4, LINES - 1, vertical);
    expect(relocations.map((r) => r.reason)).not.toContain('scroll');
  });

  it('finishes it when the chapter before comes in meanwhile', async () => {
    await open(vertical, 0);
    await jump(2, 10);
    await settle();
    const last = Math.max(...paginator.getContents().map((c) => c.index!));
    const jumped = jump(last, LINES - 1);
    await settle();
    expect(offset(last, LINES - 1, vertical), 'held at the end').toBeGreaterThan(500);
    await finishLoading(0);
    await jumped;
    await landed(last, LINES - 1, vertical);
  });
});
