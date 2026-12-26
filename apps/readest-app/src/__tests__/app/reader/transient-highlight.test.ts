import { afterEach, describe, expect, it, vi } from 'vitest';
import { Overlayer } from 'foliate-js/overlayer.js';

import { showTransientHighlight } from '@/app/reader/utils/transientHighlight';

const offEink = { isEink: false, isColorEink: false };

afterEach(() => {
  vi.useRealTimers();
});

describe('showTransientHighlight', () => {
  it('highlights the clicked sentence and clears it after four seconds', async () => {
    vi.useFakeTimers();
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<p>Before. Professor\nQuirrell! After.</p>';
    const text = doc.querySelector('p')!.firstChild!;
    const range = doc.createRange();
    range.setStart(text, 18);
    range.setEnd(text, 26);
    const overlayer = { add: vi.fn(), remove: vi.fn() };

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => range })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'epubcfi(/6/2!/4/2:1)',
      offEink,
    );

    expect(overlayer.add).toHaveBeenCalledWith(
      'transient-highlight',
      expect.any(Range),
      Overlayer.highlight,
      { color: '#808080' },
    );
    expect(overlayer.add.mock.calls[0]?.[1].toString()).toBe('Professor\nQuirrell!');

    await vi.advanceTimersByTimeAsync(4000);
    expect(overlayer.remove).toHaveBeenCalledWith('transient-highlight');
  });

  it('highlights the sentence of a PDF line whose words are in wrappers of their own', async () => {
    vi.useFakeTimers();
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML =
      '<span><foliate-word cfi-skip>Before. </foliate-word>' +
      '<foliate-word cfi-skip>Professor </foliate-word>' +
      '<foliate-word cfi-skip>Quirrell! </foliate-word></span>';
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelector('foliate-word:last-child')!.firstChild!);
    const overlayer = { add: vi.fn(), remove: vi.fn() };

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => range })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'epubcfi(/6/2!/4/2:1)',
      offEink,
    );

    expect(overlayer.add.mock.calls[0]?.[1].toString()).toBe('Professor Quirrell!');
  });

  it('highlights the footnote block when the href anchor resolves to an element', async () => {
    vi.useFakeTimers();
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<p id="fn1">1. The footnote text.</p>';
    const overlayer = { add: vi.fn(), remove: vi.fn() };

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => doc.getElementById('fn1') })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'chapter.xhtml#fn1',
      offEink,
    );

    expect(overlayer.add).toHaveBeenCalledWith(
      'transient-highlight',
      expect.any(Range),
      Overlayer.highlight,
      { color: '#808080' },
    );
    expect(overlayer.add.mock.calls[0]?.[1].toString()).toBe('1. The footnote text.');

    await vi.advanceTimersByTimeAsync(4000);
    expect(overlayer.remove).toHaveBeenCalledWith('transient-highlight');
  });

  // B&W e-ink draws the overlay as an inversion mask at full opacity, which
  // turns a gray fill, page and ink alike, into mid-gray over the target.
  it("flashes in the inversion mask on the book's B&W e-ink", async () => {
    const flash = async (viewSettings: { isEink: boolean; isColorEink: boolean } | null) => {
      const doc = document.implementation.createHTMLDocument();
      doc.body.innerHTML = '<p id="fn1">1. The footnote text.</p>';
      const overlayer = { add: vi.fn(), remove: vi.fn() };
      await showTransientHighlight(
        {
          resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => doc.getElementById('fn1') })),
          renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
        } as never,
        'chapter.xhtml#fn1',
        viewSettings,
      );
      return overlayer.add.mock.calls[0]?.[3].color;
    };
    expect(await flash({ isEink: true, isColorEink: false })).toBe('#ffffff');
    expect(await flash({ isEink: true, isColorEink: true })).toBe('#808080');
    expect(await flash({ isEink: false, isColorEink: false })).toBe('#808080');
    // The book was closed while it opened.
    expect(await flash(null)).toBe('#808080');
  });

  it('highlights the enclosing block when the anchor is an inline marker', async () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<p><a id="fn2"></a>Second footnote.</p>';
    const overlayer = { add: vi.fn(), remove: vi.fn() };

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => doc.getElementById('fn2') })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'chapter.xhtml#fn2',
      offEink,
    );

    expect(overlayer.add.mock.calls[0]?.[1].toString()).toBe('Second footnote.');
  });

  it('falls back to the parent when the anchor element has no text', async () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML =
      '<table><tbody><tr><td><a id="fn3"></a>Note in a cell.</td></tr></tbody></table>';
    const overlayer = { add: vi.fn(), remove: vi.fn() };

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => doc.getElementById('fn3') })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'chapter.xhtml#fn3',
      offEink,
    );

    expect(overlayer.add.mock.calls[0]?.[1].toString()).toBe('Note in a cell.');
  });

  // Books converted from MOBI mark every link target with an empty <p> straight
  // under <body>; widening to the parent painted the whole multi-megabyte
  // section and froze the reader.
  it('highlights the next block instead of the whole body for an empty top-level marker', async () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML =
      '<p>Previous entry.</p><p><span id="filepos1"></span></p><h3>rapha</h3><p>Definition.</p>';
    const overlayer = { add: vi.fn(), remove: vi.fn() };

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({
          index: 0,
          anchor: () => doc.getElementById('filepos1'),
        })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'text.html#filepos1',
      offEink,
    );

    expect(overlayer.add.mock.calls[0]?.[1].toString()).toBe('rapha');
  });

  it('does nothing for an empty top-level marker with no text after it', async () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<p>Previous entry.</p><p><span id="end"></span></p>';
    const overlayer = { add: vi.fn(), remove: vi.fn() };

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => doc.getElementById('end') })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'text.html#end',
      offEink,
    );

    expect(overlayer.add).not.toHaveBeenCalled();
  });

  it('does nothing for section-only hrefs with no anchor element', async () => {
    const doc = document.implementation.createHTMLDocument();
    const overlayer = { add: vi.fn(), remove: vi.fn() };

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => 0 })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'chapter.xhtml',
      offEink,
    );

    expect(overlayer.add).not.toHaveBeenCalled();
  });

  it('passes vertical: true when the target element uses vertical-rl writing mode', async () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<p id="v1" style="writing-mode: vertical-rl;">Vertical sentence.</p>';
    const overlayer = { add: vi.fn(), remove: vi.fn() };
    const origGetComputedStyle = window.getComputedStyle.bind(window);
    const fakeWindow = {
      getComputedStyle: vi.fn((el: Element) => ({
        ...origGetComputedStyle(el),
        writingMode: 'vertical-rl',
      })),
    };
    Object.defineProperty(doc, 'defaultView', { value: fakeWindow, configurable: true });

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => doc.getElementById('v1') })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'chapter.xhtml#v1',
      offEink,
    );

    expect(overlayer.add).toHaveBeenCalledWith(
      'transient-highlight',
      expect.any(Object),
      expect.any(Function),
      { color: '#808080', vertical: true },
    );
  });

  it('falls back to viewSettings.vertical when computed writingMode is unavailable', async () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<p id="v2">Vertical fallback.</p>';
    const overlayer = { add: vi.fn(), remove: vi.fn() };

    await showTransientHighlight(
      {
        resolveNavigation: vi.fn(() => ({ index: 0, anchor: () => doc.getElementById('v2') })),
        renderer: { getContents: () => [{ index: 0, doc, overlayer }] },
      } as never,
      'chapter.xhtml#v2',
      { isEink: false, isColorEink: false, vertical: true },
    );

    expect(overlayer.add).toHaveBeenCalledWith(
      'transient-highlight',
      expect.any(Object),
      expect.any(Function),
      { color: '#808080', vertical: true },
    );
  });
});
