import { cleanup, render, screen } from '@testing-library/react';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WatchedFoldersPane from '@/app/library/components/WatchedFoldersPane';
import { FailedDownloadsDialog } from '@/app/opds/components/FailedDownloadsDialog';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/components/ModalPortal', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
dayjs.extend(relativeTime);
vi.mock('@/services/opds', () => ({
  loadSubscriptionState: vi.fn(async () => ({
    failedEntries: [
      {
        entryId: 'entry-english',
        title: "A Room of One's Own and Three Guineas, with other essays",
        href: 'https://catalog.example.com/books/room.epub',
        attempts: 2,
        lastAttemptAt: 1,
      },
      {
        entryId: 'entry-arabic',
        title: 'غرفة تخص المرء وحده ومقالات أخرى عن الكتابة والنساء',
        href: 'https://catalog.example.com/books/arabic.epub',
        attempts: 1,
        lastAttemptAt: 1,
      },
    ],
    knownEntryIds: [],
  })),
  saveSubscriptionState: vi.fn(async () => undefined),
}));
await import('@/styles/globals.css');
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
});

const expectStartVisible = (line: HTMLElement) => {
  const first = document.createRange();
  first.setStart(line.firstChild!, 0);
  first.setEnd(line.firstChild!, 1);
  const box = line.getBoundingClientRect();
  expect(line.scrollWidth).toBeGreaterThan(line.clientWidth);
  expect(first.getBoundingClientRect().left).toBeGreaterThanOrEqual(box.left - 0.5);
  expect(first.getBoundingClientRect().right).toBeLessThanOrEqual(box.right + 0.5);
};

const renderFolder = (name: string, dir: 'ltr' | 'rtl', width = 220) => {
  render(
    <div dir={dir} style={{ width }}>
      <WatchedFoldersPane
        folders={[{ path: `/books/${name}`, flatten: false }]}
        onBack={vi.fn()}
        onUnwatch={vi.fn()}
        onSetFlatten={vi.fn()}
      />
    </div>,
  );
  return screen.getByText(name);
};

const renderFailedDownloads = async (catalogName: string, dir: 'ltr' | 'rtl') => {
  render(
    <div dir={dir} style={{ width: 390 }}>
      <FailedDownloadsDialog catalogId='catalog' catalogName={catalogName} onClose={vi.fn()} />
    </div>,
  );
  return screen.findByText(catalogName);
};

// A single-line name in the other script than the UI's is cut at its own end,
// so its first character stays on screen, as library titles already are.
describe('single-line catalog and source names', () => {
  it.each([
    ['rtl', 'Standard Ebooks Catalog With A Long Name'],
    ['ltr', 'مكتبة الكتب العربية الطويلة جدا للقراءة والبحث'],
  ] as const)('keeps the start of a watched folder name visible in a %s UI', async (dir, name) => {
    await page.viewport(390, 844);
    expectStartVisible(renderFolder(name, dir));
  });

  it.each([
    [
      'rtl',
      'Standard Ebooks Catalog With A Long Name And Many More Books',
      "A Room of One's Own and Three Guineas, with other essays",
    ],
    [
      'ltr',
      'مكتبة الكتب العربية الطويلة جدا للقراءة والبحث والدراسة',
      'غرفة تخص المرء وحده ومقالات أخرى عن الكتابة والنساء',
    ],
  ] as const)('keeps the start of failed-download names visible in a %s UI', async (dir, catalogName, entryTitle) => {
    await page.viewport(390, 844);
    expectStartVisible(await renderFailedDownloads(catalogName, dir));
    expectStartVisible(screen.getByText(entryTitle));
  });

  it.each([
    ['rtl', 'Books', 'right'],
    ['ltr', 'كتب', 'left'],
  ] as const)('aligns a short folder name with a %s UI', async (dir, name, side) => {
    await page.viewport(390, 844);
    const line = renderFolder(name, dir, 400);
    const text = document.createRange();
    text.selectNodeContents(line);
    const box = line.getBoundingClientRect();

    expect(text.getBoundingClientRect().width).toBeLessThan(box.width - 20);
    expect(text.getBoundingClientRect()[side]).toBeCloseTo(box[side], 0);
  });
});
