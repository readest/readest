/**
 * Beside the cover on a phone, the Title, Subtitle and Author rows are narrow.
 * Once Auto-Retrieve applies a source, each field also shows where its value
 * came from; that must not crush the field's own label.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { page } from 'vitest/browser';

import type { Book } from '@/types/book';
import BookDetailEdit from '@/components/metadata/BookDetailEdit';
import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useFileSelector', () => ({ useFileSelector: () => ({ selectFiles: vi.fn() }) }));
vi.mock('@/hooks/useDefaultBookshelfCovers', () => ({
  useDefaultBookshelfCovers: () => ({ skeuomorphicCovers: false }),
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
vi.mock('@/components/metadata/CoverSearchDialog', () => ({ default: () => null }));

beforeEach(async () => {
  await page.viewport(390, 800);
  document.documentElement.setAttribute('data-theme', 'default-light');
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
});

/** How wide a label's text is when nothing constrains it. */
const naturalWidth = (label: HTMLElement) => {
  const probe = label.cloneNode(true) as HTMLElement;
  probe.style.cssText = 'position:absolute;width:max-content;white-space:nowrap;display:block';
  label.parentElement!.appendChild(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
};

it('keeps the labels beside the cover whole on a phone once a source fills them', () => {
  const source = 'openlibrary-95';
  const { container } = render(
    // The dialog's content box on a 390px phone: 24px padding each side.
    <div className='settings-content' style={{ width: 342 }}>
      <BookDetailEdit
        book={{ title: 'Book', author: 'Author' } as Book}
        metadata={{ title: 'Book', subtitle: 'Sub', author: 'Author', language: 'en' }}
        tags={[]}
        fieldSources={{ title: source, subtitle: source, author: source }}
        lockedFields={{}}
        fieldErrors={{}}
        searchLoading={false}
        onFieldChange={vi.fn()}
        onToggleFieldLock={vi.fn()}
        onAutoRetrieve={vi.fn()}
        onLockAll={vi.fn()}
        onUnlockAll={vi.fn()}
        onCancel={vi.fn()}
        onReset={vi.fn()}
        onSave={vi.fn()}
      />
    </div>,
  );
  const cut = [...container.querySelectorAll<HTMLLabelElement>('label[for]')]
    .slice(0, 3)
    .filter((label) => label.getBoundingClientRect().width + 0.5 < naturalWidth(label))
    .map((label) => label.textContent);
  expect(cut).toEqual([]);
});
