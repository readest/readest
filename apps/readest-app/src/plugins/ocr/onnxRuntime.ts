import type { InferenceSession } from 'onnxruntime-web/webgpu';

export type OnnxRuntime = typeof import('onnxruntime-web/webgpu');

let runtimeUrl: string | undefined;
let gpu: Promise<boolean> | undefined;

/** Whether a graphics card can run the models, rather than one the CPU pretends to be. */
export const hasGpu = (): Promise<boolean> =>
  (gpu ??= (async () => {
    try {
      const adapter = await navigator.gpu?.requestAdapter({
        powerPreference: 'high-performance',
      });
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
export const loadOnnxRuntime = async (cpuOnly = false): Promise<OnnxRuntime> => {
  const proxy = typeof document !== 'undefined';
  if (proxy || cpuOnly) gpu = Promise.resolve(false);
  // Keep the same runtime after device loss. Its CPU fallback is already loaded.
  runtimeUrl ??= `/vendor/onnxruntime/ort.${(await hasGpu()) ? 'webgpu' : 'wasm'}.bundle.min.mjs`;
  const runtime: OnnxRuntime = await import(
    /* webpackIgnore: true */ /* turbopackIgnore: true */ runtimeUrl
  );
  runtime.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.min(8, Math.ceil((navigator.hardwareConcurrency || 1) / 2))
    : 1;
  runtime.env.wasm.proxy = proxy;
  return runtime;
};

let queue = Promise.resolve();

/** Runs one call into the runtime at a time: its graphics card build can't be entered again while a call waits for the card. */
const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
  const result = queue.then(task);
  // Keep the order, without retaining the last output tensors while idle.
  queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
};

/** Creates a session on the graphics card when there is one, and on the CPU when there isn't or it fails. */
export const createOnnxSession = async (
  runtime: OnnxRuntime,
  model: ArrayBuffer,
): Promise<InferenceSession> => {
  const create = (executionProviders: string[]) =>
    runtime.InferenceSession.create(model, {
      executionProviders,
      executionMode: 'sequential',
      graphOptimizationLevel: 'all',
    });
  const onGpu = !runtime.env.wasm.proxy && (await hasGpu());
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
  session.run = ((...args: Parameters<typeof run>) =>
    inTurn(() => run(...args)).catch((error: unknown) => {
      // A card can be lost, as when the device sleeps: the next session goes to the CPU.
      gpu = Promise.resolve(false);
      throw error;
    })) as typeof run;
  session.release = () => inTurn(release);
  return session;
};
