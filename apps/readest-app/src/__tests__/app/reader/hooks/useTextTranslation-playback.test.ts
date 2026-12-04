import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTextTranslation } from '@/app/reader/hooks/useTextTranslation';
import { eventDispatcher } from '@/utils/event';
import { useReaderStore } from '@/store/readerStore';
import type { FileSystem } from '@/types/system';
import type { ViewSettings } from '@/types/book';
import { getDefaultViewSettings } from '@/services/settingsService';

vi.mock('@/hooks/useTranslator', () => ({
  useTranslator: () => ({
    translate: async (texts: string[]) => texts.map((s) => `Перевод: ${s}`),
  }),
}));

// Read Aloud runs on while the page stays put (screen off, or the reader paged
// away), so nothing ever intersects the viewport.
class OffscreenObserver {
  observe() {}
  disconnect() {}
}

let view: HTMLDivElement;

const loadSections = (...sections: string[][]) => {
  const paragraphs = sections.map((texts) => {
    const frame = document.createElement('iframe');
    view.append(frame);
    return texts.map((text) => {
      const p = frame.contentDocument!.createElement('p');
      p.textContent = text;
      frame.contentDocument!.body.append(p);
      return p;
    });
  });
  view.dispatchEvent(new Event('load'));
  return paragraphs;
};

const speak = (paragraph: HTMLElement) => {
  const playbackRange = paragraph.ownerDocument.createRange();
  playbackRange.selectNodeContents(paragraph);
  eventDispatcher.dispatch('tts-position', { bookKey: 'book', playbackRange });
};

const translation = (paragraph: HTMLElement) =>
  paragraph.querySelector('.translation-target')?.textContent;

const renderWith = (ttsReadAloudText: string) => {
  const settings: ViewSettings = {
    ...getDefaultViewSettings({
      fs: {} as FileSystem,
      isMobile: false,
      isEink: false,
      isAppDataSandbox: false,
    }),
    translationEnabled: true,
    translateTargetLang: 'ru',
    ttsReadAloudText,
  };
  vi.spyOn(useReaderStore.getState(), 'getViewSettings').mockReturnValue(settings);
  return renderHook(() => useTextTranslation('book', view));
};

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', OffscreenObserver);
  view = Object.assign(document.createElement('div'), { renderer: {} });
  document.body.append(view);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  view.remove();
});

it.each([
  'translated',
  'both',
])('translates ahead of speech the page does not show when Read Aloud reads %s text', async (mode) => {
  const hook = renderWith(mode);
  const [section] = loadSections(Array.from({ length: 10 }, (_, i) => `Paragraph ${i + 1}`));
  speak(section![0]!);
  await waitFor(() => expect(translation(section![5]!)).toBe('Перевод: Paragraph 6'));
  hook.unmount();
});

it('leaves the page alone when Read Aloud reads only the source text', async () => {
  const hook = renderWith('source');
  const [section] = loadSections(['Paragraph 1', 'Paragraph 2']);
  speak(section![0]!);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(translation(section![1]!)).toBeUndefined();
  hook.unmount();
});

it('translates the start of the next loaded section while the last paragraphs are read', async () => {
  const hook = renderWith('translated');
  const [first, next] = loadSections(['One 1', 'One 2', 'One 3'], ['Two 1', 'Two 2']);
  speak(first![2]!);
  await waitFor(() => expect(translation(next![0]!)).toBe('Перевод: Two 1'));
  hook.unmount();
});
