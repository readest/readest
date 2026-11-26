import type { InferenceSession } from 'onnxruntime-web/wasm';

export type OnnxRuntime = typeof import('onnxruntime-web/wasm');

/** Loads the runtime the models share. Its settings apply before the first session only. */
export const loadOnnxRuntime = async (): Promise<OnnxRuntime> => {
  const runtime = await import('onnxruntime-web/wasm');
  runtime.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.min(8, Math.ceil((navigator.hardwareConcurrency || 1) / 2))
    : 1;
  runtime.env.wasm.proxy = typeof document !== 'undefined';
  runtime.env.wasm.wasmPaths = '/vendor/onnxruntime/';
  return runtime;
};

let creating: Promise<unknown> = Promise.resolve();

/** Creates a session, reading its weights where they are when they're in a file of their own. */
export const createOnnxSession = (
  runtime: OnnxRuntime,
  model: ArrayBuffer,
  weights?: { path: string; data: ArrayBuffer },
): Promise<InferenceSession> => {
  const create = () =>
    runtime.InferenceSession.create(model, {
      executionProviders: ['wasm'],
      executionMode: 'sequential',
      graphOptimizationLevel: 'all',
      ...(weights && { externalData: [weights] }),
    });
  // One at a time: the runtime drops every file of weights once a session is created.
  const session = creating.then(create);
  creating = session.catch(() => undefined);
  return session;
};
