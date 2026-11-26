import { expect, it, vi } from 'vitest';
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
  const runtime = { InferenceSession: { create } } as unknown as OnnxRuntime;
  const model = new ArrayBuffer(1);
  const weights = { path: 'model.data', data: new ArrayBuffer(1) };
  const first = createOnnxSession(runtime, model, weights);
  const second = createOnnxSession(runtime, model);
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledWith(model, expect.objectContaining({ externalData: [weights] }));
  fail[0]!(new Error('out of memory'));
  await expect(first).rejects.toThrow('out of memory');
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  finish[1]!('session');
  expect(await second).toBe('session');
});
