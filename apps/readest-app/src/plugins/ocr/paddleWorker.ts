import { loadOnnxRuntime } from './onnxRuntime';
import { readLines, type LineModel } from './paddleLines';

// Reads a share of each page's lines on its own CPU thread, for a PaddleRecognizer.
let model: LineModel | undefined;
const jobs = new Map<number, AbortController>();
// One session reads one job at a time; a cancelled job stops at its next line.
let pending: Promise<unknown> = Promise.resolve();

self.onmessage = async ({ data }: MessageEvent) => {
  if (data.model) {
    try {
      const runtime = await loadOnnxRuntime();
      runtime.env.wasm.numThreads = 1;
      const session = await runtime.InferenceSession.create(data.model, {
        executionProviders: ['wasm'],
        executionMode: 'sequential',
        graphOptimizationLevel: 'all',
      });
      model = { runtime, session, characters: data.characters, gpu: false };
      self.postMessage({ ready: true });
    } catch (error) {
      self.postMessage({ failed: String(error) || 'OCR helper failed to load its model' });
    }
    return;
  }
  if (data.cancel) return jobs.get(data.cancel)?.abort();
  const job = new AbortController();
  jobs.set(data.id, job);
  pending = pending.then(async () => {
    try {
      const lines = await readLines(model!, data.crops, data.spaced, {
        signal: job.signal,
        onProgress: (progress) => self.postMessage({ id: data.id, progress }),
      });
      self.postMessage({ id: data.id, lines });
    } catch (error) {
      self.postMessage({ id: data.id, error: String(error) || 'OCR helper failed' });
    } finally {
      jobs.delete(data.id);
    }
  });
};
