import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CoverScreenStatusResponse } from '@/utils/coverScreenBridge';

const device = vi.hoisted(() => ({
  isAndroidApp: true,
  status: null as CoverScreenStatusResponse | null,
}));
const saveSysSettings = vi.hoisted(() => vi.fn());
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isAndroidApp: device.isAndroidApp } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { coverScreenEnabled: false, coverScreenDim: 0, coverScreenFit: 'fit' },
  }),
}));
vi.mock('@/hooks/useCoverScreen', () => ({ useCoverScreenStatus: () => device.status }));
vi.mock('@/helpers/settings', () => ({ saveSysSettings }));

import CoverScreenSettings from '@/components/settings/CoverScreenSettings';

const toggle = () => screen.getByRole('checkbox') as HTMLInputElement;

afterEach(() => {
  cleanup();
  saveSysSettings.mockClear();
  device.isAndroidApp = true;
});

describe('CoverScreenSettings', () => {
  it('shows nothing outside the Android app', () => {
    device.isAndroidApp = false;
    expect(render(<CoverScreenSettings />).container.innerHTML).toBe('');
  });

  it('is greyed out, without its options, on a device with no outer screen', () => {
    device.status = { supported: false, status: 'unsupported' };
    render(<CoverScreenSettings />);
    expect(toggle().disabled).toBe(true);
    expect(screen.getByText('Not available on this device')).toBeTruthy();
    expect(screen.queryByText('Cover Screen Fit')).toBeNull();
  });

  it('can be turned on while the phone is folded, which unlocks its options', () => {
    device.status = { supported: true, status: 'unavailable' };
    render(<CoverScreenSettings />);
    const fit = screen.getByLabelText('Cover Screen Fit') as HTMLSelectElement;
    expect(fit.disabled).toBe(true);
    fireEvent.click(toggle());
    expect(saveSysSettings).toHaveBeenCalledWith({}, 'coverScreenEnabled', true);
    expect(fit.disabled).toBe(false);
    fireEvent.change(fit, { target: { value: 'crop' } });
    expect(saveSysSettings).toHaveBeenCalledWith({}, 'coverScreenFit', 'crop');
  });
});
