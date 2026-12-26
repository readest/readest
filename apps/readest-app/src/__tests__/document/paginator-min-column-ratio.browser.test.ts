import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// A second column used to appear as soon as the page was wider than one, so
// each got only half of the width the reader chose. `min-column-ratio` is the
// part of it a column needs at least (readest#9593).

const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>body { font: 16px/1.5 serif; }</style></head>
  <body>${'<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>'.repeat(200)}</body>
</html>`;

describe('paginator min-column-ratio (browser)', () => {
  let paginator: Renderer | null = null;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(() => {
    paginator?.destroy();
    paginator?.remove();
    paginator = null;
  });

  const open = async (width: number, attributes: Record<string, string>) => {
    paginator?.destroy();
    paginator?.remove();
    const el = document.createElement('foliate-paginator') as Renderer;
    paginator = el;
    Object.assign(el.style, { position: 'absolute', left: '0', top: '0' });
    Object.assign(el.style, { width: `${width}px`, height: '600px' });
    document.body.appendChild(el);
    for (const [name, value] of Object.entries({ 'max-inline-size': '720px', ...attributes }))
      el.setAttribute(name, value);
    const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
    const section = { load: () => src, unload: () => {}, size: html.length };
    const stabilized = new Promise((resolve) =>
      el.addEventListener('stabilized', resolve, { once: true }),
    );
    el.open({ dir: 'ltr', sections: [section] } as unknown as BookDoc);
    await el.goTo({ index: 0, anchor: 0 });
    await stabilized;
    const line = el.getContents()[0]!.doc.querySelector('p')!.getBoundingClientRect();
    return { columns: el.columnCount, line: line.width };
  };

  const ratio = { 'min-column-ratio': `${2 / 3}` };

  it('adds the second column once each gets two thirds of the maximum', async () => {
    expect((await open(721, ratio)).columns).toBe(1);
    expect((await open(959, ratio)).columns).toBe(1);
    expect((await open(960, ratio)).columns).toBe(2);
  });

  it('keeps the one column at the maximum until then', async () => {
    const one = await open(950, { 'max-column-count': '1' });
    expect(one.line).toBeLessThanOrEqual(720);
    expect(await open(950, ratio)).toEqual(one);
  });

  it('leaves a page no wider than the maximum as it was', async () => {
    for (const width of [600, 720]) expect(await open(width, ratio)).toEqual(await open(width, {}));
  });

  it('leaves three columns as they were: they never got less', async () => {
    const three = { 'max-column-count': '3' };
    for (const width of [1440, 1441, 1500]) {
      const before = await open(width, three);
      expect(await open(width, { ...three, ...ratio })).toEqual(before);
    }
  });

  it('changes nothing without the attribute', async () => {
    expect((await open(720, {})).columns).toBe(1);
    expect((await open(721, {})).columns).toBe(2);
  });
});
