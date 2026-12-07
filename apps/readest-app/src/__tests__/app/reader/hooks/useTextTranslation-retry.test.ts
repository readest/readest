import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTextTranslation } from '@/app/reader/hooks/useTextTranslation';
import { useReaderStore } from '@/store/readerStore';
import type { FileSystem } from '@/types/system';
import { getDefaultViewSettings } from '@/services/settingsService';

const { translate } = vi.hoisted(() => ({ translate: vi.fn() }));
vi.mock('@/hooks/useTranslator', () => ({
  useTranslator: () => ({ translate, translator: null }),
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
  return { settings, getViewSettings, loadSection, hook, enable, cleanup };
};

beforeEach(() => {
  translate.mockReset();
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
