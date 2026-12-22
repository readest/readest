import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { FootnoteHandler } from 'foliate-js/footnotes.js';
import type { FoliateView } from '@/types/view';

// The reporter's book (#9052) marks only the first paragraph of each note with
// class="note"; the rest of a long note follows as plain paragraphs.
const NOTES = `
  <p class="note" id="fn_1"><sup><a href="#ft_1">1</a></sup> First note.</p>
  <p class="note" id="fn_2"><sup><a href="#ft_2">2</a></sup> Long note, start.</p>
  <p class="ind">Long note, middle, see <a href="ch6.html#chap6">Chapter 6</a>.</p>
  <p class="ind"><a id="page231"></a>In 1917 the long note ends.</p>
  <p class="note" id="fn_3"><sup><a href="#ft_3">3</a></sup> Third note.</p>
  <p class="note" id="fn_4"><sup><a href="#ft_4">4</a></sup> Fourth note.</p>
  <h2>Notes to Chapter 2</h2>
  <p class="note" id="fn_5"><sup><a href="#ft_5">5</a></sup> Last note.</p>
  <p>Text after the last note.</p>
`;

// Notes set between the paragraphs that cite them.
const TEXT_WITH_NOTES = `
  <p>Text one<sup><a id="ft_1" href="#fn_1">1</a></sup>.</p>
  <p class="note" id="fn_1"><sup><a href="#ft_1">1</a></sup> Note one.</p>
  <p>Text two.</p>
  <p>Text three<sup><a id="ft_2" href="#fn_2">2</a></sup>.</p>
  <p class="note" id="fn_2"><sup><a href="#ft_2">2</a></sup> Note two.</p>
  <p>Text four.</p>
`;

// Notes set before the paragraphs that cite them, as side notes are.
const NOTES_BEFORE_TEXT = `
  <p class="note" id="fn_1"><sup><a href="#ft_1">1</a></sup> Note one.</p>
  <p>Text one<sup><a id="ft_1" href="#fn_1">1</a></sup>.</p>
  <p class="note" id="fn_2"><sup><a href="#ft_2">2</a></sup> Note two.</p>
  <p>Text two<sup><a id="ft_2" href="#fn_2">2</a></sup>.</p>
`;

const CONTAINER_NOTES = `
  <div class="note" id="fn_1"><p><a href="#ft_1">1</a> Note one.</p><p>Its end.</p></div>
  <p>Text between.</p>
  <div class="note" id="fn_2"><p><a href="#ft_2">2</a> Note two.</p></div>
`;

const makeBook = (body: string, css: string) => {
  const content = `<!DOCTYPE html><html><head><title>T</title><style>${css}</style></head><body>${body}</body></html>`;
  const url = URL.createObjectURL(new Blob([content], { type: 'text/html' }));
  const section = {
    id: 'notes.html',
    linear: 'yes',
    size: content.length,
    load: () => url,
    loadContent: () => content,
    unload: () => {},
    resolveHref: (href: string) => (href.startsWith('#') ? `notes.html${href}` : href),
  };
  return {
    dir: 'ltr',
    sections: [section],
    resolveHref: (href: string) => {
      const id = href.split('#')[1]!;
      return { index: 0, anchor: (doc: Document) => doc.getElementById(id) };
    },
  };
};

describe('Footnote popup for a note marked on its first paragraph (#9052, browser)', () => {
  let popup: HTMLElement | undefined;

  beforeAll(async () => {
    await import('foliate-js/view.js');
  });

  afterEach(() => {
    popup?.remove();
    popup = undefined;
  });

  const openNote = async (id: string, body: string, css = '') => {
    const handler = new FootnoteHandler();
    handler.addEventListener('before-render', (e) => {
      popup = (e as CustomEvent<{ view: FoliateView }>).detail.view as unknown as HTMLElement;
      Object.assign(popup.style, { display: 'block', width: '400px', height: '300px' });
      document.body.append(popup);
    });
    const rendered = new Promise<FoliateView>((resolve) =>
      handler.addEventListener('render', (e) =>
        resolve((e as CustomEvent<{ view: FoliateView }>).detail.view),
      ),
    );
    const holder = document.createElement('sup');
    holder.innerHTML = `<a href="#${id}">1</a>`;
    const event = new CustomEvent('link', {
      cancelable: true,
      detail: { a: holder.querySelector('a'), href: `notes.html#${id}` },
    });
    await handler.handle(makeBook(body, css), event);
    return (await rendered).renderer.getContents()[0]!.doc;
  };

  const textOf = (doc: Document) => doc.body.textContent!.replace(/\s+/g, ' ').trim();

  it('shows every paragraph of the note up to the next one', async () => {
    expect(textOf(await openNote('fn_2', NOTES))).toBe(
      '2 Long note, start. Long note, middle, see Chapter 6. In 1917 the long note ends.',
    );
  });

  it('shows a note the book hides in the text as its own paragraph alone', async () => {
    const doc = await openNote('fn_2', NOTES, '.note { display: none }');
    expect(doc.body.innerText.trim()).toBe('2 Long note, start.');
  });

  it('shows a note of one paragraph alone', async () => {
    expect(textOf(await openNote('fn_1', NOTES))).toBe('1 First note.');
    popup?.remove();
    expect(textOf(await openNote('fn_4', NOTES))).toBe('4 Fourth note.');
    popup?.remove();
    expect(textOf(await openNote('fn_5', NOTES))).toBe('5 Last note.');
  });

  it('leaves out the text around a note set between its paragraphs', async () => {
    expect(textOf(await openNote('fn_1', TEXT_WITH_NOTES))).toBe('1 Note one.');
    popup?.remove();
    expect(textOf(await openNote('fn_2', TEXT_WITH_NOTES))).toBe('2 Note two.');
  });

  it('leaves out the text that cites a note set before it', async () => {
    expect(textOf(await openNote('fn_1', NOTES_BEFORE_TEXT))).toBe('1 Note one.');
  });

  it('shows a note container alone', async () => {
    expect(textOf(await openNote('fn_1', CONTAINER_NOTES))).toBe('1 Note one.Its end.');
  });
});
