/**
 * The font lists show each family in its own letters, from a font that the app
 * makes with only the characters of the family's name (font_preview.rs).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { CustomFont } from '@/styles/fonts';

const appService = {
  resolveFilePath: async (path: string, base: string) =>
    base === 'Fonts' ? `/data/Fonts/${path}` : path,
};
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService }) }));
vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string, protocol: string) =>
    `${protocol}://localhost/${encodeURIComponent(path)}`,
}));

import { useFontPreviews } from '@/hooks/useFontPreviews';
import { useCustomFontStore } from '@/store/customFontStore';

const font = (path: string, family: string, more = {}): CustomFont => ({
  id: path,
  name: family,
  path,
  family,
  ...more,
});
const styles = () => Array.from(document.head.querySelectorAll('style'));
const renderPreviews = async () => {
  const hook = renderHook(() => useFontPreviews());
  await act(async () => {});
  return hook;
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
  useCustomFontStore.setState({
    fonts: [
      font('ab/Song.ttf', '宋体 & A', { weight: 700 }),
      font('cd/Deleted.ttf', 'Deleted', { deletedAt: 1 }),
      font('ef/Cloud.ttf', 'Cloud', { unavailable: true }),
    ],
    folderFonts: { '/fonts': [font('/fonts/Kai.otf', '楷体')], '/gone': null },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it('asks for the letters of the name of each font on this device', async () => {
  const { unmount } = await renderPreviews();
  const css = styles()[0]!.textContent!;
  expect(css.match(/src: url\("[^"]+"\)/g)).toEqual([
    `src: url("fontpreview://localhost/${encodeURIComponent('/data/Fonts/ab/Song.ttf')}?text=${encodeURIComponent('宋体 & A')}")`,
    `src: url("fontpreview://localhost/${encodeURIComponent('/fonts/Kai.otf')}?text=${encodeURIComponent('楷体')}")`,
  ]);
  expect(css).toContain('font-weight: 700');
  // A book or a quote card must not get a font with the letters of its name only.
  expect(css.match(/font-family: .*/g)).toEqual([
    'font-family: "preview 宋体 & A";',
    'font-family: "preview 楷体";',
  ]);

  unmount();
  expect(styles()).toEqual([]);
});

it('does not reload the previews when a font is loaded for a book', async () => {
  await renderPreviews();
  const [style] = styles();
  await act(async () => {
    useCustomFontStore.getState().updateFont('ab/Song.ttf', { loaded: true, blobUrl: 'blob:1' });
  });
  expect(styles()).toHaveLength(1);
  expect(styles()[0]).toBe(style);

  await act(async () => {
    useCustomFontStore.getState().updateFont('ef/Cloud.ttf', { unavailable: undefined });
  });
  expect(styles()[0]!.textContent).toContain('preview Cloud');
});

it('leaves the web app alone', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
  await renderPreviews();
  expect(styles()).toEqual([]);
});
