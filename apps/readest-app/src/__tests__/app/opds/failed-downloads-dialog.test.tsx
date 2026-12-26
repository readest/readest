// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { FailedDownloadsDialog } from '@/app/opds/components/FailedDownloadsDialog';
import { loadSubscriptionState, saveSubscriptionState } from '@/services/opds';
import type { OPDSSubscriptionState } from '@/services/opds/types';

dayjs.extend(relativeTime);

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

// One appService for every render: the dialog loads its state again
// whenever the reference changes.
vi.mock('@/context/EnvContext', () => {
  const env = { envConfig: {}, appService: {} };
  return { useEnv: () => env };
});

vi.mock('@/services/opds', () => ({
  loadSubscriptionState: vi.fn(),
  saveSubscriptionState: vi.fn(async () => {}),
}));

// A failed update (#8864): the entry is known, its recorded date is the
// copy in the library, and the failure carries the newer revision's date.
const failedUpdate = (): OPDSSubscriptionState => ({
  catalogId: 'c1',
  lastCheckedAt: 0,
  knownEntryIds: ['urn:uuid:novel'],
  entryUpdated: { 'urn:uuid:novel': '2026-12-10T10:00:00Z' },
  failedEntries: [
    {
      entryId: 'urn:uuid:novel',
      href: '/opds/download/7/epub/',
      title: 'Web Novel',
      updated: '2026-12-17T10:00:00Z',
      attempts: 1,
      lastAttemptAt: 0,
    },
  ],
});

const saved = () => vi.mocked(saveSubscriptionState).mock.calls.at(-1)![1] as OPDSSubscriptionState;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadSubscriptionState).mockImplementation(async () => failedUpdate());
});

afterEach(cleanup);

// Skipping must stick: with the old date left recorded, discovery offers the
// same revision again on the next check.
describe('FailedDownloadsDialog skipping a failed update (#8864)', () => {
  test.each(['Skip', 'Skip all'])('%s records the skipped revision', async (button) => {
    render(<FailedDownloadsDialog catalogId='c1' catalogName='Shelf' onClose={() => {}} />);
    // The dialog renders without an `open` attribute, which the role query
    // reads as hidden.
    fireEvent.click(await screen.findByRole('button', { name: button, hidden: true }));

    await waitFor(() => expect(saveSubscriptionState).toHaveBeenCalled());
    expect(loadSubscriptionState).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: button, hidden: true })).toBeNull();
    expect(saved().failedEntries).toEqual([]);
    expect(saved().knownEntryIds).toEqual(['urn:uuid:novel']);
    expect(saved().entryUpdated).toEqual({ 'urn:uuid:novel': '2026-12-17T10:00:00Z' });
  });
});
