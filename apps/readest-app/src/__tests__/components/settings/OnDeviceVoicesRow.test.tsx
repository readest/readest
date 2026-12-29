// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const engine = vi.hoisted(() => ({
  status: { supported: true, installed: false, size: 89_611_317 },
  inUse: false,
  calls: [] as { command: string; args?: Record<string, unknown> }[],
  // The install under way.
  progress: (_percent: number) => {},
  finish: (_error?: string) => {},
}));
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage = (_: number) => {};
  },
  invoke: async (command: string, args?: Record<string, unknown>) => {
    engine.calls.push({ command, args });
    if (command === 'neutts_status') return { ...engine.status };
    if (command === 'neutts_uninstall') {
      engine.status.installed = false;
      if (engine.inUse) throw 'in use';
    }
    if (command === 'cancel_download') engine.finish('cancelled');
    if (command !== 'neutts_install') return undefined;
    const channel = args!['onProgress'] as { onmessage: (percent: number) => void };
    engine.progress = (percent) => channel.onmessage(percent);
    return new Promise<void>((resolve, reject) => {
      engine.finish = (error) => {
        if (error) return reject(error);
        engine.status.installed = true;
        resolve();
      };
    });
  },
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
const platform = vi.hoisted(() => ({ isDesktopApp: true, isMobileApp: false }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: platform }) }));

import OnDeviceVoicesRow from '@/components/settings/OnDeviceVoicesRow';
import { useOnDeviceVoicesStore } from '@/store/onDeviceVoicesStore';
import { eventDispatcher } from '@/utils/event';

const commands = () => engine.calls.map(({ command }) => command);
const toast = vi.fn();

beforeEach(() => {
  engine.status = { supported: true, installed: false, size: 89_611_317 };
  engine.inUse = false;
  engine.calls = [];
  Object.assign(platform, { isDesktopApp: true, isMobileApp: false });
  useOnDeviceVoicesStore.setState({ status: null, progress: null });
  toast.mockClear();
  eventDispatcher.on('toast', toast);
});
afterEach(() => {
  eventDispatcher.off('toast', toast);
  cleanup();
});

describe('OnDeviceVoicesRow', () => {
  it('is not there without an engine for the device', async () => {
    engine.status.supported = false;
    const { container } = render(<OnDeviceVoicesRow />);
    await waitFor(() => expect(commands()).toEqual(['neutts_status']));
    expect(container.textContent).toBe('');
    platform.isDesktopApp = false;
    render(<OnDeviceVoicesRow />);
    expect(commands()).toEqual(['neutts_status']);
  });

  it('is there on a phone whose app has the engine', async () => {
    Object.assign(platform, { isDesktopApp: false, isMobileApp: true });
    render(<OnDeviceVoicesRow />);
    expect(await screen.findByText('Download')).toBeTruthy();
  });

  it('downloads only when asked, says how far it is, then offers to delete', async () => {
    render(<OnDeviceVoicesRow />);
    const download = await screen.findByText('Download');
    expect(screen.getByText(/85\.\d+ MB/)).toBeTruthy();
    expect(commands()).toEqual(['neutts_status']);

    fireEvent.click(download);
    act(() => engine.progress(42));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42');
    act(() => engine.finish());
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Download')).toBeTruthy();
    expect(commands()).toContain('neutts_uninstall');
  });

  it('goes on downloading with the panel closed, and can be cancelled', async () => {
    const { unmount } = render(<OnDeviceVoicesRow />);
    fireEvent.click(await screen.findByText('Download'));
    act(() => engine.progress(10));
    unmount();
    act(() => engine.progress(20));

    render(<OnDeviceVoicesRow />);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('20');
    fireEvent.click(screen.getByText('Cancel'));
    expect(await screen.findByText('Download')).toBeTruthy();
    const install = engine.calls.find(({ command }) => command === 'neutts_install')!;
    const cancel = engine.calls.find(({ command }) => command === 'cancel_download')!;
    expect(cancel.args!['id']).toBe(install.args!['id']);
    expect(toast).not.toHaveBeenCalled();
  });

  // The voices are gone all the same: the engine forgets them first.
  it('says so when a file cannot be deleted, and offers the download', async () => {
    engine.status.installed = true;
    engine.inUse = true;
    render(<OnDeviceVoicesRow />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Download')).toBeTruthy();
    expect(toast.mock.calls[0]![0].detail).toMatchObject({
      type: 'error',
      message: 'Failed to delete files',
    });
  });

  it('says so when the download fails', async () => {
    render(<OnDeviceVoicesRow />);
    fireEvent.click(await screen.findByText('Download'));
    await act(async () => engine.finish('offline'));
    expect(await screen.findByText('Download')).toBeTruthy();
    expect(toast.mock.calls[0]![0].detail).toMatchObject({
      type: 'error',
      message: 'Download failed',
    });
  });
});
