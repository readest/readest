/**
 * Layout of the Edit Metadata form's field rows: labels beside the cover on a
 * phone, the lock's touch target, and focus on e-ink.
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
  document.documentElement.removeAttribute('data-eink');
});

const show = (props: Partial<React.ComponentProps<typeof BookDetailEdit>> = {}) =>
  render(
    // The dialog's content box on a 390px phone: 24px padding each side.
    <div className='settings-content' style={{ width: 342 }}>
      <BookDetailEdit
        book={{ title: 'Book', author: 'Author' } as Book}
        metadata={{ title: 'Book', subtitle: 'Sub', author: 'Author', language: 'en' }}
        tags={[]}
        fieldSources={{}}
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
        {...props}
      />
    </div>,
  ).container;

/** How wide a label's text is when nothing constrains it. */
const naturalWidth = (label: HTMLElement) => {
  const probe = label.cloneNode(true) as HTMLElement;
  probe.style.cssText = 'position:absolute;width:max-content;white-space:nowrap;display:block';
  label.parentElement!.appendChild(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
};

// Beside the cover the Title, Subtitle and Author rows are narrow. Once
// Auto-Retrieve applies a source, each field also shows where its value came
// from; that must not crush the field's own label.
it('keeps the labels beside the cover whole on a phone once a source fills them', () => {
  const source = 'openlibrary-95';
  const container = show({ fieldSources: { title: source, subtitle: source, author: source } });
  const cut = [...container.querySelectorAll<HTMLLabelElement>('label[for]')]
    .slice(0, 3)
    .filter((label) => label.getBoundingClientRect().width + 0.5 < naturalWidth(label))
    .map((label) => label.textContent);
  expect(cut).toEqual([]);
});

it('gives every field lock at least a 32px target', () => {
  const small = [...show().querySelectorAll<HTMLButtonElement>('button[title$="field"]')]
    .map((button) => [button.title, button.getBoundingClientRect()] as const)
    .filter(([, { width, height }]) => width < 32 || height < 32)
    .map(([title, { width, height }]) => `${title}: ${width}x${height}`);
  expect(small).toEqual([]);
});

it('outlines the focused field in ink on e-ink', () => {
  document.documentElement.setAttribute('data-eink', 'true');
  const input = show().querySelector<HTMLInputElement>('input')!;
  input.focus();
  // Settle the color transition before reading the border.
  for (const animation of input.getAnimations()) animation.finish();
  const ink = getComputedStyle(document.body).getPropertyValue('--color-base-content').trim();
  const probe = document.body.appendChild(document.createElement('div'));
  probe.style.color = ink;
  const { borderTopColor, borderTopWidth, borderTopStyle } = getComputedStyle(input);
  expect([borderTopColor, borderTopWidth, borderTopStyle]).toEqual([
    getComputedStyle(probe).color,
    '1px',
    'solid',
  ]);
  probe.remove();
});
