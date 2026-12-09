/**
 * Tab stays inside a ModalPortal layer with a scrim (#8564): a confirmation, a
 * prompt, a modal of its own. The layer is a fixed overlay at the end of
 * `<body>`, so nothing makes the page behind it inert: Tab used to walk out to
 * the page, and to the Dialog beneath, while the layer stayed open. Native Tab
 * order only exists in a real browser, hence a browser test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from 'vitest/browser';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: {} }) }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    systemUIVisible: false,
    statusBarHeight: 0,
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));
vi.mock('@tauri-apps/plugin-haptics', () => ({ impactFeedback: vi.fn() }));

const { default: Dialog } = await import('@/components/Dialog');
const { default: ModalPortal } = await import('@/components/ModalPortal');
const { default: Alert } = await import('@/components/Alert');
await import('@/styles/globals.css');

const tab = (shift: boolean) => userEvent.keyboard(shift ? '{Shift>}{Tab}{/Shift}' : '{Tab}');

const walk = async (count: number, shift = false) => {
  const visited: Element[] = [];
  for (let i = 0; i < count; i++) {
    await tab(shift);
    visited.push(document.activeElement ?? document.body);
  }
  return visited;
};

// Dialog focuses itself 100 ms after opening unless focus is already inside.
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

const inLayer = (el: Element) => !!el.closest('[data-capture-blocking-overlay]');

// Everything that took focus outside the layer, even for a moment.
let strays: string[] = [];
const recordStray = (event: FocusEvent) => {
  const target = event.target as Element;
  if (!inLayer(target)) strays.push(target.textContent || target.ariaLabel || target.tagName);
};

const confirmation = (
  <ModalPortal>
    <Alert title='Delete Statistics' message='Sure?' onCancel={vi.fn()} onConfirm={vi.fn()} />
  </ModalPortal>
);

describe('a ModalPortal layer keeps Tab inside (#8564)', () => {
  beforeEach(() => {
    strays = [];
  });
  afterEach(() => {
    document.removeEventListener('focusin', recordStray);
    cleanup();
  });

  for (const shift of [false, true]) {
    it(`goes round the layer over the page (${shift ? 'Shift+Tab' : 'Tab'})`, async () => {
      const { rerender } = render(<button type='button'>Delete Statistics</button>);
      screen.getByRole('button', { name: 'Delete Statistics' }).focus();
      document.addEventListener('focusin', recordStray);
      rerender(
        <>
          <button type='button'>Delete Statistics</button>
          {confirmation}
        </>,
      );
      // It takes focus as it opens.
      expect(inLayer(document.activeElement!)).toBe(true);

      const visited = await walk(6, shift);

      expect(strays).toEqual([]);
      expect(visited.map((el) => el.textContent)).toEqual(
        expect.arrayContaining(['Cancel', 'Confirm']),
      );
    });
  }

  it('goes round the layer over an open Dialog', async () => {
    const dialog = (
      <Dialog isOpen title='Reading Statistics' onClose={vi.fn()}>
        <button type='button'>Delete Statistics</button>
      </Dialog>
    );
    const { rerender } = render(dialog);
    await settle();
    screen.getByRole('button', { name: 'Delete Statistics' }).focus();
    document.addEventListener('focusin', recordStray);
    rerender(
      <>
        {dialog}
        {confirmation}
      </>,
    );

    await walk(5);
    await walk(5, true);

    expect(strays).toEqual([]);
  });

  it('keeps a Tab from a field that stops its own keydown', async () => {
    // GroupingModal's name editor stops keydown in React's capture phase.
    render(
      <>
        <ModalPortal>
          <button type='button'>Cancel</button>
          <input aria-label='Group Name' onKeyDownCapture={(e) => e.stopPropagation()} />
        </ModalPortal>
        <button type='button'>Behind</button>
      </>,
    );
    screen.getByRole('textbox', { name: 'Group Name' }).focus();
    document.addEventListener('focusin', recordStray);

    await tab(false);

    expect(strays).toEqual([]);
    expect(document.activeElement?.textContent).toBe('Cancel');
  });

  it('brings back a Tab the browser still sends outside', async () => {
    // The inert button looks like a Tab stop ahead, but the browser skips it,
    // as macOS WebKit skips buttons by default: Shift+Tab lands on the field
    // behind, which comes before the layer at the end of <body>.
    render(
      <>
        <input aria-label='Search behind' />
        <ModalPortal>
          <div inert>
            <button type='button'>Skipped</button>
          </div>
          <input aria-label='Passphrase' />
        </ModalPortal>
      </>,
    );
    screen.getByRole('textbox', { name: 'Passphrase' }).focus();

    await tab(true);

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Passphrase' }));
  });

  it('gives focus back to what opened it when it closes', async () => {
    const opener = <button type='button'>Delete Statistics</button>;
    const { rerender } = render(opener);
    screen.getByRole('button', { name: 'Delete Statistics' }).focus();
    rerender(
      <>
        {opener}
        {confirmation}
      </>,
    );
    expect(inLayer(document.activeElement!)).toBe(true);

    rerender(opener);

    expect(document.activeElement?.textContent).toBe('Delete Statistics');
  });

  it('gives focus back to the opener when a field inside focuses itself', async () => {
    // AppLockDialog's PIN field sets autoFocus, which React applies before effects run.
    const opener = <button type='button'>Lock</button>;
    const { rerender } = render(opener);
    screen.getByRole('button', { name: 'Lock' }).focus();
    rerender(
      <>
        {opener}
        <ModalPortal>
          <input aria-label='PIN' autoFocus />
        </ModalPortal>
      </>,
    );
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'PIN' }));

    rerender(opener);

    expect(document.activeElement?.textContent).toBe('Lock');
  });

  it('shows where focus is when it opens from the keyboard', async () => {
    const Opener = () => {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type='button' onClick={() => setOpen(true)}>
            Delete Statistics
          </button>
          {open && confirmation}
        </>
      );
    };
    render(<Opener />);
    screen.getByRole('button', { name: 'Delete Statistics' }).focus();

    await userEvent.keyboard('{Enter}');

    const layer = document.activeElement as HTMLElement;
    expect(inLayer(layer)).toBe(true);
    expect(layer.matches(':focus-visible')).toBe(true);
    expect(getComputedStyle(layer).boxShadow).not.toBe('none');
  });

  it('leaves focus alone in a layer with no scrim, such as a menu', async () => {
    render(
      <>
        <button type='button'>More</button>
        <ModalPortal showOverlay={false}>
          <button type='button'>Menu item</button>
        </ModalPortal>
      </>,
    );
    screen.getByRole('button', { name: 'More' }).focus();

    await tab(false);

    expect(document.activeElement?.textContent).toBe('Menu item');
    await tab(false);
    expect(inLayer(document.activeElement!)).toBe(false);
  });
});
