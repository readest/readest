// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTextTranslation } from '@/app/reader/hooks/useTextTranslation';
import { getDefaultViewSettings } from '@/services/settingsService';
import { BOOK_LANGUAGE } from '@/services/translators/utils';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import type { FileSystem } from '@/types/system';

// Translate To can name the book's own language, by choosing it or as Book
// Language (#8262), while translation is on. The header then reads
// "Translation Disabled", so the book must not be translated into itself.

const translate = vi.hoisted(() =>
  vi.fn(async (texts: string[]) => texts.map((s) => `translated ${s}`)),
);
vi.mock('@/hooks/useTranslator', () => ({ useTranslator: () => ({ translate }) }));

const settings = {
  ...getDefaultViewSettings({
    fs: {} as FileSystem,
    isMobile: false,
    isEink: false,
    isAppDataSandbox: false,
  }),
  translationEnabled: true,
  showTranslateSource: false,
  translateTargetLang: 'fr',
};

const spyOnSettings = () => vi.spyOn(useReaderStore.getState(), 'getViewSettings');
let getViewSettings: ReturnType<typeof spyOnSettings>;
let view: HTMLElement;

beforeEach(() => {
  translate.mockClear();
  getViewSettings = spyOnSettings().mockReturnValue(settings);
  vi.spyOn(useBookDataStore.getState(), 'getBookData').mockReturnValue({
    book: { primaryLanguage: 'en', metadata: { language: 'en-GB' } },
  } as unknown as ReturnType<ReturnType<typeof useBookDataStore.getState>['getBookData']>);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.callback(
          [{ target, isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
      }
      disconnect() {}
    },
  );
  view = document.createElement('div');
  view.innerHTML = '<p>The text.</p>';
  document.body.append(view);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  view.remove();
});

const target = () => view.querySelector('.translation-target')?.textContent;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 120)));

it.each([
  'en',
  BOOK_LANGUAGE,
])('shows the book as written while Translate To is its language (%s)', async (translateTargetLang) => {
  const hook = renderHook(() => useTextTranslation('book', view));
  await waitFor(() => expect(target()).toBe('translated The text.'));
  expect(view.querySelector('.translation-source-hidden')).not.toBeNull();
  translate.mockClear();

  getViewSettings.mockReturnValue({ ...settings, translateTargetLang });
  hook.rerender();
  await settle();
  expect(translate).not.toHaveBeenCalled();
  expect(view.innerHTML).toBe('<p class="translation-source">The text.</p>');

  // translation is still on, for a language it can be translated to
  getViewSettings.mockReturnValue({ ...settings, translateTargetLang: 'de' });
  hook.rerender();
  await waitFor(() => expect(target()).toBe('translated The text.'));
  hook.unmount();
});

it('opens a book as written when Translate To is its language', async () => {
  getViewSettings.mockReturnValue({ ...settings, translateTargetLang: BOOK_LANGUAGE });
  const hook = renderHook(() => useTextTranslation('book', view));
  await settle();
  expect(translate).not.toHaveBeenCalled();
  expect(target()).toBeUndefined();
  hook.unmount();
});
