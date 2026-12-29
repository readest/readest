// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

// The two-sided Page Curl (readest#10040) is a switch under Animation Style.
const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  isFixedLayout: false,
  isTauri: true,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobileApp: false } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => null,
    getViews: () => [],
    getViewSettings: () => state.settings,
    recreateViewer: vi.fn(),
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({ getBookData: () => ({ isFixedLayout: state.isFixedLayout }) }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: {} } }),
}));
vi.mock('@/hooks/useResetSettings', () => ({ useResetViewSettings: () => vi.fn() }));
vi.mock('@/hooks/useEinkMode', () => ({ useEinkMode: () => ({ applyEinkMode: vi.fn() }) }));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn(), saveSysSettings: vi.fn() }));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => state.isTauri,
  getInitializedAppService: () => null,
}));
vi.mock('@/utils/share', () => ({ canShareText: () => true }));
vi.mock('@/utils/telemetry', () => ({ optInTelemetry: vi.fn(), optOutTelemetry: vi.fn() }));
vi.mock('@/components/settings/PageTurnerSettings', () => ({ default: () => null }));

import ControlPanel from '@/components/settings/ControlPanel';
import { saveViewSettings } from '@/helpers/settings';

const show = (style: string) => {
  state.settings = { animated: true, pageTurnStyle: style, twoSidedPageCurl: false };
  render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
  return screen.queryByRole<HTMLInputElement>('checkbox', { name: /Two-Sided Page Curl/ });
};

afterEach(() => {
  cleanup();
  state.isFixedLayout = false;
  state.isTauri = true;
});

describe('Settings > Behavior > Two-Sided Page Curl', () => {
  it('is saved when switched on', () => {
    fireEvent.click(show('curl')!);
    const saved = [{}, 'test', 'twoSidedPageCurl', true, false, false];
    expect(saveViewSettings).toHaveBeenLastCalledWith(...saved);
  });

  it('is offered with Page Curl only, where the app can draw it', () => {
    for (const style of ['push', 'slide', 'flip']) {
      expect(show(style)).toBeNull();
      cleanup();
    }
    state.isFixedLayout = true;
    expect(show('curl')).toBeNull();
    cleanup();
    state.isFixedLayout = false;
    state.isTauri = false;
    expect(show('curl')).toBeNull();
  });
});
