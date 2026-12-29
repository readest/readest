const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async ({ data: bitmap }: MessageEvent<ImageBitmap>) => {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const target = canvas.getContext('bitmaprenderer');
    if (!target) throw new Error('Bitmap transfer unavailable');
    target.transferFromImageBitmap(bitmap);
    scope.postMessage(await canvas.convertToBlob());
  } catch {
    scope.postMessage(null);
  }
};

export {};
