import { renderHook, type RenderHookResult } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { ViewSettings } from '@/types/book';
import type { FileSystem } from '@/types/system';
import type { FoliateView, Renderer } from '@/types/view';
import { getDefaultViewSettings } from '@/services/settingsService';
import { useReaderStore } from '@/store/readerStore';

// readest#8300: in scrolled mode, a translation drawn after a jump grew the
// paragraph before the target and pushed the target down the strip. Paginated
// mode re-anchors when a section resizes; scrolled mode doesn't.

// Translations wait until the test lets them through, and run longer than
// their paragraph, as most do.
let release: () => void = () => {};
let released = new Promise<void>((resolve) => (release = resolve));
let gate = (_text: string) => released;
vi.mock('@/hooks/useTranslator', () => ({
  useTranslator: () => ({
    translate: async (texts: string[]) => {
      await Promise.all(texts.map((text) => gate(text)));
      return texts.map((text) => `Traduction : ${text} `.repeat(3));
    },
  }),
}));

import { useTextTranslation } from '@/app/reader/hooks/useTextTranslation';

let paginator: Renderer;
let view: HTMLElement;
const urls: string[] = [];
const container = () => paginator.shadowRoot!.getElementById('container')!;

const layouts = [
  { name: 'horizontal', dir: 'ltr', css: '', vertical: false },
  { name: 'vertical', dir: 'rtl', css: 'html{writing-mode:vertical-rl}', vertical: true },
];
let layout = layouts[0]!;

// The reader's translation styles (getTranslationStyles).
const TRANSLATION_CSS =
  '.translation-source-hidden,.translation-target.hidden{display:none!important}.translation-target-block{display:block!important;margin:0.5em 0!important}';

const open = async (lastChapter?: Promise<void>) => {
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, {
    width: '800px',
    height: '600px',
    position: 'absolute',
    top: '0',
    left: '0',
  });
  for (const side of ['top', 'right', 'bottom', 'left'])
    paginator.setAttribute(`margin-${side}`, '16px');
  paginator.setAttribute('flow', 'scrolled');
  view = Object.assign(document.createElement('div'), { renderer: paginator });
  view.append(paginator);
  document.body.append(view);
  // Laid out as books are, a line each: the space between the paragraphs
  // is text too, with no box.
  const lines = Array.from(
    { length: 60 },
    (_, n) => `<p>${n + 1}. An unexpected serendipity in the long chapter text.</p>`,
  ).join('\n');
  const sections = [0, 1, 2, 3, 4, 5].map((i) => {
    const html = `<!doctype html><html><head><style>${layout.css}html,body{margin:0}p{margin:0;font-size:16px}${TRANSLATION_CSS}</style></head><body>\n<h1>Chapter ${i}</h1>\n${lines}\n<p id="mid">The line the reader jumped to.</p>\n${lines}\n<p id="end">The last line of the chapter.</p>\n</body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    urls.push(url);
    const load = async () => {
      if (i === 5) await lastChapter;
      return url;
    };
    return { id: `chapter-${i}`, linear: 'yes', size: html.length, load };
  });
  paginator.open({ dir: layout.dir, sections } as unknown as Parameters<Renderer['open']>[0]);
  await paginator.goTo({ index: 0, anchor: 0 });
};

// A translation changes the size of the section. Give the paginator and
// keepScrolledPosition a paint to take that size and restore the position.
const afterPaint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

const waitForTranslation = async (paragraph: Element) => {
  await vi.waitFor(() => expect(paragraph.querySelector('.translation-target')).not.toBeNull(), {
    timeout: 10000,
  });
  await afterPaint();
};

const jumpTo = async (index: number, id: string) => {
  const anchor = (doc: Document) => doc.getElementById(id)!;
  await paginator.goTo({ index, anchor } as unknown as Parameters<Renderer['goTo']>[0]);
  expect(container().style.opacity).not.toBe('0');
  return paginator
    .getContents()
    .find((c) => c.index === index)!
    .doc.getElementById(id)!;
};
const jumpToMid = (index: number) => jumpTo(index, 'mid');

// How far into the view, along the reading direction, `el` starts.
const distanceIntoView = (el: Element) => {
  const frame = el.ownerDocument.defaultView!.frameElement!.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  const strip = container().getBoundingClientRect();
  return layout.vertical
    ? strip.right - (frame.left + rect.right)
    : frame.top + rect.top - strip.top;
};
// How far into its section, along the reading direction, `el` starts.
const distanceIntoSection = (el: Element) => {
  const rect = el.getBoundingClientRect();
  const section = el.ownerDocument.documentElement.getBoundingClientRect();
  return layout.vertical ? section.right - rect.right : rect.top - section.top;
};

// Translate what is in view, as the reader does once a section loads. Returns
// how to change the settings after, as the reader's menus do.
const translate = (showTranslateSource: boolean) => {
  const settings = {
    ...getDefaultViewSettings({
      fs: {} as FileSystem,
      isMobile: false,
      isEink: false,
      isAppDataSandbox: false,
    }),
    translationEnabled: true,
    translateTargetLang: 'fr',
    showTranslateSource,
  };
  const spy = vi.spyOn(useReaderStore.getState(), 'getViewSettings').mockReturnValue(settings);
  const rendered = renderHook(() => useTextTranslation('book', view as unknown as FoliateView));
  hook = rendered;
  view.dispatchEvent(new Event('load'));
  return (change: Partial<ViewSettings>) => {
    spy.mockReturnValue({ ...settings, ...change });
    rendered.rerender();
  };
};

let hook: RenderHookResult<void, unknown> | undefined;

beforeAll(async () => {
  // Translation draws what is on screen: show the whole strip.
  await page.viewport(1000, 800);
  await import('foliate-js/paginator.js');
});
afterEach(() => {
  hook?.unmount();
  hook = undefined;
  vi.restoreAllMocks();
  released = new Promise<void>((resolve) => (release = resolve));
  gate = () => released;
  paginator?.destroy();
  view?.remove();
  urls.splice(0).forEach(URL.revokeObjectURL);
});

describe.each(layouts)('Inline translation in a scrolled $name strip', (l) => {
  it.each([
    { source: 'the original shown', show: true },
    { source: 'the translation only', show: false },
  ])('drawn after a jump with $source, keeps the target in view', async ({ show }) => {
    layout = l;
    await open();
    const mid = await jumpToMid(3);
    const intoSection = distanceIntoSection(mid);
    const before = distanceIntoView(mid);
    expect(before, 'target distance into the view after the jump').toBeLessThan(32);

    const request = vi.fn(() => released);
    gate = request;
    translate(show);
    await vi.waitFor(() => expect(request).toHaveBeenCalled(), { timeout: 10000 });
    release();
    await waitForTranslation(mid.previousElementSibling!);

    const translated = mid.ownerDocument.querySelectorAll('.translation-target');
    expect(translated.length, 'paragraphs translated').toBeGreaterThan(5);
    expect(mid.previousElementSibling!.querySelector('.translation-target')).not.toBeNull();
    // The translation before the target moved it along its section.
    expect(distanceIntoSection(mid) - intoSection).toBeGreaterThan(10);
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved in the view').toBeLessThan(2);
  });

  // Translations arrive in batches. Once the target shows its translation, no
  // original text is shown at the start of the view to hold, and after the
  // chapter's last one no text at all.
  it.each([
    { target: 'a paragraph', id: 'mid' },
    { target: "the chapter's last paragraph", id: 'end' },
  ])('drawn with the translation only, the one before $target last, keeps it in view', async ({
    id,
  }) => {
    layout = l;
    // Jump again as the next chapter loads. At the last paragraph the
    // paginator needs one more chapter to fill the strip ahead of it.
    let finishLoad = () => {};
    const lastChapter = new Promise<void>((resolve) => (finishLoad = resolve));
    await open(id === 'end' ? lastChapter : undefined);
    const nextChapter = new Promise<void>((resolve) => {
      paginator.addEventListener('load', (event) => {
        if ((event as CustomEvent).detail.index === 4) resolve();
      });
    });
    await jumpToMid(3);
    await nextChapter;
    const mid = await jumpTo(3, id);
    const previous = mid.previousElementSibling!;
    const before = distanceIntoView(mid);
    expect(before, 'target distance into the view after the jump').toBeLessThan(32);
    let releaseLast = () => {};
    const last = new Promise<void>((resolve) => (releaseLast = resolve));
    gate = (text) => (text.startsWith('60.') ? last : Promise.resolve());

    translate(false);
    await waitForTranslation(mid);
    expect(previous.querySelector('.translation-target'), 'one before translated').toBeNull();
    const intoSection = distanceIntoSection(mid);
    releaseLast();
    await waitForTranslation(previous);
    // Check now too: at the last paragraph, the paginator goes back to the
    // jump's anchor once the strip is filled, which would hide a move.
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved as drawn').toBeLessThan(2);

    if (id === 'end') {
      // Let the 250 ms scroll handler run before the load finishes. It
      // must not replace the jump's anchor with the translated text.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const filled = new Promise((resolve) =>
        paginator.addEventListener('stabilized', resolve, { once: true }),
      );
      finishLoad();
      await filled;
      await afterPaint();
    }
    expect(distanceIntoSection(mid) - intoSection).toBeGreaterThan(10);
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved in the view').toBeLessThan(2);
  });

  it('turned off and on with the original shown, keeps the target in view', async () => {
    layout = l;
    await open();
    const mid = await jumpToMid(3);
    const set = translate(true);
    release();
    await waitForTranslation(mid.previousElementSibling!);
    const before = distanceIntoView(mid);
    const previous = mid.previousElementSibling!.querySelector('.translation-target')!;

    set({ translationEnabled: false });
    await afterPaint();
    expect(previous.classList.contains('hidden'), 'translation before hidden').toBe(true);
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved when off').toBeLessThan(2);

    set({ translationEnabled: true });
    await afterPaint();
    expect(previous.classList.contains('hidden'), 'translation before hidden').toBe(false);
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved when on').toBeLessThan(2);
  });

  it('turned off with the translation only, shows the original again', async () => {
    layout = l;
    await open();
    const mid = await jumpToMid(3);
    const set = translate(false);
    release();
    await waitForTranslation(mid.previousElementSibling!);
    const previous = mid.previousElementSibling!;
    const target = previous.querySelector('.translation-target')!;
    expect(previous.querySelector('.translation-source-hidden'), 'original hidden').not.toBeNull();

    set({ translationEnabled: false });
    await afterPaint();
    expect(target.classList.contains('hidden'), 'translation hidden').toBe(true);
    expect(previous.querySelector('.translation-source-hidden'), 'original shown').toBeNull();
    expect(previous.getBoundingClientRect().height, 'paragraph has height').toBeGreaterThan(0);

    set({ translationEnabled: true });
    await afterPaint();
    expect(target.classList.contains('hidden'), 'translation shown').toBe(false);
    expect(
      previous.querySelector('.translation-source-hidden'),
      'original hidden again',
    ).not.toBeNull();
  });

  // Another language removes every translation, then draws the new ones.
  it('drawn again in another language, keeps the target in view', async () => {
    layout = l;
    await open();
    const mid = await jumpToMid(3);
    const set = translate(true);
    release();
    await waitForTranslation(mid.previousElementSibling!);
    const before = distanceIntoView(mid);
    released = new Promise<void>((resolve) => (release = resolve));

    set({ translateTargetLang: 'de' });
    await afterPaint();
    const translations = () => mid.ownerDocument.querySelectorAll('.translation-target').length;
    expect(translations(), 'translations left').toBe(0);
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved when removed').toBeLessThan(2);

    release();
    await waitForTranslation(mid.previousElementSibling!);
    expect(translations(), 'paragraphs translated').toBeGreaterThan(5);
    expect(Math.abs(distanceIntoView(mid) - before), 'target moved when drawn').toBeLessThan(2);
  });
});
