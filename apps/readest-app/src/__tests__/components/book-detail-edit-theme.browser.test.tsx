/**
 * The Edit Metadata form kept light greys in every theme: its lock icons were
 * lost on dark themes, and its cover buttons looked empty on dark e-ink
 * (#8312). Measure the contrast of what is drawn rather than the class names.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import tinycolor from 'tinycolor2';

import type { Book } from '@/types/book';
import BookDetailEdit from '@/components/metadata/BookDetailEdit';
import SourceSelector from '@/components/metadata/SourceSelector';
import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useFileSelector', () => ({ useFileSelector: () => ({ selectFiles: vi.fn() }) }));
vi.mock('@/hooks/useDefaultBookshelfCovers', () => ({
  useDefaultBookshelfCovers: () => ({ skeuomorphicCovers: false }),
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
vi.mock('@/components/metadata/CoverSearchDialog', () => ({ default: () => null }));

const metadata = { title: 'Book', author: 'Author', language: 'en', publisher: 'Publisher' };

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-eink');
});

const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;

/** Paints layers of CSS colors over white and reads the result back. */
const paint = (layers: string[]) => {
  for (const color of ['#fff', ...layers]) {
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
  }
  const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data;
  return tinycolor({ r: r!, g: g!, b: b! });
};

/** What is drawn behind an element, with the field under a lock button. */
const getBackground = (element: Element): string[] => {
  const field = element.parentElement?.querySelector(':scope > input, :scope > textarea');
  return [
    ...(element.parentElement ? getBackground(element.parentElement) : []),
    ...(field && field !== element ? [getComputedStyle(field).backgroundColor] : []),
    getComputedStyle(element).backgroundColor,
  ];
};

/**
 * The text, fields and icons that are harder to read than WCAG AA asks: 4.5 for
 * text, 3 for icons. Icons hidden from assistive technology are left out: the
 * text beside them says the same.
 */
const getFaint = (root: Element) =>
  [...root.querySelectorAll('input, textarea, button, label, span, div, svg')]
    .filter(
      (element) =>
        !element.closest('[aria-hidden="true"]') &&
        (element.matches('input, textarea, svg') ||
          [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim())),
    )
    .flatMap((element) => {
      const layers = getBackground(element);
      const { color, fill } = getComputedStyle(element);
      const ink = element.matches('svg') ? fill : color;
      const contrast = tinycolor.readability(paint(layers), paint([...layers, ink]));
      const least = element.matches('svg') ? 3 : 4.5;
      const name = element.closest('button')?.title || element.textContent || element.outerHTML;
      return contrast < least ? [`${name}: ${contrast.toFixed(1)}`] : [];
    });

describe.each([
  ['default-light', false],
  ['default-dark', false],
  ['sepia-light', false],
  ['nord-dark', false],
  ['default-light', true],
  ['default-dark', true],
])('the metadata editor in %s (e-ink: %s)', (theme, eink) => {
  const show = (ui: React.ReactElement) => {
    document.documentElement.setAttribute('data-theme', theme);
    if (eink) document.documentElement.setAttribute('data-eink', 'true');
    return render(<div className='bg-base-100 text-base-content'>{ui}</div>).container;
  };

  it('has readable fields and buttons', () => {
    const form = show(
      <BookDetailEdit
        book={{ title: 'Book', author: 'Author' } as Book}
        metadata={metadata}
        tags={[]}
        fieldSources={{ publisher: 'google-80' }}
        lockedFields={{ title: true, coverImageUrl: true }}
        fieldErrors={{ author: 'Author is required' }}
        searchLoading={false}
        onFieldChange={vi.fn()}
        onFieldReset={vi.fn()}
        onToggleFieldLock={vi.fn()}
        onAutoRetrieve={vi.fn()}
        onLockAll={vi.fn()}
        onUnlockAll={vi.fn()}
        onCancel={vi.fn()}
        onReset={vi.fn()}
        onSave={vi.fn()}
      />,
    );
    expect(getFaint(form)).toEqual([]);
  });

  it('has readable sources', () => {
    const sources = [95, 80, 60].map((confidence) => ({
      sourceName: 'google',
      sourceLabel: 'Google',
      confidence,
      data: { ...metadata, published: '1897', isbn: '9780123456789', description: 'Text' },
    }));
    const list = show(
      <SourceSelector sources={sources} isOpen onSelect={vi.fn()} onClose={vi.fn()} />,
    );
    expect(getFaint(list)).toEqual([]);
  });
});
