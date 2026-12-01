import type { InferenceSession } from 'onnxruntime-web/webgpu';

export type OnnxRuntime = typeof import('onnxruntime-web/webgpu');

let gpu: Promise<boolean> | undefined;

/** Whether a graphics card can run the models, rather than one the CPU pretends to be. */
export const hasGpu = (): Promise<boolean> =>
  (gpu ??= (async () => {
    try {
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      // Older browsers have no `info`, and put the fallback flag on the adapter.
      const info: Partial<GPUAdapterInfo> = adapter?.info ?? {};
      const { vendor, architecture, description } = info;
      const fallback = (adapter as { isFallbackAdapter?: boolean } | null)?.isFallbackAdapter;
      return (
        !!adapter &&
        !(fallback ?? info.isFallbackAdapter) &&
        !/swiftshader|llvmpipe|software/iu.test(`${vendor} ${architecture} ${description}`)
      );
    } catch {
      return false;
    }
  })());

/** Loads the runtime the models share. Its settings apply before the first session only. */
export const loadOnnxRuntime = async (): Promise<OnnxRuntime> => {
  const runtime = await import('onnxruntime-web/webgpu');
  runtime.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.min(8, Math.ceil((navigator.hardwareConcurrency || 1) / 2))
    : 1;
  runtime.env.wasm.proxy = typeof document !== 'undefined';
  // A proxied runtime hands the model to its worker, so a failed try can't be retried.
  if (runtime.env.wasm.proxy) gpu = Promise.resolve(false);
  runtime.env.wasm.wasmPaths = '/vendor/onnxruntime/';
  return runtime;
};

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs one call into the runtime at a time. Its graphics card build can't be entered
 * again while a call waits for the card, and the runtime drops every file of weights
 * once a session is created.
 */
const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
  const result = queue.then(task);
  queue = result.catch(() => undefined);
  return result;
};

/**
 * Creates a session on the graphics card when there is one, and on the CPU when
 * there isn't or it fails. Weights in a file of their own are read where they are.
 */
export const createOnnxSession = async (
  runtime: OnnxRuntime,
  model: ArrayBuffer,
  weights?: { path: string; data: ArrayBuffer },
  useGpu = true,
): Promise<InferenceSession> => {
  const create = (executionProviders: string[]) =>
    runtime.InferenceSession.create(model, {
      executionProviders,
      executionMode: 'sequential',
      graphOptimizationLevel: 'all',
      ...(weights && { externalData: [weights] }),
    });
  const onGpu = useGpu && !runtime.env.wasm.proxy && (await hasGpu());
  const session = await inTurn(() =>
    onGpu
      ? create(['webgpu', 'wasm']).catch(() => {
          // Models, batches and later sessions all go to the CPU from here on.
          gpu = Promise.resolve(false);
          return create(['wasm']);
        })
      : create(['wasm']),
  );
  const run = session.run.bind(session);
  const release = session.release.bind(session);
  session.run = ((...args: Parameters<typeof run>) => inTurn(() => run(...args))) as typeof run;
  session.release = () => inTurn(release);
  return session;
};
