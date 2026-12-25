import { beforeEach, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));

import { tauriDownload } from '@/utils/transfer';

const download = (signal?: AbortSignal) =>
  tauriDownload(
    'http://x/1.m4b',
    '/cache/1.m4b',
    undefined,
    undefined,
    undefined,
    true,
    false,
    signal,
  );
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);

beforeEach(() => invoke.mockReset());

// #9484
it('tells the app to stop the download it started', async () => {
  let fail = (_: string) => {};
  invoke.mockImplementation((command: string) =>
    command === 'download_file'
      ? new Promise((_, reject) => (fail = reject))
      : Promise.resolve(fail('the download was cancelled')),
  );
  const stop = new AbortController();
  const downloading = download(stop.signal);
  stop.abort();
  expect(calls('cancel_download')).toEqual([
    ['cancel_download', { id: calls('download_file')[0]![1].id }],
  ]);
  await expect(downloading).rejects.toBe('the download was cancelled');
});

it('starts none when it is cancelled already, and cancels none that is over', async () => {
  await expect(download(AbortSignal.abort())).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();

  invoke.mockResolvedValue({});
  const stop = new AbortController();
  await download(stop.signal);
  stop.abort();
  expect(calls('cancel_download')).toEqual([]);
});
