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
