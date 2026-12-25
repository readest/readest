// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { deleteImage } from '@/services/imageService';
import type { FileSystem } from '@/types/system';

describe('deleteImage', () => {
  test('removes the bundle dir of an image that was never downloaded', async () => {
    const fs = {
      exists: vi.fn(async () => false),
      removeFile: vi.fn(async () => {
        throw new Error('No such file or directory');
      }),
      removeDir: vi.fn(async () => {}),
    } as unknown as FileSystem;

    await deleteImage(fs, { name: 'paper', bundleDir: 'bundle', path: 'bundle/paper.png' });

    expect(fs.removeFile).not.toHaveBeenCalled();
    expect(fs.removeDir).toHaveBeenCalledWith('bundle', 'Images', true);
  });
});
