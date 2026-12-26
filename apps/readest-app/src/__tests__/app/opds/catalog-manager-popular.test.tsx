// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { CatalogManager } from '@/app/opds/components/CatalogManager';
import { DropdownProvider } from '@/context/DropdownContext';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

// Marks every looked-up string, so a description rendered without `_()` shows
// up in English.
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => `[fr] ${key}`,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('@/context/EnvContext', () => {
  const env = { envConfig: {}, appService: { isOnlineCatalogsAccessible: true } };
  return { useEnv: () => env };
});

vi.mock('@/services/opds', () => ({
  loadSubscriptionState: vi.fn(async () => ({ lastCheckedAt: 0, failedEntries: [] })),
  deleteSubscriptionState: vi.fn(),
}));

vi.mock('@/services/sync/replicaPublish', () => ({ publishReplicaUpsert: vi.fn() }));

afterEach(() => {
  cleanup();
});

describe('CatalogManager popular catalogs', () => {
  test('translates built-in descriptions before and after adding a catalog', async () => {
    useSettingsStore.setState({
      saveSettings: vi.fn(),
      settings: { opdsCatalogs: [] } as unknown as SystemSettings,
    } as unknown as ReturnType<typeof useSettingsStore.getState>);
    useCustomOPDSStore.setState({ catalogs: [], loading: false });

    render(
      <DropdownProvider>
        <CatalogManager />
      </DropdownProvider>,
    );

    const descriptions = [
      "World's largest collection of free ebooks",
      'Free and liberated ebooks, carefully produced for the true book lover',
      'Over 50,000 free ebooks',
      'Free ebooks from authors who have "unglued" their books',
      'Free public-domain books, comics, magazines and puzzles',
      'Free classic books in 22 languages',
    ];
    for (const description of descriptions) {
      expect(await screen.findByText(`[fr] ${description}`)).toBeTruthy();
    }

    for (const button of screen.getAllByText('[fr] Add')) fireEvent.click(button);
    expect(useCustomOPDSStore.getState().catalogs).toHaveLength(descriptions.length);
    for (const description of descriptions) {
      expect(screen.getByText(`[fr] ${description}`)).toBeTruthy();
    }

    act(() => {
      useCustomOPDSStore.getState().updateCatalog('redlectern', { description: 'Search' });
    });
    expect(screen.getByText('Search')).toBeTruthy();
  });
});
