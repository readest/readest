// @vitest-environment node
import { expect, test, vi } from 'vitest';

vi.mock('@/services/environment', () => ({
  default: {},
  isTauriAppPlatform: () => true,
}));

// The Tauri static export prerenders /reader in Node, which loads this module
// through the AI assistant, so it must load there without a window.
test('loads without a window and leaves no rejected promise behind', async () => {
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  try {
    await import('@/services/ai/bookIndexJobs');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rejections).toEqual([]);
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});
