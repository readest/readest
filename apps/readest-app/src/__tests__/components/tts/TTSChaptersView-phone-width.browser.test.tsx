/**
 * The Offline Audio summary line, measured with real layout.
 *
 * On a phone the sheet is the screen's width less its 16px sides. The summary
 * ("0 of 3 chapters offline · 3.01 MB") shared one row with the Clear all and
 * Cancel all buttons, so it wrapped and left "MB" alone on a second line. The
 * batch actions are now in a menu, and the summary and its button keep one
 * line on a phone and in the 420px desktop panel.
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts ? Object.entries(opts).reduce((s, [k, v]) => s.replace(`{{${k}}}`, String(v)), key) : key,
}));

import TTSChaptersView from '@/app/reader/components/tts/TTSChaptersView';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';
import type { DownloadChapter } from '@/services/tts/downloadChapters';
import type { TTSDownloadItem } from '@/store/ttsDownloadStore';

const chapters: DownloadChapter[] = [
  { key: 'a', label: 'Chapter 1: A Short Start', depth: 0, startSection: 0, endSection: 1 },
  { key: 'b', label: 'Chapter 2: The Long Road', depth: 0, startSection: 1, endSection: 2 },
  { key: 'c', label: 'Chapter 3: A Short End', depth: 0, startSection: 2, endSection: 3 },
];

const downloading: TTSDownloadItem = {
  id: 'book:b',
  bookHash: 'book',
  chapterKey: 'b',
  label: 'b',
  startSection: 1,
  endSection: 2,
  status: 'in_progress',
  done: 377,
  total: 501,
  createdAt: 0,
  priority: 10,
};

// The reporter's state: one chapter downloading, so Clear all and Cancel all
// (1) both show next to the summary.
const downloads: UseTTSDownloadsResult = {
  supported: true,
  chapters,
  statuses: new Map([
    [1, { total: 501, recorded: 377, packed: false, pinned: true, active: true }],
  ]),
  cacheBytes: 3.01 * 1024 * 1024,
  clearing: false,
  items: [downloading],
  itemFor: (chapter) => (chapter.key === 'b' ? downloading : undefined),
  downloadChapter: vi.fn(),
  downloadAll: vi.fn(),
  cancelChapter: vi.fn(),
  cancelAll: vi.fn(),
  clearDownloads: vi.fn(),
  statusOf: (chapter) => (chapter.key === 'a' ? 'partial' : 'none'),
  refresh: vi.fn(),
};

// The sheet's content box: the phone sheet spans the screen, the desktop panel
// is 420px wide; both have 16px sides.
const renderAt = async (viewport: number, sheetWidth: number) => {
  await page.viewport(viewport, 800);
  render(
    <div style={{ width: sheetWidth - 32 }}>
      <TTSChaptersView downloads={downloads} activeSectionIndex={0} isEink={false} />
    </div>,
  );
  const summary = screen.getByText(/chapters offline/);
  const lineHeight = parseFloat(getComputedStyle(summary).lineHeight);
  return { summary, lineHeight };
};

describe('Offline Audio summary', () => {
  afterEach(() => cleanup());

  test.each([
    ['a 360px phone', 360, 360],
    ['a 411px phone', 411, 411],
    ['the desktop panel', 1024, 420],
  ])('keeps one line with its actions on %s', async (_name, viewport, sheet) => {
    const { summary, lineHeight } = await renderAt(viewport, sheet);
    const text = summary.getBoundingClientRect();
    expect(text.height).toBeLessThan(lineHeight * 1.5);
    expect(summary.scrollWidth).toBeLessThanOrEqual(summary.clientWidth);
    const actions = screen.getByRole('button', { name: 'More actions' }).getBoundingClientRect();
    expect(actions.top).toBeLessThan(text.bottom);
    expect(actions.bottom).toBeGreaterThan(text.top);
    // The menu button sits over the chapters' download buttons.
    const badge = screen.getByLabelText(/^Stop downloading:/).getBoundingClientRect();
    expect(
      Math.abs(actions.left + actions.width / 2 - (badge.left + badge.width / 2)),
    ).toBeLessThan(1);
  });
});
