import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PageCurlRenderer } from '@/utils/pageCurl';

// The two-sided Page Curl in one-page mode (readest#10040): the leaf that
// turns has the old page on its front and the new one on its back, it uncovers
// the page facing the new one, and the view then pans to the new page. Every
// page is two-tone across its width, so a mirrored page shows, over a white
// margin at the top, whose colour stands in for blank paper.

const W = 200;
const H = 300;
type Rgb = [number, number, number];
const WHITE: Rgb = [250, 250, 250];
const PAGES = {
  current: [
    [200, 0, 0],
    [120, 0, 0],
  ],
  destination: [
    [0, 200, 0],
    [0, 120, 0],
  ],
  facing: [
    [0, 0, 200],
    [0, 0, 120],
  ],
} satisfies Record<string, [Rgb, Rgb]>;

const page = ([left, right]: [Rgb, Rgb]) => {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = `rgb(${left})`;
  ctx.fillRect(0, 0, W / 2, H);
  ctx.fillStyle = `rgb(${right})`;
  ctx.fillRect(W / 2, 0, W / 2, H);
  ctx.fillStyle = `rgb(${WHITE})`;
  ctx.fillRect(0, 0, W, 20);
  return canvas;
};

describe('PageCurlRenderer two-sided leaf (browser)', () => {
  let renderer: PageCurlRenderer;
  let host: HTMLDivElement;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    renderer = new PageCurlRenderer();
    renderer.attach(host, W, H, 1);
    renderer.setTexture(page(PAGES.current));
  });

  afterEach(() => {
    renderer.dispose();
    host.remove();
  });

  const at = (x: number, y = 200) => renderer.readPixel(x, y);
  const expectPage = (colors: [Rgb, Rgb]) => {
    expect(at(10)).toEqual([...colors[0], 255]);
    expect(at(W - 10)).toEqual([...colors[1], 255]);
    expect(at(W - 10, 10)).toEqual([...WHITE, 255]);
  };
  const { current, destination, facing } = PAGES;

  for (const forward of [true, false]) {
    for (const rtl of [false, true]) {
      // The side the leaf is lifted from: the outer edge going on, the spine going back.
      const lifted = forward !== rtl ? W - 10 : 10;
      const label = `${forward ? 'forward' : 'backward'}, ${rtl ? 'right to left' : 'left to right'}`;

      it(`turns to the page on the back of the leaf (${label})`, () => {
        renderer.setSpread('leaf', forward, page(destination), page(facing));
        const grab = { x: 1, y: 0.5 };
        renderer.render(0, grab, rtl);
        expectPage(current);

        // The leaf has lifted off the page facing the one it turns to.
        renderer.render(0.3, grab, rtl);
        const [r, g, b] = at(lifted);
        expect(Math.max(r, g)).toBe(0);
        expect(b).toBeGreaterThan(100);

        // Going on, the new page is on its back, which shows as it leaves the
        // view. Going back, it is on its front, which the view pans to.
        renderer.render(forward ? 0.5 : 0.8, grab, rtl);
        const line = Array.from({ length: W }, (_, x) => at(x));
        expect(line.some(([, green]) => green > 100)).toBe(true);
        expect(line.every(([, , , alpha]) => alpha === 255)).toBe(true);

        renderer.render(1, grab, rtl);
        expectPage(destination);
      });

      it(`turns a leaf onto or off the page in view (${label})`, () => {
        renderer.setSpread('stop', forward, page(destination), null);
        const grab = { x: 1, y: 0.5 };
        renderer.render(0, grab, rtl);
        expectPage(current);
        renderer.render(0.6, grab, rtl);
        const line = Array.from({ length: W }, (_, x) => at(x));
        // Both pages show, and nothing of a blank one.
        expect(line.some(([red, green]) => red > 100 && green < 60)).toBe(true);
        expect(line.some(([red, green]) => green > 100 && red < 60)).toBe(true);
        expect(line.every(([, , blue]) => blue < 130)).toBe(true);
        renderer.render(1, grab, rtl);
        expectPage(destination);
      });
    }
  }

  it('uncovers blank paper where the new page faces none', () => {
    renderer.setSpread('leaf', true, page(destination), null);
    renderer.render(0.3, { x: 1, y: 0.5 }, false);
    expect(at(W - 10)).toEqual([...WHITE, 255]);
  });

  it('curls one-sided again once the next page is captured', () => {
    renderer.setSpread('leaf', true, page(destination), page(facing));
    renderer.render(1, { x: 1, y: 0.5 }, false);
    renderer.setTexture(page(current));
    renderer.render(0.3, { x: 1, y: 0.5 }, false);
    // The live page shows through where the sheet has lifted.
    expect(at(W - 10)[3]).toBe(0);
  });

  it('moves the edge of the leaf as far as the finger', () => {
    renderer.setSpread('leaf', true, page(destination), page(facing));
    for (const distance of [0.2, 0.5, 0.8]) {
      const { progress, grabY } = renderer.follow(distance, 0.5, 200 / H);
      renderer.render(progress, { x: 1, y: grabY }, false);
      const line = Array.from({ length: W }, (_, x) => at(x));
      const edge = line.findIndex(([, green, blue]) => green > 60 || blue > 60);
      expect(Math.abs((W - edge) / W - distance), `finger ${distance}`).toBeLessThan(0.02);
    }
  });
});
