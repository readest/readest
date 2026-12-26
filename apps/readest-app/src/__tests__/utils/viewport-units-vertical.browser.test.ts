import { afterEach, describe, expect, it } from 'vitest';

import { applyViewportUnits, transformStylesheet } from '@/utils/style';

// In a vertical section a percentage padding resolves against the page height
// after the reader's top and bottom margins (the paginator's
// `--available-height`), so vh follows the same basis there (#8734). The basis
// is the section's own: the book-level vertical flag is still false while the
// first section of a newly opened book loads, and a vertical book can hold
// horizontal sections.
const VIEW_WIDTH = 1200;
const VIEW_HEIGHT = 800;
const CSS = '.note { height: 17vh; width: 10px; }';

const iframes: HTMLIFrameElement[] = [];
afterEach(() => {
  iframes.splice(0).forEach((iframe) => iframe.remove());
});

const renderSection = (bookVertical: boolean, sectionVertical: boolean) => {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  iframes.push(iframe);
  const doc = iframe.contentDocument!;
  const style = doc.createElement('style');
  style.textContent = transformStylesheet(CSS, VIEW_WIDTH, VIEW_HEIGHT, bookVertical);
  doc.head.appendChild(style);
  doc.body.innerHTML = '<div class="note"></div>';
  // What the paginator publishes for a 144px top margin.
  doc.documentElement.style.setProperty('--available-height', '560');
  applyViewportUnits(doc, VIEW_WIDTH, VIEW_HEIGHT, sectionVertical);
  const note = doc.querySelector<HTMLElement>('.note')!;
  return { doc, noteHeight: () => note.getBoundingClientRect().height };
};

describe('vh in vertical sections', () => {
  it('sizes vh from the margin-free page height before the book is known to be vertical', () => {
    const { doc, noteHeight } = renderSection(false, true);
    expect(noteHeight()).toBeCloseTo(0.17 * 560, 1);
    // A margin change relays out the page; vh follows without a reload.
    doc.documentElement.style.setProperty('--available-height', '746');
    expect(noteHeight()).toBeCloseTo(0.17 * 746, 1);
  });

  it('keeps the reading-view basis for a horizontal section of a vertical book', () => {
    const { noteHeight } = renderSection(true, false);
    expect(noteHeight()).toBeCloseTo(0.17 * VIEW_HEIGHT, 1);
  });
});
