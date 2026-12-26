// A page fitted to the height is read across (#9246): it opens at the edge the
// reader enters from, so a right-to-left comic starts at its top right corner.
import { afterEach, describe, expect, it } from 'vitest';
import 'foliate-js/fixed-layout.js';

type Fxl = HTMLElement & {
  open(book: unknown): void;
  goTo(target: { index: number }): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  beginPageTurn(forward: boolean): Promise<boolean>;
  endPageTurn(commit: boolean, duration?: number): Promise<boolean>;
  primaryIndex: number;
  panX: number | null;
};

let renderer: Fxl;
afterEach(() => renderer?.remove());

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
const mount = async ({
  dir = 'ltr',
  spread = 'none',
  zoom = 'fit-height',
  slow = -1,
  lock = false,
} = {}) => {
  renderer = document.createElement('foliate-fxl') as Fxl;
  Object.assign(renderer.style, { width: '400px', height: '800px' });
  renderer.setAttribute('zoom', zoom);
  renderer.toggleAttribute('lock-pan-x', lock);
  document.body.append(renderer);
  renderer.open({
    dir,
    rendition: { viewport: { width: 600, height: 900 }, spread },
    sections: Array.from({ length: 6 }, (_, index) => ({
      load: async () => {
        if (index === slow) await new Promise((resolve) => setTimeout(resolve, 300));
        return {
          src: 'srcdoc',
          data: '<!doctype html><html><body style="margin:0">Page</body></html>',
        };
      },
    })),
  });
  await renderer.goTo({ index: 2 });
  return renderer;
};
const place = (r: Fxl) =>
  `${r.primaryIndex} ${r.panX === 0 ? 'left' : r.panX === 1 ? 'right' : r.panX}`;

describe('Fit Height (#9246)', () => {
  describe.each([
    ['ltr', 'left', 'right'],
    ['rtl', 'right', 'left'],
  ])('in a %s book', (dir, start, end) => {
    it('opens a page at its reading corner, and at its end after a turn back', async () => {
      const r = await mount({ dir });
      expect(place(r)).toBe(`2 ${start}`);
      await r.next();
      expect(place(r)).toBe(`3 ${start}`);
      await r.prev();
      expect(place(r)).toBe(`2 ${end}`);
      await r.next();
      expect(place(r)).toBe(`3 ${start}`);
      await r.prev();
      await r.goTo({ index: 0 });
      expect(place(r)).toBe(`0 ${start}`);
    });

    it('does the same for each page of a spread shown one at a time', async () => {
      const r = await mount({ dir, spread: 'auto' });
      const read = [place(r)];
      for (let i = 0; i < 2; i++) await r.next().then(() => read.push(place(r)));
      for (let i = 0; i < 2; i++) await r.prev().then(() => read.push(place(r)));
      expect(read).toEqual([`2 ${start}`, `3 ${start}`, `4 ${start}`, `3 ${end}`, `2 ${end}`]);
      await r.goTo({ index: 1 });
      expect(place(r)).toBe(`1 ${start}`);
    });

    it('slides a page in the way it lands', async () => {
      const r = await mount({ dir });
      for (const [forward, edge] of [
        [true, start],
        [false, end],
      ] as const) {
        expect(await r.beginPageTurn(forward)).toBe(true);
        const page = r.shadowRoot!.querySelector<HTMLElement>('[data-page-turn-view=incoming]')!;
        const overflow = page.offsetWidth - r.clientWidth;
        expect(overflow).toBeGreaterThan(100);
        expect(page.offsetLeft).toBeCloseTo(edge === 'left' ? 0 : -overflow, 0);
        await r.endPageTurn(true, 0);
        expect(place(r)).toBe(`${forward ? 3 : 2} ${edge}`);
      }
    });
  });

  it('stays where the page was panned when the view changes size or zoom', async () => {
    const r = await mount();
    r.panX = 0.75;
    r.style.height = '700px';
    await settle();
    expect(r.panX).toBeCloseTo(0.75, 1);
    r.setAttribute('scale-factor', '150');
    expect(r.panX).toBeCloseTo(0.75, 1);
  });

  it('opens a page at its corner when the view changes size while the page loads', async () => {
    const r = await mount({ slow: 5 });
    r.panX = 0.75;
    const turned = r.goTo({ index: 5 });
    await settle();
    r.style.height = '700px';
    await turned;
    expect(place(r)).toBe('5 left');
  });

  it('keeps a locked pan across page turns', async () => {
    const r = await mount();
    r.panX = 0.5;
    r.setAttribute('lock-pan-x', '');
    await r.next();
    expect(r.panX).toBeCloseTo(0.5, 1);
  });

  it('opens at the reading corner when the pan was locked before the first page', async () => {
    const r = await mount({ dir: 'rtl', lock: true });
    expect(place(r)).toBe('2 right');
    r.panX = 0.5;
    await r.next();
    expect(r.panX).toBeCloseTo(0.5, 1);
  });

  it('leaves a page zoomed in under Fit Page centered', async () => {
    const r = await mount({ dir: 'rtl', zoom: 'fit-page' });
    r.setAttribute('scale-factor', '200');
    await r.next();
    expect(r.panX).toBeCloseTo(0.5, 1);
  });
});
