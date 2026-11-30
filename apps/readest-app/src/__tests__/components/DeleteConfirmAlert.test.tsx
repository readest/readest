// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';

import DeleteConfirmAlert from '@/components/DeleteConfirmAlert';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, options?: { count: number }) =>
    options ? s.replace('{{count}}', String(options.count)) : s,
}));

// The wrapped <Alert> calls useKeyDownActions, which reads these.
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: null }),
}));

vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));

afterEach(() => cleanup());

const setup = (props?: Partial<React.ComponentProps<typeof DeleteConfirmAlert>>) => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <DeleteConfirmAlert
      title='Confirm Deletion'
      message='Are you sure to delete the selected book?'
      showPurgeToggle
      onCancel={onCancel}
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { onConfirm, onCancel };
};

describe('DeleteConfirmAlert purge toggle', () => {
  it('renders the purge toggle OFF by default and confirms without purging', () => {
    const { onConfirm } = setup();

    const toggle = screen.getByRole('checkbox') as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    const confirm = screen.getByText('Delete').closest('button')!;
    expect(confirm.className).toContain('btn-warning');

    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it('escalates to a destructive purge when the toggle is turned on', () => {
    const { onConfirm } = setup();

    const toggle = screen.getByRole('checkbox') as HTMLInputElement;
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);

    const confirm = screen.getByText('Purge & Delete').closest('button')!;
    expect(confirm.className).toContain('btn-error');

    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it('omits the toggle and always confirms without purging when showPurgeToggle is false', () => {
    const { onConfirm } = setup({ showPurgeToggle: false });

    expect(screen.queryByRole('checkbox')).toBeNull();

    fireEvent.click(screen.getByText('Delete').closest('button')!);
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it('invokes onCancel from the Cancel button', () => {
    const { onCancel } = setup();
    fireEvent.click(screen.getByText('Cancel').closest('button')!);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('DeleteConfirmAlert removal scope', () => {
  // #7318: the bulk delete offers "Remove from Device Only" for the selected
  // books that have a cloud copy.
  it('omits scope choices unless some books can be removed from the device', () => {
    setup({ deviceOnlyCount: 0, onConfirmDeviceOnly: vi.fn() });
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('confirms a device-only removal when that scope is selected', () => {
    const onConfirmDeviceOnly = vi.fn();
    const { onConfirm } = setup({ deviceOnlyCount: 3, onConfirmDeviceOnly });

    fireEvent.click(screen.getByRole('radio', { name: 'Remove from Device Only' }));
    expect(screen.getByRole('heading', { name: 'Confirm Removal' })).toBeTruthy();
    // A device-only removal cannot also purge, so the purge toggle goes away.
    expect(screen.queryByRole('checkbox', { name: 'Purge all reading data' })).toBeNull();
    // Nor is it a delete: the delete count gives way to the device-only option's count.
    expect(screen.queryByText('Are you sure to delete the selected book?')).toBeNull();

    const confirm = screen.getByText('Remove').closest('button')!;
    fireEvent.click(confirm);
    expect(onConfirmDeviceOnly).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('selects either scope without confirming when Enter is pressed on it', () => {
    const onConfirmDeviceOnly = vi.fn();
    const { onConfirm } = setup({ deviceOnlyCount: 3, onConfirmDeviceOnly });

    const device = screen.getByRole<HTMLInputElement>('radio', { name: 'Remove from Device Only' });
    const library = screen.getByRole<HTMLInputElement>('radio', { name: 'Delete from Library' });
    fireEvent.keyDown(device, { key: 'Enter' });
    expect(device.checked).toBe(true);
    fireEvent.keyDown(library, { key: 'Enter' });
    expect(library.checked).toBe(true);
    expect(device.checked).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onConfirmDeviceOnly).not.toHaveBeenCalled();
  });

  it('explains both scopes and defaults to deleting from the library', () => {
    const onConfirmDeviceOnly = vi.fn();
    const { onConfirm } = setup({ deviceOnlyCount: 3, onConfirmDeviceOnly });

    expect(screen.getByRole('radiogroup', { name: 'Removal scope' })).toBeTruthy();
    expect(
      screen.getByRole('radio', {
        name: 'Delete from Library',
        description: 'Delete the selected books from your library, including any cloud copies.',
        checked: true,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('radio', {
        name: 'Remove from Device Only',
        description: 'Remove downloaded files for 3 book(s) and keep the books in your library.',
        checked: false,
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledWith(false);
    expect(onConfirmDeviceOnly).not.toHaveBeenCalled();
  });
});
