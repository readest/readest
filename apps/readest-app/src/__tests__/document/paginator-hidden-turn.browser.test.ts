import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// A hidden page (an Android app in the background, the screen off) runs no
// animation frames, while Read Aloud still turns the reader to each next
// chapter (#8678). A turn into a section preloaded while hidden must finish
// there, not wait for a frame that comes only once the reader is shown again.

const makeSection = (body: string) => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>body { font: 16px/1.5 serif; }</style></head>
  <body>${body}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

describe('paginator turns while the page is hidden (browser)', () => {
  const requestFrame = window.requestAnimationFrame;
  const queued: FrameRequestCallback[] = [];
  let paginator: Renderer | null = null;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  // As a hidden page: `document.hidden`, and frames that never come
  const hide = () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    window.requestAnimationFrame = (callback) => {
      queued.push(callback);
      return 0;
    };
  };

  afterEach(() => {
    Reflect.deleteProperty(document, 'hidden');
    window.requestAnimationFrame = requestFrame;
    queued.splice(0).forEach((callback) => requestFrame(callback));
    paginator?.destroy();
    paginator?.remove();
    paginator = null;
  });

  it('turns into each next section', async () => {
    const sections = Array.from({ length: 12 }, (_, i) => makeSection(`<p>Section ${i}</p>`));
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, { width: '800px', height: '600px', display: 'block' });
    document.body.append(el);
    paginator = el;
    el.open({ sections } as unknown as BookDoc);
    await el.goTo({ index: 0 });
    await new Promise((r) => setTimeout(r, 300));

    hide();
    const stalled: number[] = [];
    for (let index = 1; index < sections.length; index++) {
      const turned = await Promise.race([
        el.goTo({ index }).then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), 1000)),
      ]);
      if (!turned) {
        stalled.push(index);
        break;
      }
    }
    expect(stalled, 'turns still waiting for a frame').toEqual([]);
    expect(el.primaryIndex).toBe(sections.length - 1);
  });
});
