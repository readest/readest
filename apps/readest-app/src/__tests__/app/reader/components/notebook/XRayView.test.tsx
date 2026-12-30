// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const h = vi.hoisted(() => ({
  xray: null as unknown,
  available: true,
  selfHosted: false,
  openQuote: vi.fn(),
  openMention: vi.fn(),
  updateXRay: vi.fn(),
  stopXRayUpdate: vi.fn(),
  clearBookXRay: vi.fn(),
  getBookMentions: vi.fn(),
  spoilerFree: true,
  envConfig: {},
  saveViewSettings: vi.fn(),
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: h.envConfig }) }));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: h.saveViewSettings }));
vi.mock('@/utils/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/access')>()),
  isSelfHosted: () => h.selfHosted,
}));
// No layout here: every item is in view.
vi.mock('react-virtuoso', () => ({
  Virtuoso: ({
    totalCount,
    itemContent,
  }: {
    totalCount: number;
    itemContent: (index: number) => React.ReactNode;
  }) =>
    Array.from({ length: totalCount }, (_, index) => <div key={index}>{itemContent(index)}</div>),
}));
vi.mock('@/services/xray/xrayService', async () => {
  const { create } = await import('zustand');
  return {
    useXRayStore: create(() => ({ updates: {}, revision: 0, lookup: null, isDocked: false })),
    getBookXRay: async () => h.xray,
    getBookMentions: h.getBookMentions,
    isXRayAvailable: () => h.available,
    useXRaySpoilerFree: () => h.spoilerFree,
    isXRaySpoilerFree: () => h.spoilerFree,
    forgetShelfXRay: vi.fn(),
    openQuote: h.openQuote,
    openMention: h.openMention,
    updateXRay: h.updateXRay,
    stopXRayUpdate: h.stopXRayUpdate,
    clearBookXRay: h.clearBookXRay,
  };
});

import XRayStatus from '@/app/reader/components/annotator/XRayStatus';
import NotebookHeader from '@/app/reader/components/notebook/Header';
import { DropdownProvider } from '@/context/DropdownContext';
import XRayView from '@/app/reader/components/notebook/XRayView';
import { XRay } from '@/services/xray/snapshot';
import type { XRayData, XRayEntity } from '@/services/xray/types';
import { useXRayStore } from '@/services/xray/xrayService';
import { useReaderProgressStore } from '@/store/readerProgressStore';
import type { BookProgress } from '@/types/book';

const entity = (name: string, patch: Partial<XRayEntity> = {}): XRayEntity => ({
  name,
  type: 'character',
  aliases: [],
  description: `${name} lives here`,
  facts: [],
  quotes: [],
  ...patch,
});
const data: XRayData = {
  entities: [
    entity('Anna', { aliases: ['Mrs. Petrovna'] }),
    entity('Boris'),
    entity('Kazan', { type: 'location' }),
  ],
  relationships: [{ source: 'Anna', target: 'Boris', type: 'married to', quotes: [] }],
  events: [{ summary: 'They met', quotes: [{ text: 'We met', cfi: 'cfi-met' }] }],
};
const renderView = async () => {
  const view = render(<XRayView bookKey='hash-1' />);
  await act(async () => {});
  return view;
};
const renderHeader = async () => {
  render(
    <DropdownProvider>
      <NotebookHeader
        bookKey='hash-1'
        activeTab='xray'
        isPinned={false}
        handleClose={vi.fn()}
        handleTogglePin={vi.fn()}
      />
    </DropdownProvider>,
  );
  await act(async () => {});
};
/** Picks `item` in the header's More actions menu. */
const pick = (item: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
};

beforeEach(() => {
  const xray = new XRay();
  xray.add(data);
  h.xray = xray;
  h.available = true;
  h.selfHosted = false;
  h.spoilerFree = true;
  vi.clearAllMocks();
  h.getBookMentions.mockResolvedValue({ count: 0, mentions: [] });
  useXRayStore.setState({ updates: {}, revision: 0, lookup: null, isDocked: false });
});
afterEach(cleanup);

describe('XRayView', () => {
  it('takes the X-Ray lookups while it is on screen', async () => {
    const { unmount } = await renderView();
    expect(useXRayStore.getState().isDocked).toBe(true);
    unmount();
    expect(useXRayStore.getState().isDocked).toBe(false);
  });

  it('shows the entry of a pinned lookup, where it was mentioned, and what it links to', async () => {
    const mention = { text: 'Anna came in.', section: 1, offset: 4 };
    // Sentences that open with a quotation mark of their own, in three styles.
    const spoken = ['“Anna!” he said.', "'Anna,' he said.", '»Anna«, sagte er.'].map(
      (text, offset) => ({ text, section: 2, offset }),
    );
    h.getBookMentions.mockResolvedValue({ count: 12, mentions: [mention, ...spoken] });
    useXRayStore.setState({ lookup: { word: 'mrs. petrovna', id: 1 } });
    await renderView();
    expect(screen.queryByText('Boris')).toBeNull();
    expect(h.getBookMentions.mock.calls[0]![1]).toEqual(['Anna', 'Mrs. Petrovna']);
    expect(screen.getByText('Mentions · 12')).toBeTruthy();
    fireEvent.click(screen.getByText('“Anna came in.”'));
    expect(h.openMention).toHaveBeenCalledWith('hash-1', mention);
    for (const { text } of spoken) expect(screen.getByText(text)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Anna · married to · Boris' }));
    await act(async () => {});
    expect(screen.getByText('Boris lives here')).toBeTruthy();
    expect(screen.queryByText('Anna lives here')).toBeNull();
  });

  it('shows a lookup once: opened again, it starts on the full list (#8228)', async () => {
    useXRayStore.setState({ lookup: { word: 'Boris', id: 1 } });
    const first = await renderView();
    const search = () => screen.getByRole<HTMLInputElement>('searchbox');
    expect(search().value).toBe('Boris');
    fireEvent.change(search(), { target: { value: '' } });
    first.unmount();

    await renderView();
    expect(search().value).toBe('');
    expect(screen.getByText('Anna')).toBeTruthy();
    expect(screen.getByText('Boris')).toBeTruthy();
  });

  it('before the X-Ray is read, shows the mentions of a lookup until the tab closes (#8228)', async () => {
    h.xray = null;
    useXRayStore.setState({ lookup: { word: 'Boris', id: 1 } });
    const first = await renderView();
    expect(h.getBookMentions.mock.calls.map((call) => call[1])).toEqual([['Boris']]);
    first.unmount();

    h.getBookMentions.mockClear();
    await renderView();
    expect(h.getBookMentions).not.toHaveBeenCalled();
  });

  it('keeps a card open when the X-Ray is read further', async () => {
    const { container } = await renderView();
    const card = () => screen.getByText('Boris').closest('details')!;
    card().open = true;
    fireEvent(card(), new Event('toggle'));
    const further = new XRay();
    further.add(data);
    further.add({ entities: [entity('Carl')], relationships: [], events: [] });
    h.xray = further;
    await act(async () => useXRayStore.setState({ revision: 1 }));
    expect(screen.getByText('Carl')).toBeTruthy();
    expect(card().open).toBe(true);
    expect(container.querySelectorAll('details[open]')).toHaveLength(1);
  });

  it('browses by kind, and the timeline', async () => {
    await renderView();
    expect(screen.queryByText('Kazan')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Places 1' }));
    expect(screen.getByText('Kazan')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Timeline 1' }));
    expect(screen.getByText('They met')).toBeTruthy();
    fireEvent.click(screen.getByText('“We met”'));
    expect(h.openQuote).toHaveBeenCalledWith('hash-1', 'cfi-met');
  });

  it('offers to read the book, then to stop', async () => {
    h.xray = null;
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Update X-Ray' }));
    expect(h.updateXRay).toHaveBeenCalledWith('hash-1');
    act(() => useXRayStore.setState({ updates: { hash: { running: true } } }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(h.stopXRayUpdate).toHaveBeenCalledWith('hash-1');
  });

  it('says when reading on left a long catch-up to Update (#8360)', async () => {
    h.xray = null;
    await renderView();
    // There before the hint, so that a screen reader announces it.
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    act(() =>
      useXRayStore.setState({
        updates: { hash: { running: false, behind: { position: 0, location: 'cfi-page' } } },
      }),
    );
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toBe('X-Ray is behind your page. Update X-Ray to catch up.');
    act(() => useXRayStore.setState({ updates: { hash: { running: true } } }));
    expect(status.textContent).toBe('');
  });

  it.each([
    ['an empty tab', true],
    ['an X-Ray', false],
  ])('says under %s that Update found nothing to read, until the page turns', async (_, empty) => {
    const turnTo = (location: string) =>
      useReaderProgressStore.setState({
        progresses: { 'hash-1': { location } as BookProgress },
      });
    turnTo('cfi-page');
    onTestFinished(() => useReaderProgressStore.setState({ progresses: {} }));
    if (empty) h.xray = null;
    await renderView();
    const status = screen.getByRole('status');
    act(() =>
      useXRayStore.setState({ updates: { hash: { running: false, nothingNewAt: 'cfi-page' } } }),
    );
    expect(status.textContent).toBe('X-Ray has nothing new to read up to your page.');
    await act(async () => turnTo('cfi-next'));
    expect(status.textContent).toBe('');
  });

  // Once the book has an X-Ray, Update and Clear are in the Notebook header's
  // More actions menu, and the tab is the X-Ray's alone.
  it('updates from the header menu, then stops', async () => {
    await renderView();
    expect(screen.queryByRole('button', { name: 'Update X-Ray' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear X-Ray' })).toBeNull();
    await renderHeader();
    pick('Update X-Ray');
    expect(h.updateXRay).toHaveBeenCalledWith('hash-1');
    act(() => useXRayStore.setState({ updates: { hash: { running: true } } }));
    pick('Stop');
    expect(h.stopXRayUpdate).toHaveBeenCalledWith('hash-1');
  });

  // With the menu closed, a screen reader still hears that an update runs.
  it('says in the header while an update runs', async () => {
    await renderHeader();
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    act(() => useXRayStore.setState({ updates: { hash: { running: true } } }));
    expect(status.textContent).toBe('Updating X-Ray…');
  });

  // As the app's other menus do; Android's Back key comes in the same way.
  it('closes the header menu on Escape', async () => {
    await renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Update X-Ray' }), { key: 'Escape' });
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('still says at the end of the tab when an update fell behind or failed', async () => {
    await renderView();
    const status = screen.getByRole('status');
    act(() =>
      useXRayStore.setState({
        updates: {
          hash: {
            running: false,
            error: 'Failed',
            behind: { position: 0, location: 'cfi-page' },
          },
        },
      }),
    );
    expect(status.textContent).toBe('X-Ray is behind your page. Update X-Ray to catch up.');
    expect(screen.getByRole('alert').textContent).toBe('Failed');
  });

  // Since #8376 a Clear syncs, so other devices clear the X-Ray too.
  it('asks before clearing, and says so where devices that sync Book Data clear it too', async () => {
    await renderHeader();
    pick('Clear X-Ray');
    expect(h.clearBookXRay).toHaveBeenCalledWith(
      'hash-1',
      'Clear the X-Ray of this book?',
      'Clear the X-Ray of this book? Devices that sync Book Data will clear it too.',
    );
  });

  // Before, the tab offers Update in its middle, and there is nothing to clear.
  it('has no header menu before the book is read', async () => {
    h.xray = null;
    await renderHeader();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  // #8229: per book, the X-Ray can show the whole book instead of what was read.
  it('keeps to what was read until Spoiler-Free is switched off for the book', async () => {
    await renderView();
    const spoilerFree = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Spoiler-Free' });
    expect(spoilerFree.checked).toBe(true);
    fireEvent.click(spoilerFree);
    expect(h.saveViewSettings).toHaveBeenCalledWith(
      h.envConfig,
      'hash-1',
      'xraySpoilerFree',
      false,
      true,
      false,
    );
  });

  it('moves off a section that Spoiler-Free leaves empty', async () => {
    const whole = new XRay();
    whole.add({ ...data, entities: [...data.entities, entity('Logos', { type: 'term' })] });
    h.xray = whole;
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: /^Terms/ }));
    expect(screen.getByText('Logos')).toBeTruthy();

    // Switched on, the X-Ray up to the page has no terms.
    const read = new XRay();
    read.add(data);
    h.xray = read;
    await act(async () => useXRayStore.setState({ revision: 1 }));
    expect(screen.queryByRole('button', { name: /^Terms/ })).toBeNull();
    expect(
      screen.queryAllByRole('button', { pressed: true }).map((chip) => chip.textContent),
    ).toEqual([expect.stringMatching(/^Characters/)]);
    expect(screen.getByText('Anna')).toBeTruthy();
  });

  it('offers Spoiler-Free before anything is read, and says what Update reads', async () => {
    h.xray = null;
    h.spoilerFree = false;
    await renderView();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Spoiler-Free' }).checked).toBe(
      false,
    );
    expect(screen.getByText('X-Ray reads the whole book, spoilers included.')).toBeTruthy();
  });

  // Readest Cloud's AI asks for a session; a self-hosted server has none.
  it.each([
    [false, 'Sign in to use it.'],
    [true, 'Add an OpenAI-compatible service in AI Services to use it.'],
  ])('says what X-Ray needs when it has no AI (self-hosted: %s)', async (selfHosted, hint) => {
    h.xray = null;
    h.available = false;
    h.selfHosted = selfHosted;
    await renderView();
    expect(screen.queryByRole('button', { name: 'Update X-Ray' })).toBeNull();
    expect(screen.getByText(hint)).toBeTruthy();
  });
});

describe('XRayStatus', () => {
  it('offers the update above the mentions of a name not in the X-Ray', async () => {
    const mentions = [1, 2, 3, 4, 5].map((n) => ({ text: `Clara ${n}.`, section: n, offset: 0 }));
    h.getBookMentions.mockResolvedValue({ count: 5, mentions });
    render(<XRayStatus bookKey='hash-1' word='Clara' />);
    await act(async () => {});
    const update = screen.getByRole('button', { name: 'Update X-Ray' });
    const first = screen.getByText('“Clara 1.”');
    expect(update.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
