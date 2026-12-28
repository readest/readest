// The crop editor in a real browser: native Tab order, and the width its
// controls take in a phone or a narrow pane.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page, userEvent } from 'vitest/browser';
import type { BookDoc } from '@/libs/document';

const GERMAN: Record<string, string> = {
  'Mirror Odd/Even Pages': 'Ungerade/gerade Seiten spiegeln',
};
let words: Record<string, string> = {};
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => words[key] ?? key,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: {} }) }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({ renderer: { primaryIndex: 1198 } }),
    getViewSettings: () => ({}),
  }),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));

const { default: PDFCropOverlay } = await import('@/app/reader/components/PDFCropOverlay');
await import('@/styles/globals.css');

const bookDoc = {
  sections: Array.from({ length: 1200 }, (_, i) => ({ id: `p${i}` })),
  getPageThumbnail: async () => null,
} as unknown as BookDoc;

const pane = (width: number, open = true) => (
  <>
    <button type='button'>View Options</button>
    <div data-testid='pane' className='relative overflow-hidden' style={{ width, height: 560 }}>
      {open && (
        <PDFCropOverlay
          bookKey='book-1'
          bookDoc={bookDoc}
          gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
          onClose={vi.fn()}
        />
      )}
    </div>
    <button type='button'>Next Chapter</button>
  </>
);

describe('PDFCropOverlay (#4021)', () => {
  beforeEach(() => {
    words = {};
  });
  afterEach(cleanup);

  it.each([
    ['Tab', '{Tab}'],
    ['Shift+Tab', '{Shift>}{Tab}{/Shift}'],
  ])('keeps %s inside, and gives focus back as it closes', async (_name, keys) => {
    const { rerender } = render(pane(390, false));
    const opener = screen.getByRole('button', { name: 'View Options' });
    opener.focus();
    rerender(pane(390));
    const editor = screen.getByRole('dialog');
    expect(editor.contains(document.activeElement)).toBe(true);

    // More than its 15 controls: once round, and on.
    for (let i = 0; i < 18; i++) {
      await userEvent.keyboard(keys);
      expect(editor.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(editor);
    }

    rerender(pane(390, false));
    expect(document.activeElement).toBe(opener);
  });

  it.each([
    ['English', 320, {}],
    ['German', 320, GERMAN],
    ['German', 390, GERMAN],
  ])('shows all its buttons in %s at %d px', async (_name, width, labels) => {
    words = labels;
    await page.viewport(width, 640);
    render(pane(width));
    const edge = screen.getByTestId('pane').getBoundingClientRect();
    const cut = [...screen.getByRole('dialog').querySelectorAll('button:not([data-handle])')]
      .filter((el) => {
        const { left, right } = el.getBoundingClientRect();
        return left < edge.left || right > edge.right;
      })
      .map((el) => el.ariaLabel ?? el.textContent);
    expect(cut).toEqual([]);
  });
});
