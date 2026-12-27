// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { PageInsets, PDFCrop } from '@/types/book';
import type { Insets } from '@/types/misc';
import PDFCropOverlay from '@/app/reader/components/PDFCropOverlay';

const ZERO: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
const mockSaveViewSettings = vi.fn().mockResolvedValue(undefined);
const mockMeasurePreviewInsets = vi.fn<(_: ImageBitmap) => PageInsets | null>();
const mockGetPageThumbnail = vi.fn<(index: number, maxSize: number) => Promise<Blob | null>>();

let mockPrimaryIndex = 0;
let mockHasSafeAreaInset = false;
let mockIsIPhoneDuo = false;
let mockViewSettings = {
  trimPDFMargins: false,
  pdfCrop: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, mirror: false } as PDFCrop,
};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { hasSafeAreaInset: mockHasSafeAreaInset } }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: (selector: (s: { isIPhoneDuo: boolean }) => unknown) =>
    selector({ isIPhoneDuo: mockIsIPhoneDuo }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({ renderer: { primaryIndex: mockPrimaryIndex } }),
    getViewSettings: () => mockViewSettings,
  }),
}));
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (...args: unknown[]) => mockSaveViewSettings(...args),
}));
vi.mock('@/app/reader/utils/pdfCrop', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/reader/utils/pdfCrop')>()),
  measurePreviewInsets: (image: ImageBitmap) => mockMeasurePreviewInsets(image),
}));

const renderOverlay = (
  opts: { pages?: number; gridInsets?: Insets; onClose?: () => void } = {},
) => {
  const onClose = opts.onClose ?? vi.fn();
  const bookDoc = {
    sections: Array.from({ length: opts.pages ?? 10 }, (_, i) => ({ id: `p${i}` })),
    getPageThumbnail: mockGetPageThumbnail,
  } as unknown as BookDoc;
  const view = render(
    <PDFCropOverlay
      bookKey='book-1'
      bookDoc={bookDoc}
      gridInsets={opts.gridInsets ?? ZERO}
      onClose={onClose}
    />,
  );
  return { ...view, onClose };
};

describe('PDFCropOverlay (#4021)', () => {
  const mockBitmap = { width: 1000, height: 1500, close: vi.fn() } as unknown as ImageBitmap;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrimaryIndex = 2;
    mockHasSafeAreaInset = false;
    mockIsIPhoneDuo = false;
    mockViewSettings = {
      trimPDFMargins: false,
      pdfCrop: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, mirror: false },
    };
    mockGetPageThumbnail.mockResolvedValue(new Blob(['img'], { type: 'image/png' }));
    mockMeasurePreviewInsets.mockReturnValue({ top: 0.1, right: 0.08, bottom: 0.12, left: 0.15 });
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(mockBitmap));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts from auto-detected margins when no crop is saved yet', async () => {
    const { onClose } = renderOverlay();
    await waitFor(() => expect(mockMeasurePreviewInsets).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(mockSaveViewSettings).toHaveBeenCalledWith(
      {},
      'book-1',
      'pdfCrop',
      { enabled: true, top: 0.1, right: 0.08, bottom: 0.12, left: 0.15, mirror: false },
      true,
      false,
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('falls back to the full page when auto-detection returns null', async () => {
    mockMeasurePreviewInsets.mockReturnValue(null);
    renderOverlay();
    await waitFor(() => expect(mockMeasurePreviewInsets).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(mockSaveViewSettings).toHaveBeenCalledWith(
      {},
      'book-1',
      'pdfCrop',
      { enabled: false, top: 0, right: 0, bottom: 0, left: 0, mirror: false },
      true,
      false,
    );
  });

  it('mirrors saved insets on an odd page and stores back in even-page orientation', async () => {
    mockPrimaryIndex = 3;
    mockViewSettings = {
      trimPDFMargins: true,
      pdfCrop: { enabled: true, top: 0.1, right: 0.05, bottom: 0.1, left: 0.2, mirror: true },
    };
    const { container } = renderOverlay();
    await waitFor(() => expect(mockGetPageThumbnail).toHaveBeenCalledWith(3, 1536));
    expect(mockMeasurePreviewInsets).not.toHaveBeenCalled();

    const leftHandle = container.querySelector<HTMLElement>('[data-handle="w"]')!;
    fireEvent.keyDown(leftHandle, { key: 'ArrowRight', shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    const saved = mockSaveViewSettings.mock.calls.find((c) => c[2] === 'pdfCrop')?.[3] as PDFCrop;
    expect(saved.enabled).toBe(true);
    expect(saved.left).toBeCloseTo(0.2);
    expect(saved.right).toBeCloseTo(0.1);
    expect(mockViewSettings.trimPDFMargins).toBe(false);
  });

  it('resets the box without closing, and cancels without saving', async () => {
    const { onClose } = renderOverlay();
    await waitFor(() => expect(mockMeasurePreviewInsets).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(mockSaveViewSettings).not.toHaveBeenCalled();
  });

  it('switches preview pages, mirrors on page turn, and re-runs auto-detect on demand', async () => {
    mockViewSettings = {
      trimPDFMargins: false,
      pdfCrop: { enabled: true, top: 0.1, right: 0.05, bottom: 0.1, left: 0.2, mirror: false },
    };
    renderOverlay({ pages: 5 });
    await waitFor(() => expect(mockGetPageThumbnail).toHaveBeenCalledWith(2, 1536));

    const frame = screen.getByTestId('pdf-crop-frame');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mirror Odd/Even Pages' }));
    expect(frame.style.left).toBe('20%');
    fireEvent.click(screen.getByRole('button', { name: 'Next Page' }));
    expect(frame.style.left).toBe('5%');
    expect(frame.style.right).toBe('20%');
    await waitFor(() => expect(mockGetPageThumbnail).toHaveBeenCalledWith(3, 1536));

    mockMeasurePreviewInsets.mockReturnValue({ top: 0.05, right: 0.05, bottom: 0.05, left: 0.05 });
    fireEvent.click(screen.getByRole('button', { name: 'Auto Detect' }));
    await waitFor(() => expect(mockMeasurePreviewInsets).toHaveBeenCalledOnce());
  });

  it('drags handles and pans the frame within bounds and the 25% minimum size', () => {
    mockPrimaryIndex = 0;
    mockViewSettings = {
      trimPDFMargins: false,
      pdfCrop: { enabled: true, top: 0.1, right: 0.1, bottom: 0.1, left: 0.1, mirror: false },
    };
    const { container } = renderOverlay();
    const frame = screen.getByTestId('pdf-crop-frame');
    vi.spyOn(frame.parentElement!, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 200, 400),
    );

    const nw = container.querySelector<HTMLElement>('[data-handle="nw"]')!;
    fireEvent.pointerDown(nw, { pointerId: 1, clientX: 20, clientY: 40 });
    fireEvent.pointerMove(nw, { pointerId: 1, clientX: 190, clientY: 390 });
    fireEvent.pointerUp(nw, { pointerId: 1 });

    fireEvent.pointerDown(frame, { pointerId: 2, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(frame, { pointerId: 2, clientX: 60, clientY: 120 });
    fireEvent.pointerUp(frame, { pointerId: 2 });

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const saved = mockSaveViewSettings.mock.calls.find((c) => c[2] === 'pdfCrop')?.[3] as PDFCrop;
    expect([saved.left, saved.right, saved.top, saved.bottom].map((v) => +v.toFixed(2))).toEqual([
      0.45, 0.3, 0.45, 0.3,
    ]);
  });

  it('keeps initial auto-detect armed if the reader flips pages before the first preview finishes', async () => {
    let resolveFirst!: (blob: Blob | null) => void;
    mockGetPageThumbnail
      .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
      .mockResolvedValueOnce(new Blob(['page-3'], { type: 'image/png' }));

    renderOverlay({ pages: 5 });
    fireEvent.click(screen.getByRole('button', { name: 'Next Page' }));
    resolveFirst(new Blob(['page-2'], { type: 'image/png' }));

    await waitFor(() => expect(mockMeasurePreviewInsets).toHaveBeenCalledOnce());
    expect(screen.getByTestId('pdf-crop-frame').style.left).toBe('15%');
  });

  // A preview read as slowly as the test needs.
  const slowBitmap = () => {
    let finish!: () => void;
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => new Promise((resolve) => (finish = () => resolve(mockBitmap)))),
    );
    return () => act(async () => finish());
  };

  it('offers Auto Detect again when a page turn overtakes it', async () => {
    renderOverlay({ pages: 5 });
    const autoDetect = screen.getByRole<HTMLButtonElement>('button', { name: 'Auto Detect' });
    await waitFor(() => expect(autoDetect.disabled).toBe(false));

    const finish = slowBitmap();
    fireEvent.click(autoDetect);
    expect(autoDetect.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next Page' }));
    await finish();
    await waitFor(() => expect(autoDetect.disabled).toBe(false));
  });

  it.each([
    ['Reset', () => fireEvent.click(screen.getByRole('button', { name: 'Reset' })), '0%'],
    [
      'an edit',
      () =>
        fireEvent.keyDown(document.querySelector('[data-handle="w"]')!, {
          key: 'ArrowRight',
          shiftKey: true,
        }),
      '5%',
    ],
  ])('keeps %s made while the margins are being detected', async (_name, change, left) => {
    const finish = slowBitmap();
    renderOverlay();
    await waitFor(() => expect(createImageBitmap).toHaveBeenCalledOnce());
    change();
    await finish();

    expect(screen.getByTestId('pdf-crop-frame').style.left).toBe(left);
    const autoDetect = screen.getByRole<HTMLButtonElement>('button', { name: 'Auto Detect' });
    expect(autoDetect.disabled).toBe(false);
  });

  it('shows the whole page after Reset, also when margins were trimmed', async () => {
    mockViewSettings.trimPDFMargins = true;
    renderOverlay();
    await waitFor(() => expect(mockMeasurePreviewInsets).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(mockSaveViewSettings.mock.calls[0]![3]).toMatchObject({ enabled: false });
    expect(mockViewSettings.trimPDFMargins).toBe(false);
  });

  // Each save writes the whole config: of two at once, the first could end last.
  it('saves the crop and the end of trimming at once', async () => {
    mockViewSettings.trimPDFMargins = true;
    renderOverlay();
    await waitFor(() => expect(mockMeasurePreviewInsets).toHaveBeenCalledOnce());
    let trimmed = true;
    mockSaveViewSettings.mockImplementationOnce(async () => {
      trimmed = mockViewSettings.trimPDFMargins;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(trimmed).toBe(false);
    expect(mockSaveViewSettings.mock.calls.map((c) => c[2])).toEqual(['pdfCrop']);
  });

  it('pads horizontal safe-area insets on iPhone Duo only (#6307)', () => {
    const notch: Insets = { top: 59, right: 62, bottom: 34, left: 62 };
    mockHasSafeAreaInset = true;
    const { unmount } = renderOverlay({ gridInsets: notch });
    const phone = screen.getByRole('dialog', { name: 'Edit Crop Area' });
    expect([phone.style.paddingTop, phone.style.paddingLeft, phone.style.paddingRight]).toEqual([
      '59px',
      '',
      '',
    ]);
    unmount();

    mockIsIPhoneDuo = true;
    renderOverlay({ gridInsets: notch });
    const duo = screen.getByRole('dialog', { name: 'Edit Crop Area' });
    expect([duo.style.paddingLeft, duo.style.paddingRight]).toEqual(['62px', '62px']);
  });
});
