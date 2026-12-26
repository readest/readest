import { afterEach, expect, it, vi } from 'vitest';
import { LazyModel } from '@/plugins/ocr/lazyModel';
import { createOnnxSession, type OnnxRuntime } from '@/plugins/ocr/onnxRuntime';

const mockRuntime = (create: () => Promise<unknown>) =>
  ({ env: { wasm: {} }, InferenceSession: { create } }) as unknown as OnnxRuntime;

const loadWithGpu = () => {
  vi.resetModules();
  const info = { vendor: 'nvidia', architecture: 'turing', description: '' };
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ info }) } });
  return import('@/plugins/ocr/onnxRuntime');
};

afterEach(() => vi.unstubAllGlobals());

it('creates sessions one at a time, also after one that fails', async () => {
  const failed = Promise.withResolvers();
  const retry = Promise.withResolvers();
  const create = vi.fn().mockReturnValueOnce(failed.promise).mockReturnValueOnce(retry.promise);
  const runtime = mockRuntime(create);
  const model = new ArrayBuffer(1);
  const first = createOnnxSession(runtime, model);
  const second = createOnnxSession(runtime, model);
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  failed.reject(new Error('out of memory'));
  await expect(first).rejects.toThrow('out of memory');
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  const session = { run: vi.fn(), release: vi.fn() };
  retry.resolve(session);
  expect(await second).toBe(session);
});

it('runs on a graphics card when there is one, and on the CPU when it fails', async () => {
  const { createOnnxSession } = await loadWithGpu();
  const create = vi
    .fn()
    .mockRejectedValueOnce(new Error('device lost'))
    .mockResolvedValue({ run: vi.fn(), release: vi.fn() });
  await createOnnxSession(mockRuntime(create), new ArrayBuffer(1));
  const providers = create.mock.calls.map(([, options]) => options.executionProviders);
  expect(providers).toEqual([['webgpu', 'wasm'], ['wasm']]);
});

it('reads again on the CPU after the graphics card is lost during a run', async () => {
  const { createOnnxSession } = await loadWithGpu();
  const run = vi.fn().mockRejectedValueOnce(new Error('device lost')).mockResolvedValue('text');
  const create = vi.fn(async (..._: unknown[]) => ({ run, release: vi.fn() }));
  const runtime = mockRuntime(create);
  const model = new LazyModel(
    () => createOnnxSession(runtime, new ArrayBuffer(1)),
    (session) => session.release(),
  );
  expect(await model.use((session) => session.run({}))).toBe('text');
  expect(create.mock.calls.map(([, options]) => options)).toMatchObject([
    { executionProviders: ['webgpu', 'wasm'] },
    { executionProviders: ['wasm'] },
  ]);
});

it('waits for a run to finish before creating another session', async () => {
  const pending = Promise.withResolvers<void>();
  const run = vi.fn(() => pending.promise);
  const create = vi.fn(async () => ({ run, release: vi.fn() }));
  const runtime = mockRuntime(create);
  const first = await createOnnxSession(runtime, new ArrayBuffer(1));
  const running = first.run({});
  const second = createOnnxSession(runtime, new ArrayBuffer(1));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(create).toHaveBeenCalledOnce();
  pending.resolve();
  await running;
  await second;
  expect(create).toHaveBeenCalledTimes(2);
});
