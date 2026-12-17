import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useTextTranslation } from '@/app/reader/hooks/useTextTranslation';
import { eventDispatcher } from '@/utils/event';
import { useReaderStore } from '@/store/readerStore';
import type { FileSystem } from '@/types/system';
import { getDefaultViewSettings } from '@/services/settingsService';

vi.mock('@/hooks/useTranslator', () => ({
  useTranslator: () => ({
    translate: async (texts: string[]) => texts.map((s) => `Перевод: ${s}`),
  }),
}));

it('translates newly loaded sections after translation is enabled in the open reader', async () => {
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
  const hint = vi.fn();
  eventDispatcher.on('hint', hint);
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
  try {
    const first = loadSection('First chapter');
    expect(hint).not.toHaveBeenCalled();
    getViewSettings.mockReturnValue({ ...settings, translationEnabled: true });
    hook.rerender();
    await waitFor(() =>
      expect(first.querySelector('.translation-target')?.textContent).toBe(
        'Перевод: First chapter',
      ),
    );
    const second = loadSection('Next chapter');
    await waitFor(() =>
      expect(second.querySelector('.translation-target')?.textContent).toBe(
        'Перевод: Next chapter',
      ),
    );
  } finally {
    hook.unmount();
    eventDispatcher.off('hint', hint);
    getViewSettings.mockRestore();
    vi.unstubAllGlobals();
    view.remove();
  }
});
