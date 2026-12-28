// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

// The keydown hook pulls in EnvContext + device store; the measurement path we
// exercise here is independent of it, so stub it to a no-op ref.
vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: () => ({ current: null }),
}));

import SelectModeActions from '@/app/library/components/SelectModeActions';

// jsdom has no layout engine, so drive the ResizeObserver callback manually and
// fake the measured height via getBoundingClientRect.
let resizeCallback: ResizeObserverCallback | null = null;
beforeEach(() => {
  resizeCallback = null;
  global.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) {
      resizeCallback = cb;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const noop = () => {};
const baseProps = {
  selectedBooks: ['0123456789abcdef0123456789abcdef'],
  safeAreaBottom: 24,
  onOpen: noop,
  onGroup: noop,
  onTag: noop,
  onDetails: noop,
  onStatus: noop,
  onDownload: noop,
  onSend: noop,
  onDelete: noop,
  onCancel: noop,
};

const getAction = (label: string) => screen.getByText(label).closest('button') as HTMLButtonElement;

describe('SelectModeActions height reporting', () => {
  // Regression for #5175: the fixed bottom popup overlaps the last book in list
  // mode. The list reserves trailing space equal to the popup height, so the
  // popup must report how tall it actually is.
  it('reports its measured height so the shelf can reserve matching bottom space', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      height: 118,
    } as DOMRect);

    const onHeightChange = vi.fn();
    render(<SelectModeActions {...baseProps} onHeightChange={onHeightChange} />);

    expect(onHeightChange).toHaveBeenCalledWith(118);
  });

  it('resets the reserved space to 0 when the popup unmounts', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      height: 118,
    } as DOMRect);

    const onHeightChange = vi.fn();
    const { unmount } = render(
      <SelectModeActions {...baseProps} onHeightChange={onHeightChange} />,
    );
    onHeightChange.mockClear();

    unmount();

    expect(onHeightChange).toHaveBeenCalledWith(0);
  });

  it('re-reports when the popup is resized (e.g. wraps to two rows)', () => {
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 118 } as DOMRect);

    const onHeightChange = vi.fn();
    render(<SelectModeActions {...baseProps} onHeightChange={onHeightChange} />);
    onHeightChange.mockClear();

    rectSpy.mockReturnValue({ height: 176 } as DOMRect);
    resizeCallback?.([], {} as ResizeObserver);

    expect(onHeightChange).toHaveBeenCalledWith(176);
  });
});

// Bulk download (#5244): selecting a group is the only practical way to pull a
// few hundred books onto a new device.
describe('SelectModeActions tag', () => {
  it('opens tagging when the tag action is tapped', () => {
    const onTag = vi.fn();
    render(<SelectModeActions {...baseProps} onTag={onTag} />);

    fireEvent.click(getAction('Tag'));

    expect(onTag).toHaveBeenCalledTimes(1);
  });

  it('disables the tag action without a selection', () => {
    render(<SelectModeActions {...baseProps} selectedBooks={[]} />);

    expect(getAction('Tag').className).toContain('btn-disabled');
    // Natively disabled too, so keyboard activation cannot open it.
    expect(getAction('Tag').disabled).toBe(true);
  });
});

describe('SelectModeActions download', () => {
  it('queues the selection when the download action is tapped', () => {
    const onDownload = vi.fn();
    render(<SelectModeActions {...baseProps} canDownload onDownload={onDownload} />);

    fireEvent.click(getAction('Download'));

    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it('disables the download action when nothing in the selection is uploaded', () => {
    render(<SelectModeActions {...baseProps} canDownload={false} />);

    expect(getAction('Download').className).toContain('btn-disabled');
  });

  it('places tag right after group and download right after details', () => {
    render(<SelectModeActions {...baseProps} canDownload />);

    const labels = Array.from(document.querySelectorAll('button')).map((button) =>
      button.textContent?.trim(),
    );
    expect(labels).toEqual([
      'Open',
      'Group',
      'Tag',
      'Status',
      'Details',
      'Download',
      'Send',
      'Delete',
      'Cancel',
    ]);
  });
});

describe('SelectModeActions pack', () => {
  it('calls onPack when the pack action is clicked', () => {
    const onPack = vi.fn();
    render(<SelectModeActions {...baseProps} onPack={onPack} />);

    fireEvent.click(getAction('Pack'));

    expect(onPack).toHaveBeenCalledTimes(1);
  });

  it('disables the pack action when no books are selected', () => {
    const onPack = vi.fn();
    render(<SelectModeActions {...baseProps} selectedBooks={[]} onPack={onPack} />);

    expect(getAction('Pack').className).toContain('btn-disabled');
  });
});

describe('SelectModeActions audio download', () => {
  it('offers an Audio action that opens the library audio downloads', () => {
    const onOfflineAudio = vi.fn();
    render(
      <SelectModeActions {...baseProps} onHeightChange={noop} onOfflineAudio={onOfflineAudio} />,
    );
    fireEvent.click(getAction('Audio'));
    expect(onOfflineAudio).toHaveBeenCalledTimes(1);
  });
});

describe('SelectModeActions merge', () => {
  it('merges the selection when the merge action is clicked', () => {
    const onMerge = vi.fn();
    render(<SelectModeActions {...baseProps} onMerge={onMerge} canMerge />);

    fireEvent.click(getAction('Merge'));

    expect(onMerge).toHaveBeenCalledTimes(1);
  });

  it('grays out the merge action when the selection cannot be merged', () => {
    const onMerge = vi.fn();
    render(<SelectModeActions {...baseProps} onMerge={onMerge} />);

    fireEvent.click(getAction('Merge'));

    expect(getAction('Merge').className).toContain('btn-disabled');
    expect(getAction('Merge').disabled).toBe(true);
    expect(onMerge).not.toHaveBeenCalled();
  });
});
