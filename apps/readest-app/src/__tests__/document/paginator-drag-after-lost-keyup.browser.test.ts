import { afterEach, beforeAll, expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

let paginator: Renderer | null = null;

beforeAll(async () => {
  await import('foliate-js/paginator.js');
}, 30000);

afterEach(() => {
  paginator?.destroy();
  paginator?.remove();
  paginator = null;
});

const open = async () => {
  const el = document.createElement('foliate-paginator') as Renderer;
  paginator = el;
  Object.assign(el.style, { width: '600px', height: '400px', display: 'block' });
  document.body.append(el);
  const pages = Array.from(
    { length: 5 },
    (_, i) => `<p${i ? ' style="break-before: column"' : ''}>Page ${i}</p>`,
  );
  const html = `<!doctype html><html><body>${pages.join('')}</body></html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  el.open({
    sections: [{ load: () => src, unload: () => {}, size: html.length }],
  } as unknown as BookDoc);
  await el.goTo({ index: 0, anchor: 0 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const { doc } = el.getContents()[0]!;
  const words = [...doc.querySelectorAll('p')].map((p) => p.firstChild!);
  const press = (type: string) => doc.dispatchEvent(new PointerEvent(type, { bubbles: true }));
  const key = (type: string) => doc.dispatchEvent(new KeyboardEvent(type, { key: 'Shift' }));
  // Extends the selection to a page, and tells how far the view went with it
  const select = async (page: number) => {
    const start = el.containerPosition;
    doc.getSelection()!.setBaseAndExtent(words[0]!, 0, words[page]!, 4);
    await new Promise((resolve) => setTimeout(resolve, 400));
    return Math.abs(el.containerPosition - start);
  };
  return { press, key, select };
};

// readest/readest#10068: Alt+Tab, or a shortcut of the system, takes the keyup away.
// Every drag after it was followed as if the keys moved the selection, a page for each
// column the pointer reached, to the end of the chapter.
it('stays on the page when a drag selects past it after a lost keyup', async () => {
  const { press, key, select } = await open();
  key('keydown');
  press('pointerdown');
  expect(await select(2)).toBe(0);
  // The host can still move the selection's end once the button is up
  press('pointerup');
  expect(await select(3)).toBe(0);
});

it('stays on the page when a drag selects past it with a key held', async () => {
  const { press, key, select } = await open();
  key('keydown');
  press('pointerdown');
  key('keydown'); // a held key repeats
  expect(await select(2)).toBe(0);
});

it('still follows a selection the keys extend, also after a drag', async () => {
  const { press, key, select } = await open();
  press('pointerdown');
  press('pointercancel');
  key('keydown');
  expect(await select(2)).toBeGreaterThan(500);
});
