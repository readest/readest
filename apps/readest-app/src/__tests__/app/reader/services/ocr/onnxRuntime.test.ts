import { expect, it, vi } from 'vitest';
import { LazyModel } from '@/plugins/ocr/lazyModel';
import { createOnnxSession, type OnnxRuntime } from '@/plugins/ocr/onnxRuntime';

it('creates sessions one at a time, also after one that fails', async () => {
  const finish: Array<(session: unknown) => void> = [];
  const fail: Array<(error: Error) => void> = [];
  const create = vi.fn(
    () =>
      new Promise((resolve, reject) => {
        finish.push(resolve);
        fail.push(reject);
      }),
  );
  const runtime = {
    env: { wasm: {} },
    InferenceSession: { create },
  } as unknown as OnnxRuntime;
  const model = new ArrayBuffer(1);
  const first = createOnnxSession(runtime, model);
  const second = createOnnxSession(runtime, model);
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  fail[0]!(new Error('out of memory'));
  await expect(first).rejects.toThrow('out of memory');
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  const session = { run: vi.fn(), release: vi.fn() };
  finish[1]!(session);
  expect(await second).toBe(session);
});

it('runs on a graphics card when there is one, and on the CPU when it fails', async () => {
  vi.resetModules();
  const info = { vendor: 'nvidia', architecture: 'turing', description: '' };
  vi.stubGlobal('navigator', {
    gpu: { requestAdapter: async () => ({ info }) },
  });
  try {
    const { createOnnxSession } = await import('@/plugins/ocr/onnxRuntime');
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error('device lost'))
      .mockResolvedValue({ run: vi.fn(), release: vi.fn() });
    const runtime = {
      env: { wasm: {} },
      InferenceSession: { create },
    } as unknown as OnnxRuntime;
    await createOnnxSession(runtime, new ArrayBuffer(1));
    const providers = create.mock.calls.map(([, options]) => options.executionProviders);
    expect(providers).toEqual([['webgpu', 'wasm'], ['wasm']]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('reads again on the CPU after the graphics card is lost during a run', async () => {
  vi.resetModules();
  const info = { vendor: 'nvidia', architecture: 'turing', description: '' };
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ info }) } });
  try {
    const { createOnnxSession } = await import('@/plugins/ocr/onnxRuntime');
    const run = vi.fn().mockRejectedValueOnce(new Error('device lost')).mockResolvedValue('text');
    const create = vi.fn(async (..._: unknown[]) => ({ run, release: vi.fn() }));
    const runtime = {
      env: { wasm: {} },
      InferenceSession: { create },
    } as unknown as OnnxRuntime;
    const model = new LazyModel(
      () => createOnnxSession(runtime, new ArrayBuffer(1)),
      (session) => session.release(),
    );
    expect(await model.use((session) => session.run({}))).toBe('text');
    expect(create.mock.calls.map(([, options]) => options)).toMatchObject([
      { executionProviders: ['webgpu', 'wasm'] },
      { executionProviders: ['wasm'] },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('waits for a run to finish before creating another session', async () => {
  let finishRun!: () => void;
  const run = vi.fn(() => new Promise<void>((resolve) => (finishRun = resolve)));
  const create = vi.fn(async () => ({ run, release: vi.fn() }));
  const runtime = {
    env: { wasm: {} },
    InferenceSession: { create },
  } as unknown as OnnxRuntime;
  const first = await createOnnxSession(runtime, new ArrayBuffer(1));
  const running = first.run({});
  const second = createOnnxSession(runtime, new ArrayBuffer(1));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(create).toHaveBeenCalledOnce();
  finishRun();
  await running;
  await second;
  expect(create).toHaveBeenCalledTimes(2);
});
