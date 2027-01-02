// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';

import DeleteConfirmAlert from '@/components/DeleteConfirmAlert';
import en from '../../../public/locales/en/translation.json';

// Keys translated with a count, so a test can check their English plural forms.
const countedKeys = vi.hoisted(() => new Set<string>());
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, options?: { count: number }) => {
    if (!options) return s;
    countedKeys.add(s);
    return s.replace('{{count}}', String(options.count));
  },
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

  it.each([false, true])('confirms a device-only removal (purge chosen before: %s)', (purged) => {
    const onConfirmDeviceOnly = vi.fn();
    const { onConfirm } = setup({ deviceOnlyCount: 3, onConfirmDeviceOnly });

    if (purged) fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('radio', { name: 'Remove from Device Only' }));
    expect(screen.getByRole('heading', { name: 'Confirm Removal' })).toBeTruthy();
    // A device-only removal cannot also purge.
    const purge = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Purge all reading data',
    });
    expect(purge.disabled).toBe(true);
    expect(purge.checked).toBe(false);
    // Nor is it a delete: the delete count gives way to the device-only option's count.
    const message = screen.getByText('Are you sure to delete the selected book?');
    expect(message.className).toContain('invisible');

    const confirm = screen.getByText('Remove').closest('button')!;
    fireEvent.click(confirm);
    expect(onConfirmDeviceOnly).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('selects either scope without confirming when Enter is pressed on it', () => {
    const onConfirmDeviceOnly = vi.fn();
    const { onConfirm } = setup({ deviceOnlyCount: 3, onConfirmDeviceOnly });

    const device = screen.getByRole<HTMLInputElement>('radio', { name: 'Remove from Device Only' });
    const library = screen.getByRole<HTMLInputElement>('radio', {
      name: 'Remove from Cloud & Device',
    });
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
        name: 'Remove from Cloud & Device',
        description: 'Delete the selected books from your library, including any cloud copies.',
        checked: true,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('radio', {
        name: 'Remove from Device Only',
        description: 'Remove the downloaded files of 3 book(s) and keep them in the cloud.',
        checked: false,
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledWith(false);
    expect(onConfirmDeviceOnly).not.toHaveBeenCalled();
  });

  // #8150: the mock above leaves "book(s)" in place; real English drops it
  // only when the key has plural forms in en/translation.json.
  it('counts the device-only books with English plural forms', () => {
    countedKeys.clear();
    setup({ deviceOnlyCount: 3, onConfirmDeviceOnly: vi.fn() });
    const plurals = en as Record<string, string>;
    expect(countedKeys.size).toBeGreaterThan(0);
    for (const key of countedKeys) {
      expect(plurals[`${key}_one`], key).toBeTruthy();
      expect(plurals[`${key}_other`], key).toBeTruthy();
    }
  });
});
