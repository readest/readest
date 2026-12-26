/**
 * Hardcover and Pagebound follow DESIGN.md (#8572): a link candidate shows a
 * ring when it has keyboard focus, the sign-in inputs take the settings
 * cascade's 16px on phones, and the toggles sit in the standard boxed list.
 */

import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import '@/styles/globals.css';

const h = vi.hoisted(() => {
  const settings = {
    hardcover: { enabled: true, accessToken: 'tok', autoSync: true, lastSyncedAt: 0 },
    pagebound: {
      enabled: true,
      autoSync: true,
      refreshToken: 'refresh',
      lastSyncedAt: 0,
    } as Record<string, unknown>,
  };
  const store = { settings, setSettings: () => {}, saveSettings: async () => {} };
  const useSettingsStore = Object.assign(
    (selector?: (state: typeof store) => unknown) => (selector ? selector(store) : store),
    { getState: () => store },
  );
  const hardcoverCandidate = {
    bookId: 7,
    title: 'Project Hail Mary',
    authors: ['Andy Weir'],
    coverUrl: null,
    releaseYear: 2021,
    pages: null,
    readersCount: null,
    readable: true,
    onShelf: false,
  };
  const pageboundCandidate = {
    bookId: 7,
    uuid: 'u',
    title: 'Project Hail Mary',
    author: 'Andy Weir',
    coverUrl: null,
  };
  return { settings, useSettingsStore, hardcoverCandidate, pageboundCandidate };
});

vi.mock('@/components/Dialog', () => ({
  default: ({ title, children }: { title: string; children: ReactNode }) => (
    <div role='dialog' aria-label={title}>
      {children}
    </div>
  ),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: {}, envConfig: { getAppService: async () => ({}) } }),
}));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: h.useSettingsStore }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (state: unknown) => unknown) =>
    selector({
      getConfig: () => ({ updatedAt: 1 }),
      getBookData: () => ({ book: { hash: 'h', title: 'Project Hail Mary', format: 'EPUB' } }),
      setConfig: () => {},
      saveConfig: async () => {},
    }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('@/utils/nav', () => ({ navigateToHardcoverConnect: () => {} }));
vi.mock('@/services/hardcover/hardcoverOAuth', () => ({ revokeHardcoverTokens: async () => {} }));
vi.mock('@/services/hardcover', () => ({
  HardcoverClient: class {
    async searchBooks() {
      return [h.hardcoverCandidate];
    }
  },
  HardcoverSyncMapStore: class {},
  createHardcoverTokenStore: () => ({}),
  isHardcoverConnected: () => true,
  pickAutoMatch: () => null,
}));
vi.mock('@/services/pagebound', () => ({
  PageboundClient: class {
    async searchBooks() {
      return [h.pageboundCandidate];
    }
  },
  loginPagebound: async () => ({}),
}));

const { default: HardcoverForm } = await import('@/components/settings/integrations/HardcoverForm');
const { default: PageboundForm } = await import('@/components/settings/integrations/PageboundForm');
const { default: HardcoverLinkDialog } = await import(
  '@/app/reader/components/hardcover/HardcoverLinkDialog'
);
const { default: PageboundLinkDialog } = await import(
  '@/app/reader/components/pagebound/PageboundLinkDialog'
);
const { BoxedList, SettingsSwitchRow } = await import('@/components/settings/primitives');

afterEach(cleanup);

const tabTo = async (target: HTMLElement) => {
  for (let i = 0; i < 10 && document.activeElement !== target; i++) {
    await userEvent.keyboard('{Tab}');
  }
  expect(document.activeElement).toBe(target);
};

describe('link candidates', () => {
  for (const [name, Dialog] of [
    ['Hardcover', HardcoverLinkDialog],
    ['Pagebound', PageboundLinkDialog],
  ] as const) {
    test(`${name}: a candidate with keyboard focus shows a ring`, async () => {
      await page.viewport(1024, 768);
      const { findByText } = render(<Dialog bookKey='h-1' onClose={() => {}} />);
      const candidate = (await findByText('Project Hail Mary', { selector: 'span' })).closest(
        'button',
      )!;
      const unfocused = getComputedStyle(candidate).boxShadow;
      await tabTo(candidate);
      expect(candidate.matches(':focus-visible')).toBe(true);
      expect(getComputedStyle(candidate).boxShadow).not.toBe(unfocused);
    });
  }
});

describe('Pagebound sign-in inputs', () => {
  test('follow the settings cascade: 16px on a phone, 14px on desktop', async () => {
    h.settings.pagebound = { enabled: false, lastSyncedAt: 0 };
    try {
      for (const [width, size] of [
        [390, '16px'],
        [1024, '14px'],
      ] as const) {
        await page.viewport(width, 800);
        const { container, unmount } = render(<PageboundForm onBack={() => {}} />);
        const inputs = [...container.querySelectorAll('input')];
        expect(inputs).toHaveLength(2);
        for (const input of inputs) expect(getComputedStyle(input).fontSize).toBe(size);
        unmount();
      }
    } finally {
      h.settings.pagebound = {
        enabled: true,
        autoSync: true,
        refreshToken: 'refresh',
        lastSyncedAt: 0,
      };
    }
  });
});

// Where each toggle row sits inside its card, and how tall it is.
const rowGeometry = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('label:has(input[type=checkbox])')].map((row) => {
    const card = row.closest('.card')!.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return { start: box.left - card.left, end: card.right - box.right, height: box.height };
  });

describe('toggle card', () => {
  for (const [name, Form] of [
    ['Hardcover', HardcoverForm],
    ['Pagebound', PageboundForm],
  ] as const) {
    test(`${name}: lays its toggles out as the standard boxed list`, async () => {
      await page.viewport(1024, 768);
      const form = render(
        <div style={{ width: 600 }}>
          <Form onBack={() => {}} />
        </div>,
      );
      const reference = render(
        <div style={{ width: 600 }}>
          <BoxedList>
            <SettingsSwitchRow label='Sync Enabled' checked onChange={() => {}} />
            <SettingsSwitchRow label='Auto Sync' checked onChange={() => {}} />
          </BoxedList>
        </div>,
      );
      const rows = rowGeometry(form.container);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(rowGeometry(reference.container));
    });
  }
});
