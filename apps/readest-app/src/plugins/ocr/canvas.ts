export type OcrCanvas = HTMLCanvasElement | OffscreenCanvas;

// Tesseract checks the canvas against the constructors of its own window.
export const isOcrCanvas = (canvas: CanvasImageSource): canvas is OcrCanvas =>
  (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement) ||
  (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas);

export const createOcrCanvas = (width: number, height: number): OcrCanvas => {
  if (typeof document === 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

const MINIMUM_OCR_LONG_EDGE = 1800;
const MAXIMUM_OCR_SCALE = 3;
const MAXIMUM_OCR_PIXELS = 3_000_000;

const scaleImageDimension = (value: number, scale: number): number =>
  Math.max(1, scale < 1 ? Math.floor(value * scale) : Math.round(value * scale));

/** The size that shows enough detail, for a page of this size. */
export const getOcrSize = (width: number, height: number) => {
  if (!(width > 0 && height > 0)) throw new Error('OCR received an empty page image');
  const detailScale = Math.max(1, MINIMUM_OCR_LONG_EDGE / Math.max(width, height));
  const pixelScale = Math.sqrt(MAXIMUM_OCR_PIXELS / (width * height));
  const scale = Math.min(MAXIMUM_OCR_SCALE, detailScale, pixelScale);
  return {
    width: scaleImageDimension(width, scale),
    height: scaleImageDimension(height, scale),
  };
};

export const drawPage = (
  image: CanvasImageSource,
  { width, height }: { width: number; height: number },
  willReadFrequently = false,
): OcrCanvas => {
  const canvas = createOcrCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently });
  if (!context) throw new Error('OCR could not prepare the page canvas');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  return canvas;
};

export const readCanvasRgba = (canvas: OcrCanvas): ImageData => {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('OCR could not read the page canvas');
  return context.getImageData(0, 0, canvas.width, canvas.height);
};

// A transferred PDF bitmap can arrive blank in WebKit. Transfer its pixels
// instead, shrinking a zoomed page to the recognition budget first.
export const readPdfScan = (source: HTMLCanvasElement): ImageData => {
  const { width, height } = source;
  const canvas =
    width * height > MAXIMUM_OCR_PIXELS ? drawPage(source, getOcrSize(width, height)) : source;
  try {
    return readCanvasRgba(canvas);
  } finally {
    if (canvas !== source) canvas.width = canvas.height = 0;
  }
};
