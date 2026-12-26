/**
 * Rows of an icon, a label and a trailing control mirror in an RTL UI. The flex
 * order did, but `text-left` on the row kept its label at the left: next to the
 * chevron or the switch, away from its icon. A quota bar filled from the left.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
// One object for every render, as in the app: the panel's loads run when it changes.
vi.mock('@/context/EnvContext', () => {
  const env = { envConfig: {}, appService: { isDesktopApp: true } };
  return { useEnv: () => env };
});
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, o?: Record<string, unknown>) =>
    s.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? '')),
}));
vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: 'free', customizationPurchased: false }),
}));
vi.mock('@/store/settingsStore', () => {
  const store = () => ({
    settings: {},
    requestedSubPage: null,
    setRequestedSubPage: vi.fn(),
  });
  return { useSettingsStore: Object.assign(store, { getState: store }) };
});
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
  isWebAppPlatform: () => false,
}));
vi.mock('@/app/opds/components/CatalogManager', () => ({ CatalogManager: () => null }));

import '@/styles/globals.css';
import UserInfo from '@/app/user/components/UserInfo';
import Quota from '@/components/Quota';
import IntegrationsPanel from '@/components/settings/IntegrationsPanel';
import NumberInput from '@/components/settings/NumberInput';
import NavigationRow from '@/components/settings/primitives/NavigationRow';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
});

const renderIn = async (dir: 'ltr' | 'rtl', node: React.ReactNode) => {
  await page.viewport(900, 800);
  document.documentElement.dir = dir;
  render(<div style={{ width: 700 }}>{node}</div>);
};

const textRect = (el: Element) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect();
};

describe.each([
  ['rtl', 'right'],
  ['ltr', 'left'],
] as const)('in a %s UI', (dir, start) => {
  // Where the label's text begins, from the edge of the box it is aligned in.
  const offset = (label: string) => {
    const el = screen.getByText(label);
    return Math.abs(textRect(el)[start] - el.parentElement!.getBoundingClientRect()[start]);
  };

  it('puts a navigation row label at its start', async () => {
    await renderIn(dir, <NavigationRow title='Shortcuts' status='Saved' onClick={() => {}} />);
    expect(offset('Shortcuts')).toBeLessThan(1);
    expect(offset('Saved')).toBeLessThan(1);
  });

  it('puts every Integrations row label next to its icon', async () => {
    await renderIn(dir, <IntegrationsPanel />);
    // One of each kind of row: sync provider, sub-page, switch.
    for (const label of ['WebDAV', 'KOReader', 'Show on Discord']) {
      expect(offset(label), label).toBeLessThan(1);
    }
  });

  it('puts a number next to its buttons', async () => {
    await renderIn(
      dir,
      <NumberInput label='Columns' value={2} min={1} max={4} onChange={() => {}} />,
    );
    const align = getComputedStyle(screen.getByRole('textbox')).textAlign;
    expect(['end', start === 'right' ? 'left' : 'right']).toContain(align);
  });

  it('fills a quota bar from its start', async () => {
    await renderIn(
      dir,
      <Quota
        showProgress
        quotas={[{ name: 'Storage', tooltip: '', used: 1, total: 4, unit: 'GB' }]}
      />,
    );
    const bar = document.querySelector('.bg-green-500')!.getBoundingClientRect();
    const track = document.querySelector('.bg-base-300')!.getBoundingClientRect();
    expect(bar.width).toBeCloseTo(track.width / 4, 0);
    expect(bar[start]).toBeCloseTo(track[start], 0);
  });

  it('puts the account name next to the avatar', async () => {
    await renderIn(
      dir,
      <UserInfo
        avatarUrl={undefined}
        userFullName='Reader'
        userEmail='reader@example.com'
        planDetails={{ name: 'Free Plan', color: '' } as never}
      />,
    );
    expect(offset('Reader')).toBeLessThan(1);
  });
});
