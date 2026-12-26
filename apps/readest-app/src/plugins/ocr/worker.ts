import {
  startPluginWorkerServer,
  type PluginWorkerOperationContext,
} from '@/services/plugins/workerServer';
import { TesseractOcrEngine } from './tesseractEngine';

let engine: TesseractOcrEngine | undefined;
let configuration: string | undefined;
let reportProgress: PluginWorkerOperationContext['progress'] | undefined;
let pending = Promise.resolve();

startPluginWorkerServer(self, {
  recognize: ({ image, page, options }, context) => {
    // Release cancelled bitmaps even while the previous page waits for a model.
    if (typeof image !== 'string' && 'close' in image)
      context.signal.addEventListener('abort', () => image.close(), { once: true });
    // Keep inference serial even when the cancelled caller has already returned.
    const run = pending.then(async () => {
      let source = image;
      try {
        context.signal.throwIfAborted();
        const key = JSON.stringify(options);
        if (!engine || configuration !== key) {
          const previous = engine;
          engine = undefined;
          await previous?.terminate();
          context.signal.throwIfAborted();
          engine = new TesseractOcrEngine({
            ...options,
            onProgress: ({ status, progress }) => reportProgress?.(status, progress, 1),
          });
          configuration = key;
        }
        reportProgress = context.progress;
        if (typeof source !== 'string' && 'data' in source)
          source = await createImageBitmap(source);
        return await engine.recognize(source, page, context.signal);
      } finally {
        reportProgress = undefined;
        if (typeof source !== 'string' && 'close' in source) source.close();
      }
    });
    pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  },
});
