// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import GroupHeader from '@/app/library/components/GroupHeader';
import type { Book } from '@/types/book';
import { useSettingsStore } from '@/store/settingsStore';
import { LibraryGroupByType, type SystemSettings } from '@/types/settings';
import { eventDispatcher } from '@/utils/event';

// Stand-in for a non-English locale: keys the app ships translations for come
// back translated, everything else falls through to the key (i18next's
// key-as-content fallback).
const FAKE_LOCALE: Record<string, string> = {
  Status: 'Statut',
  'On hold': 'En pause',
};

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, values?: Record<string, string | number>) =>
    (FAKE_LOCALE[key] ?? key).replace(/{{(\w+)}}/g, (_, name) => String(values?.[name])),
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
}));

const routerStub = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
vi.mock('next/navigation', () => ({
  useRouter: () => routerStub,
}));

const navigateToLibraryMock = vi.fn();
vi.mock('@/utils/nav', () => ({
  navigateToLibrary: (...args: unknown[]) => navigateToLibraryMock(...args),
}));

const envStub = { appService: { isAndroidApp: false } };
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => envStub,
}));

const acquireBackKeyInterception = vi.fn();
const releaseBackKeyInterception = vi.fn();
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({ acquireBackKeyInterception, releaseBackKeyInterception }),
}));

afterEach(() => {
  envStub.appService.isAndroidApp = false;
  acquireBackKeyInterception.mockReset();
  releaseBackKeyInterception.mockReset();
  cleanup();
  navigateToLibraryMock.mockReset();
  window.history.replaceState(null, '', '/');
});

describe('GroupHeader back button', () => {
  // Regression for #4437: inside a series/author folder after a cold start, the
  // URL is just `?group=X` (groupBy comes from settings, not the URL). Deleting
  // `group` would leave an empty query, and `router.replace('/library')` with an
  // empty search silently no-ops under the Next.js 16.2 static export (same root
  // cause as #3782, fixed for the breadcrumb "All" button in #3832). The back
  // button must keep the query non-empty via the `group=` workaround so the
  // navigation actually commits.
  it('keeps a non-empty query when group is the only param', () => {
    window.history.replaceState(null, '', '?group=abc123');
    render(<GroupHeader groupBy={LibraryGroupByType.Series} groupName='My Series' />);

    fireEvent.click(screen.getByRole('button', { name: 'Back to library' }));

    expect(navigateToLibraryMock).toHaveBeenCalledTimes(1);
    const query = navigateToLibraryMock.mock.calls[0]![1] as string;
    expect(query).not.toBe('');
    const params = new URLSearchParams(query);
    expect(params.has('group')).toBe(true);
    expect(params.get('group')).toBe('');
  });

  it('preserves other params while clearing the group', () => {
    window.history.replaceState(null, '', '?groupBy=author&sort=title&group=abc123&shelf=recent');
    render(<GroupHeader groupBy={LibraryGroupByType.Author} groupName='Jane Doe' />);

    fireEvent.click(screen.getByRole('button', { name: 'Back to library' }));

    const query = navigateToLibraryMock.mock.calls[0]![1] as string;
    const params = new URLSearchParams(query);
    expect(params.get('groupBy')).toBe('author');
    expect(params.get('sort')).toBe('title');
    expect(params.has('shelf')).toBe(false);
    expect(params.get('group')).toBe('');
  });
});

describe('GroupHeader Android system Back', () => {
  // #7773: inside a series (or any virtual group) the page's breadcrumb Back
  // handler is off, because the group id is not a folder path. Without the
  // header taking Back, Android finished the activity and left Readest.
  it('intercepts Back and returns to the bookshelf like the header arrow', () => {
    envStub.appService.isAndroidApp = true;
    window.history.replaceState(null, '', '?sort=title&group=abc123&shelf=recent');
    render(<GroupHeader groupBy={LibraryGroupByType.Series} groupName='My Series' />);

    expect(acquireBackKeyInterception).toHaveBeenCalledTimes(1);
    const consumed = eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });

    expect(consumed).toBe(true);
    expect(navigateToLibraryMock).toHaveBeenCalledTimes(1);
    const params = new URLSearchParams(navigateToLibraryMock.mock.calls[0]![1] as string);
    expect(params.get('sort')).toBe('title');
    expect(params.has('shelf')).toBe(false);
    expect(params.get('group')).toBe('');

    cleanup();
    expect(releaseBackKeyInterception).toHaveBeenCalledTimes(1);
  });

  it('leaves Escape alone off Android', () => {
    window.history.replaceState(null, '', '?group=abc123');
    render(<GroupHeader groupBy={LibraryGroupByType.Series} groupName='My Series' />);

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(acquireBackKeyInterception).not.toHaveBeenCalled();
    expect(navigateToLibraryMock).not.toHaveBeenCalled();
  });
});

describe('GroupHeader group name', () => {
  it('translates the name of a localized (status) group', () => {
    render(<GroupHeader groupBy={LibraryGroupByType.Status} groupName='On hold' localized />);

    expect(screen.getByText('Statut:')).toBeTruthy();
    expect(screen.getByText('En pause')).toBeTruthy();
  });

  it('renders a user-authored name verbatim even when it collides with a UI key', () => {
    // A tag literally named "On hold" must not be translated.
    render(<GroupHeader groupBy={LibraryGroupByType.Tag} groupName='On hold' />);

    expect(screen.getByText('On hold')).toBeTruthy();
    expect(screen.queryByText('En pause')).toBeNull();
  });

  it("names a Calibre column group by the column's own name, untranslated (#8706)", () => {
    // A column the user named "Status" is not the built-in Status grouping.
    render(<GroupHeader groupBy='calibre:mystatus' columnName='Status' groupName='On hold' />);

    expect(screen.getByText('Status:')).toBeTruthy();
    expect(screen.queryByText('Statut:')).toBeNull();
    expect(screen.getByText('On hold')).toBeTruthy();
  });
});

describe('GroupHeader on a series', () => {
  const book = (seriesIndex: number | undefined, overrides: Partial<Book> = {}): Book => ({
    hash: `book-${seriesIndex}`,
    format: 'EPUB',
    title: `Book ${seriesIndex}`,
    author: '',
    createdAt: 1,
    updatedAt: 1,
    metadata: { title: '', author: '', language: 'en', series: 'My Series', seriesIndex },
    ...overrides,
  });
  const finished: Partial<Book> = { readingStatus: 'finished', updatedAt: 2 };
  const renderSeries = (books: Book[]) => {
    const onOpenBook = vi.fn();
    render(
      <GroupHeader
        groupBy={LibraryGroupByType.Series}
        groupName='My Series'
        books={books}
        onOpenBook={onOpenBook}
      />,
    );
    return onOpenBook;
  };

  it('shows how far the series is read and continues with the next book (#9241)', () => {
    const next = book(3);
    const onOpenBook = renderSeries([book(1, finished), next, book(2, finished), book(4)]);

    expect(screen.getByText('2 of 4 finished')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue #3' }));
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith(next);
  });

  it('offers to start a series nobody has opened yet', () => {
    const first = book(1);
    const onOpenBook = renderSeries([book(2), first]);

    fireEvent.click(screen.getByRole('button', { name: 'Start #1' }));
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith(first);
  });

  it('leaves out audiobooks whose server is not on this device, as the shelf does', () => {
    const hidden = { format: 'ABS' as const, filePath: 'abs://gone/item-1', ...finished };
    renderSeries([book(1, hidden), book(2, { ...hidden, readingStatus: 'unread' })]);
    expect(screen.getByText('0 of 0 finished')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Continue|Start/ })).toBeNull();
  });

  it('counts those audiobooks once their server is there', () => {
    renderSeries([book(1, { format: 'ABS', filePath: 'abs://late/item-1' })]);
    expect(screen.getByText('0 of 0 finished')).toBeTruthy();
    const absServers = [{ id: 'late', name: 'Late', url: 'http://localhost' }];
    act(() => useSettingsStore.setState({ settings: { absServers } as unknown as SystemSettings }));
    expect(screen.getByText('0 of 1 finished')).toBeTruthy();
  });

  it('continues a book without a number, and has no button once all is read', () => {
    renderSeries([book(undefined, { progress: [2, 9] })]);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    cleanup();

    renderSeries([book(1, finished)]);
    expect(screen.getByText('1 of 1 finished')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Continue|Start/ })).toBeNull();
  });

  it('keeps the plain header for the other groups', () => {
    render(<GroupHeader groupBy={LibraryGroupByType.Author} groupName='Jane Doe' />);
    expect(screen.getByText('Author:')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});
