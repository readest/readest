/**
 * KOSync, Readwise, S3, WebDAV, Audiobookshelf and BookOrbit follow DESIGN.md
 * (#8575): their text inputs take the settings cascade's 16px on phones, and
 * the Readwise and KOSync cards lay their rows out as the standard boxed list.
 */

import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import '@/styles/globals.css';

const h = vi.hoisted(() => {
  const settings: Record<string, unknown> = {};
  const store = { settings, setSettings: () => {}, saveSettings: async () => {} };
  const useSettingsStore = Object.assign(
    (selector?: (state: typeof store) => unknown) => (selector ? selector(store) : store),
    { getState: () => store },
  );
  const absState = {
    servers: [] as Record<string, unknown>[],
    updateServer: () => {},
    removeServer: () => {},
  };
  const useABSServerStore = Object.assign(
    (selector: (state: typeof absState) => unknown) => selector(absState),
    { getState: () => absState },
  );
  const libraryState = { library: [], setLibrary: () => {} };
  const useLibraryStore = Object.assign(
    (selector: (state: typeof libraryState) => unknown) => selector(libraryState),
    { getState: () => libraryState },
  );
  return { settings, useSettingsStore, absState, useABSServerStore, useLibraryStore };
});

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: {}, envConfig: { getAppService: async () => ({}) } }),
}));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: h.useSettingsStore }));
vi.mock('@/store/absServerStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useABSServerStore: h.useABSServerStore,
}));
vi.mock('@/store/libraryStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLibraryStore: h.useLibraryStore,
}));
vi.mock('@/services/audiobookshelf/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ABSClient: class {
    async getLibraries() {
      return [];
    }
  },
}));

const { default: KOSyncForm } = await import('@/components/settings/integrations/KOSyncForm');
const { default: ReadwiseForm } = await import('@/components/settings/integrations/ReadwiseForm');
const { default: S3Form } = await import('@/components/settings/integrations/S3Form');
const { default: WebDAVForm } = await import('@/components/settings/integrations/WebDAVForm');
const { default: ABSForm } = await import('@/components/settings/integrations/ABSForm');
const { default: BookOrbitForm } = await import('@/components/settings/integrations/BookOrbitForm');
const { BoxedList, SettingsRow, SettingsSelect, SettingsSwitchRow } = await import(
  '@/components/settings/primitives'
);

const kosyncConnected = {
  enabled: true,
  serverUrl: 'https://sync.example.com',
  username: 'alice',
  userkey: 'key',
  deviceId: 'device-1',
  deviceName: 'Readest',
  checksumMethod: 'binary',
  strategy: 'prompt',
};
const bookorbitConnected = {
  ...kosyncConnected,
  syncProgress: true,
  syncNotes: true,
  syncStats: true,
  syncBookStates: true,
};
const absServer = { id: 'abs-1', name: 'Home', url: 'http://abs.local:13378' };

const setSettings = (next: Record<string, unknown>) => {
  for (const key of Object.keys(h.settings)) delete h.settings[key];
  Object.assign(h.settings, { kosync: { enabled: false }, bookorbit: { enabled: false } }, next);
};

afterEach(() => {
  cleanup();
  h.absState.servers = [];
});

// Each sign-in or settings view, and how many text inputs the issue lists in it.
const inputViews: [string, number, () => Promise<HTMLElement>][] = [
  [
    'KOSync sign-in',
    3,
    async () => {
      setSettings({});
      return render(<KOSyncForm onBack={() => {}} />).container;
    },
  ],
  [
    'KOSync device name',
    1,
    async () => {
      setSettings({ kosync: kosyncConnected });
      return render(<KOSyncForm onBack={() => {}} />).container;
    },
  ],
  [
    'Readwise sign-in',
    2,
    async () => {
      setSettings({});
      return render(<ReadwiseForm onBack={() => {}} />).container;
    },
  ],
  [
    'S3 sign-in',
    5,
    async () => {
      setSettings({});
      return render(<S3Form />).container;
    },
  ],
  [
    'WebDAV sign-in',
    4,
    async () => {
      setSettings({});
      return render(<WebDAVForm />).container;
    },
  ],
  [
    'Audiobookshelf add server',
    3,
    async () => {
      setSettings({});
      return render(<ABSForm onBack={() => {}} />).container;
    },
  ],
  [
    'Audiobookshelf server',
    2,
    async () => {
      setSettings({});
      h.absState.servers = [absServer];
      const view = render(<ABSForm onBack={() => {}} />);
      await userEvent.click(await view.findByText('Home'));
      await view.findByText('All Servers');
      return view.container;
    },
  ],
  [
    'BookOrbit device name',
    1,
    async () => {
      setSettings({ bookorbit: bookorbitConnected });
      return render(<BookOrbitForm onBack={() => {}} />).container;
    },
  ],
];

describe('text inputs follow the settings cascade: 16px on a phone, 14px on desktop', () => {
  for (const [name, count, open] of inputViews) {
    test(name, async () => {
      for (const [width, size] of [
        [390, '16px'],
        [1024, '14px'],
      ] as const) {
        await page.viewport(width, 800);
        const container = await open();
        const inputs = [...container.querySelectorAll('input:not([type=checkbox])')];
        expect(inputs).toHaveLength(count);
        for (const input of inputs) {
          expect(getComputedStyle(input).fontSize, input.outerHTML).toBe(size);
        }
        cleanup();
      }
    });
  }
});

// Where each row sits inside its card, and how tall it is.
const rowGeometry = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('.card .min-h-14')].map((row) => {
    const card = row.closest('.card')!.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return { start: box.left - card.left, height: box.height };
  });

const inWidth = (children: ReactNode) => <div style={{ width: 600 }}>{children}</div>;

describe('settings card', () => {
  test('Readwise: lays its rows out as the standard boxed list', async () => {
    await page.viewport(1024, 768);
    setSettings({
      readwise: {
        enabled: true,
        accessToken: 'tok',
        includeCoverImage: true,
        baseUrl: 'https://readwise.example.com',
        lastSyncedAt: 0,
      },
    });
    const form = render(inWidth(<ReadwiseForm onBack={() => {}} />));
    const reference = render(
      inWidth(
        <BoxedList>
          <SettingsSwitchRow label='Sync Enabled' checked onChange={() => {}} />
          <SettingsSwitchRow label='Include Book Cover' checked onChange={() => {}} />
          <SettingsRow label='Custom URL'>
            <span>https://readwise.example.com</span>
          </SettingsRow>
        </BoxedList>,
      ),
    );
    const rows = rowGeometry(form.container);
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(rowGeometry(reference.container));
  });

  test('KOSync: lays its rows out as the standard boxed list', async () => {
    await page.viewport(1024, 768);
    setSettings({ kosync: kosyncConnected });
    const form = render(inWidth(<KOSyncForm onBack={() => {}} />));
    const select = (label: string) => (
      <SettingsRow label={label}>
        <SettingsSelect value='a' onChange={() => {}} options={[{ value: 'a', label: 'A' }]} />
      </SettingsRow>
    );
    const reference = render(
      inWidth(
        <BoxedList>
          <SettingsSwitchRow label='Sync Server Connected' checked onChange={() => {}} />
          {select('Sync Strategy')}
          {select('Checksum Method')}
          <SettingsSwitchRow label='Send Document Metadata' checked onChange={() => {}} />
          <SettingsRow label='Device Name'>
            <input className='input h-9' />
          </SettingsRow>
        </BoxedList>,
      ),
    );
    const rows = rowGeometry(form.container);
    expect(rows).toHaveLength(5);
    expect(rows).toEqual(rowGeometry(reference.container));
  });
});
