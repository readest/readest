import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTextTranslation } from '@/app/reader/hooks/useTextTranslation';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import type { FileSystem } from '@/types/system';
import { getDefaultViewSettings } from '@/services/settingsService';

const { translate, translatorRef } = vi.hoisted(() => ({
  translate: vi.fn(),
  translatorRef: { current: null as { concurrency?: number } | null },
}));
vi.mock('@/hooks/useTranslator', () => ({
  useTranslator: () => ({ translate, translator: translatorRef.current }),
}));

const okTranslation = async (texts: string[]) => texts.map((s) => `Перевод: ${s}`);

const setup = () => {
  const settings = {
    ...getDefaultViewSettings({
      fs: {} as FileSystem,
      isMobile: false,
      isEink: false,
      isAppDataSandbox: false,
    }),
    translationEnabled: false,
    translateTargetLang: 'ru',
  };
  const getViewSettings = vi
    .spyOn(useReaderStore.getState(), 'getViewSettings')
    .mockReturnValue(settings);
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
  const view = Object.assign(document.createElement('div'), { renderer: {} });
  document.body.append(view);
  const loadSection = (text: string) => {
    const frame = document.createElement('iframe');
    view.replaceChildren(frame);
    const paragraph = frame.contentDocument!.createElement('p');
    paragraph.textContent = text;
    frame.contentDocument!.body.append(paragraph);
    view.dispatchEvent(new Event('load'));
    return paragraph;
  };
  const hook = renderHook(() => useTextTranslation('book', view));
  const enable = () => {
    getViewSettings.mockReturnValue({ ...settings, translationEnabled: true });
    hook.rerender();
  };
  const cleanup = () => {
    hook.unmount();
    getViewSettings.mockRestore();
    vi.unstubAllGlobals();
    view.remove();
  };
  return { settings, getViewSettings, view, loadSection, hook, enable, cleanup };
};

beforeEach(() => {
  translate.mockReset();
  translatorRef.current = null;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('retries a failed paragraph once and shows the translation', async () => {
  translate.mockImplementation(okTranslation);
  translate.mockRejectedValueOnce(new Error('transient'));
  const { loadSection, enable, cleanup } = setup();
  try {
    const paragraph = loadSection('Hello world');
    enable();
    await waitFor(() =>
      expect(paragraph.querySelector('.translation-target')?.textContent).toBe(
        'Перевод: Hello world',
      ),
    );
    expect(translate).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
  }
});

it('stops automatic retries after two consecutive failures', async () => {
  translate.mockImplementation(okTranslation);
  translate.mockRejectedValueOnce(new Error('first'));
  translate.mockRejectedValueOnce(new Error('second'));
  const { loadSection, enable, cleanup } = setup();
  try {
    const paragraph = loadSection('Hello world');
    enable();
    await waitFor(() => expect(translate).toHaveBeenCalledTimes(2));
    // Allow any (unwanted) third attempt to surface before asserting.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(translate).toHaveBeenCalledTimes(2);
    expect(paragraph.querySelector('.translation-target')).toBeNull();
  } finally {
    cleanup();
  }
});

it('does not enqueue a retry when translation is disabled before the failure lands', async () => {
  let rejectFirst: (reason: Error) => void = () => {};
  translate.mockImplementationOnce(
    () =>
      new Promise<string[]>((_, reject) => {
        rejectFirst = reject;
      }),
  );
  translate.mockImplementation(okTranslation);
  const { settings, getViewSettings, loadSection, hook, enable, cleanup } = setup();
  try {
    loadSection('Hello world');
    enable();
    await waitFor(() => expect(translate).toHaveBeenCalledTimes(1));
    // Turn translation off while the first request is still in flight.
    getViewSettings.mockReturnValue({ ...settings, translationEnabled: false });
    hook.rerender();
    rejectFirst(new Error('stale'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(translate).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
  }
});

it('releases the retry budget when a queued retry is discarded on disable', async () => {
  // One slot: the first paragraph's retry waits in the queue behind the second
  // paragraph, so disabling translation discards it before it ever runs.
  translatorRef.current = { concurrency: 1 };
  let calls = 0;
  const deferred: Array<{ reject: (reason: Error) => void }> = [];
  translate.mockImplementation((texts: string[]) => {
    calls += 1;
    // Hold the first two requests open so the retry stays queued (one slot).
    if (calls <= 2) {
      return new Promise<string[]>((_, reject) => deferred.push({ reject }));
    }
    if (calls === 3) return Promise.reject(new Error('again'));
    return Promise.resolve(texts.map((s) => `Перевод: ${s}`));
  });
  const { settings, getViewSettings, view, hook, enable, cleanup } = setup();
  try {
    // A two-paragraph section so the first paragraph's retry queues behind the
    // second paragraph (one concurrency slot).
    const frame = document.createElement('iframe');
    view.replaceChildren(frame);
    const p1 = frame.contentDocument!.createElement('p');
    p1.textContent = 'Alpha';
    const p2 = frame.contentDocument!.createElement('p');
    p2.textContent = 'Beta';
    frame.contentDocument!.body.append(p1, p2);
    view.dispatchEvent(new Event('load'));
    enable();
    await waitFor(() => expect(translate).toHaveBeenCalledTimes(1)); // Alpha in flight
    deferred[0]!.reject(new Error('a1')); // Alpha fails -> retry queued; Beta starts
    await waitFor(() => expect(translate).toHaveBeenCalledTimes(2));
    getViewSettings.mockReturnValue({ ...settings, translationEnabled: false });
    hook.rerender(); // disable while Alpha's retry is still queued
    deferred[1]!.reject(new Error('b1')); // Beta fails; drain discards Alpha's retry
    await new Promise((resolve) => setTimeout(resolve, 30));
    getViewSettings.mockReturnValue({ ...settings, translationEnabled: true });
    hook.rerender(); // re-enable
    // Alpha fails again (call 3); its reserved retry must still be available and
    // succeed. Without releasing the discarded reservation, the next success would
    // be Beta and Alpha would never be translated.
    await waitFor(() =>
      expect(p1.querySelector('.translation-target')?.textContent).toBe('Перевод: Alpha'),
    );
  } finally {
    cleanup();
  }
});

it('re-translates when the book source language changes', async () => {
  const book = { primaryLanguage: 'en', metadata: { language: 'en' } };
  const getBookData = vi
    .spyOn(useBookDataStore.getState(), 'getBookData')
    .mockReturnValue({ book } as never);
  translate.mockImplementation(okTranslation);
  const { settings, getViewSettings, loadSection, enable, hook, cleanup } = setup();
  try {
    const paragraph = loadSection('Hello world');
    enable();
    await waitFor(() =>
      expect(paragraph.querySelector('.translation-target')?.textContent).toBe(
        'Перевод: Hello world',
      ),
    );
    expect(translate).toHaveBeenCalledTimes(1);
    // A full book update changes the declared language while the reader is open.
    book.primaryLanguage = 'de';
    book.metadata.language = 'de';
    getBookData.mockReturnValue({ book: { ...book } } as never);
    useBookDataStore.setState({});
    getViewSettings.mockReturnValue({ ...settings, translationEnabled: true });
    hook.rerender();
    // The source-language change must reset and re-translate, not keep the stale
    // English-source result.
    await waitFor(() => expect(translate).toHaveBeenCalledTimes(2));
  } finally {
    cleanup();
    getBookData.mockRestore();
  }
});

it('resets the retry budget when the source language changes', async () => {
  const book = { primaryLanguage: 'en', metadata: { language: 'en' } };
  const getBookData = vi
    .spyOn(useBookDataStore.getState(), 'getBookData')
    .mockReturnValue({ book } as never);
  let calls = 0;
  translate.mockImplementation(async (texts: string[]) => {
    calls += 1;
    if (calls <= 3) throw new Error(`fail ${calls}`);
    return texts.map((s) => `Перевод: ${s}`);
  });
  const { settings, getViewSettings, loadSection, enable, hook, cleanup } = setup();
  try {
    const paragraph = loadSection('Hello world');
    enable();
    // Calls 1-2: the first attempt and its retry both fail, spending the budget.
    await waitFor(() => expect(translate).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 30));
    book.primaryLanguage = 'de';
    book.metadata.language = 'de';
    getBookData.mockReturnValue({ book: { ...book } } as never);
    useBookDataStore.setState({});
    getViewSettings.mockReturnValue({ ...settings, translationEnabled: true });
    hook.rerender();
    // The new generation gets a fresh budget: call 3 fails, call 4 (retry) succeeds.
    await waitFor(() =>
      expect(paragraph.querySelector('.translation-target')?.textContent).toBe(
        'Перевод: Hello world',
      ),
    );
  } finally {
    cleanup();
    getBookData.mockRestore();
  }
});
