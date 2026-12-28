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
    // A cancelled page can sit in this queue while the previous one waits for a model.
    const release = () => {
      if (typeof image === 'string') return;
      if ('close' in image) image.close();
      else image.data.buffer.transfer?.(0);
    };
    if (typeof image !== 'string')
      context.signal.addEventListener('abort', release, { once: true });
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
        if (typeof source !== 'string' && 'data' in source) {
          // WebKit transfers the pixels. Keep them until the bitmap has its own copy.
          context.signal.removeEventListener('abort', release);
          source = await createImageBitmap(source);
          release();
        }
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
