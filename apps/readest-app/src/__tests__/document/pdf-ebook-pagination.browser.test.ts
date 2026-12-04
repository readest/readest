import { expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import PdfEbookPreview from '@/app/reader/components/PdfEbookPreview';
import { getDefaultViewSettings } from '@/services/settingsService';
import { useSettingsStore } from '@/store/settingsStore';
import type { FileSystem } from '@/types/system';
import { DocumentLoader } from '@/libs/document';
import {
  buildPdfEbook,
  createPdfEbookPages,
  createPdfEbookPreview,
  mapPdfEbookPosition,
  pdfEbookPage,
} from '@/services/pdfEbook';
import type { FoliateView } from '@/types/view';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, args?: { done?: number }) =>
    key.replace('{{done}}', String(args?.done)),
}));

test('the ebook mode turn button works while the following source page is still converting', async () => {
  const { settings } = useSettingsStore.getState();
  useSettingsStore.setState({
    settings: {
      ...settings,
      globalViewSettings: getDefaultViewSettings({
        fs: {} as FileSystem,
        isDesktopApp: true,
        isMobile: false,
        isEink: false,
        isAppDataSandbox: false,
      }),
    },
  });
  const second = Promise.withResolvers<void>();
  const controller = new AbortController();
  const getPage = createPdfEbookPages(
    async (index) => {
      if (index === 1) await second.promise;
      const text = '第一段早已准备好，窗外的江水缓缓流过。'.repeat(16);
      return Array.from({ length: 8 }, () => ({ kind: 'text', text }));
    },
    async () => null,
    controller.signal,
  );
  const rememberDraft = vi.fn<(cfi: string) => void>();
  const preview = render(
    createElement(
      'div',
      { style: { position: 'relative', width: 420, height: 520 } },
      createElement(PdfEbookPreview, {
        title: '试读',
        language: 'zh',
        total: 2,
        top: 0,
        bottom: 0,
        start: 'epubcfi(/6/2)',
        getPage,
        prepared: 1,
        failed: false,
        frozen: false,
        rememberDraft,
      }),
    ),
  );
  try {
    const next = preview.getByRole('button', { name: 'Next Page' }) as HTMLButtonElement;
    await vi.waitFor(() => expect(next.disabled).toBe(false));
    const initial = rememberDraft.mock.lastCall?.[0];
    fireEvent.click(next);
    await vi.waitFor(() => expect(rememberDraft.mock.lastCall?.[0]).not.toBe(initial));
    expect(pdfEbookPage(rememberDraft.mock.lastCall?.[0], 2)).toBe(1);
    expect(preview.getByText('Preparing e-book 50%')).toBeTruthy();
  } finally {
    second.resolve();
    controller.abort();
    preview.unmount();
    useSettingsStore.setState({ settings });
  }
}, 12000);

test('paginates all of a long PDF page and restores its EPUB position on a narrower screen', async () => {
  const paragraph = '春天来了，江水流过古城。' + '远处的灯火在夜色里闪烁。'.repeat(9);
  const paragraphs = Array.from({ length: 26 }, (_, index) => ({
    kind: 'text' as const,
    text: index === 25 ? '这一页的正文读完了。' : paragraph,
  }));
  const second = Promise.withResolvers<void>();
  const signal = new AbortController().signal;
  const pages = createPdfEbookPages(
    async (index) => {
      if (!index) return paragraphs;
      await second.promise;
      return [{ kind: 'text', text: '原 PDF 的第二页。' }];
    },
    async () => null,
    signal,
  );
  const metadata = {
    sourceHash: '0123456789abcdef0123456789abcdef',
    title: '小说',
    author: '',
    language: 'zh',
  };
  const built = vi.fn();
  const epub = buildPdfEbook(metadata, 2, 0, pages, null, signal).then((blob) => {
    built();
    return blob;
  });
  const draft = createPdfEbookPreview('小说', 'zh', 2, pages);
  await import('foliate-js/view.js');
  const view = document.createElement('foliate-view') as FoliateView;
  Object.assign(view.style, { width: '420px', height: '520px', display: 'block' });
  document.body.append(view);
  let location = '';
  let visible = '';
  view.addEventListener('relocate', (event) => {
    location = (event as CustomEvent).detail.cfi;
    visible = (event as CustomEvent).detail.range.toString();
  });
  try {
    await view.open(draft);
    expect(draft.rendition.layout).toBe('reflowable');
    await view.goTo(mapPdfEbookPosition('epubcfi(/6/2)', undefined, 2)!);
    await vi.waitFor(() => expect(pdfEbookPage(location, 2)).toBe(1));
    const first = location;
    await view.next();
    await vi.waitFor(() => expect(location).not.toBe(first));
    expect(pdfEbookPage(location, 2)).toBe(1);
    expect(built).not.toHaveBeenCalled();
    const ebookLocation = location;
    expect(mapPdfEbookPosition('epubcfi(/6/2)', ebookLocation, 2)).toBe(ebookLocation);
    expect(view.resolveCFI(ebookLocation).index).toBe(0);
    const draftRange = view
      .resolveCFI(ebookLocation)
      .anchor(await draft.sections[0]!.createDocument());
    second.resolve();
    const blob = await epub;
    const file = new File([blob], 'fiction.epub', { type: blob.type });
    const { book } = await new DocumentLoader(file).open();
    const finalRange = book
      .resolveCFI?.(ebookLocation)
      ?.anchor?.(await book.sections[0]!.createDocument());
    expect(finalRange).toBeInstanceOf(Range);
    expect((finalRange as Range).startOffset).toBe(draftRange.startOffset);
    expect((finalRange as Range).startContainer.textContent).toBe(
      draftRange.startContainer.textContent,
    );
    view.close();
    view.style.width = '330px';
    await view.open(book);
    await view.goTo(ebookLocation);
    await vi.waitFor(() => expect(pdfEbookPage(location, 2)).toBe(1));
    let hitEndOfSourcePage = visible.includes('这一页的正文读完了。');
    for (let turn = 0; turn < 50 && pdfEbookPage(location, 2) === 1; turn++) {
      await view.next();
      hitEndOfSourcePage ||= visible.includes('这一页的正文读完了。');
    }
    expect(hitEndOfSourcePage).toBe(true);
    expect(pdfEbookPage(location, 2)).toBe(2);
  } finally {
    second.resolve();
    view.close();
    view.remove();
    draft.destroy?.();
  }
}, 20000);
