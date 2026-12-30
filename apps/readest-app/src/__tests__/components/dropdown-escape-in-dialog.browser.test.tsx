/**
 * Escape closes an open dropdown menu inside a Dialog, not the Dialog. Dialog
 * closes on Escape from a listener on its box and stops the key there, so the
 * toggle's own handler never ran: with focus on the toggle, or on the Dialog
 * (where a click in WebKit leaves it), Escape closed the whole Dialog, such as
 * the Read Aloud sheet. A menu without onCancel, like Settings' menu, ignored
 * Escape on its items. Real keys in the real Dialog, hence a browser test.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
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
const { default: Dropdown } = await import('@/components/Dropdown');
const { default: Menu } = await import('@/components/Menu');
const { default: MenuItem } = await import('@/components/MenuItem');
const { DropdownProvider } = await import('@/context/DropdownContext');
const { default: SettingsSelect } = await import('@/components/settings/primitives/SettingsSelect');
const { default: FontDropdown } = await import('@/components/settings/FontDropDown');
const { default: HighlightColorsEditor } = await import(
  '@/components/settings/theme/HighlightColorsEditor'
);
const { eventDispatcher } = await import('@/utils/event');
await import('@/styles/globals.css');

const toggle = () => screen.getByRole('button', { name: 'More actions' });

describe('Escape on a dropdown menu inside a Dialog', () => {
  afterEach(() => {
    cleanup();
  });

  test.each([
    ['the toggle', () => toggle().focus()],
    ['a menu item', () => screen.getByRole('menuitem', { name: 'Download all' }).focus()],
    ['the Dialog', () => document.querySelector<HTMLElement>('dialog')!.focus()],
  ])('with focus on %s, closes the menu and leaves the Dialog open', async (_, focus) => {
    const onClose = vi.fn();
    render(
      <DropdownProvider>
        <Dialog isOpen title='Read Aloud' onClose={onClose}>
          <Dropdown label='More actions' toggleButton={<span>⋮</span>}>
            <Menu>
              <MenuItem label='Download all' onClick={() => {}} />
            </Menu>
          </Dropdown>
        </Dialog>
      </DropdownProvider>,
    );
    // Past the Dialog's own focus on open.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await userEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');

    focus();
    await userEvent.keyboard('{Escape}');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(onClose).not.toHaveBeenCalled();

    // With the menu closed, Escape closes the Dialog as before.
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// The reader's Appearance menu has a font list in it (#5296).
test('Escape in an open list inside a menu closes the list, then the menu', async () => {
  render(
    <DropdownProvider>
      <Dropdown label='More actions' toggleButton={<span>⋮</span>}>
        <Menu className='dropdown-content'>
          <SettingsSelect
            ariaLabel='Font'
            value='Bitter'
            onChange={() => {}}
            options={[
              { value: 'Bitter', label: 'Bitter' },
              { value: 'Roboto', label: 'Roboto' },
            ]}
          />
        </Menu>
      </Dropdown>
    </DropdownProvider>,
  );
  await userEvent.click(toggle());
  const select = screen.getByRole('combobox', { name: 'Font' });
  await userEvent.click(select);
  expect(select.matches(':open')).toBe(true);

  await userEvent.keyboard('{Escape}');
  expect(select.matches(':open')).toBe(false);
  expect(toggle().getAttribute('aria-expanded')).toBe('true');

  await userEvent.keyboard('{Escape}');
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  cleanup();
});

// Menus that aren't built on Dropdown have to answer before the Dialog too.
describe('Escape on a menu without Dropdown inside a Dialog', () => {
  afterEach(() => {
    cleanup();
  });

  const openDialog = async (children: React.ReactNode) => {
    const onClose = vi.fn();
    render(
      <Dialog isOpen title='Settings' onClose={onClose}>
        <div style={{ paddingTop: 200 }}>{children}</div>
      </Dialog>,
    );
    // Past the Dialog's own focus on open.
    await new Promise((resolve) => setTimeout(resolve, 150));
    return onClose;
  };
  const pressEscape = () => userEvent.keyboard('{Escape}');
  const pressBack = () =>
    act(() => void eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' }));

  const names = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ option: `Font ${i + 1}` }));
  const fontMenu = (fonts: number, systemFonts: number) =>
    openDialog(
      <FontDropdown
        selected='Font 1'
        options={names(fonts)}
        moreOptions={names(systemFonts).map(({ option }) => ({ option: `System ${option}` }))}
        onSelect={() => {}}
        onGetFontFamily={(option) => option}
      />,
    );
  const fontButton = () => document.querySelector<HTMLElement>('.dropdown > button')!;
  const menuShown = () => {
    const menu = document.querySelector<HTMLElement>('.dropdown-content')!;
    const { display, visibility } = getComputedStyle(menu);
    return display !== 'none' && visibility === 'visible';
  };

  test.each([
    // Font Category's menu is short, without the search field and the system fonts.
    ['a click', 2, 0, () => userEvent.click(fontButton())],
    ['a click, for a long list', 10, 5, () => userEvent.click(fontButton())],
    [
      'Tab',
      10,
      5,
      async () => {
        while (document.activeElement !== fontButton()) await userEvent.tab();
      },
    ],
    [
      'a click, then its search field',
      10,
      5,
      async () => {
        await userEvent.click(fontButton());
        await userEvent.fill(screen.getByRole('searchbox'), 'font 1');
      },
    ],
    [
      'a click, then System Fonts',
      10,
      5,
      async () => {
        await userEvent.click(fontButton());
        await userEvent.click(screen.getByText('System Fonts'));
      },
    ],
  ])('closes a font menu opened by %s, then the Dialog', async (_how, fonts, systemFonts, open) => {
    const onClose = await fontMenu(fonts, systemFonts);
    await open();
    expect(menuShown()).toBe(true);

    await pressEscape();
    expect(onClose, 'the Dialog stays open').not.toHaveBeenCalled();
    expect(menuShown()).toBe(false);
    expect(document.activeElement).toBe(fontButton());

    await pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('a font menu closed by Escape opens again', async () => {
    await fontMenu(10, 5);
    await userEvent.click(fontButton());
    await pressEscape();
    expect(menuShown()).toBe(false);
    await userEvent.click(fontButton());
    expect(menuShown()).toBe(true);

    await pressEscape();
    await userEvent.keyboard('{Enter}');
    expect(menuShown()).toBe(true);

    await pressEscape();
    await userEvent.tab();
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(fontButton());
    expect(menuShown()).toBe(true);
  });

  test('Back closes a font menu, then the Dialog', async () => {
    const onClose = await fontMenu(10, 5);
    await userEvent.click(fontButton());
    pressBack();
    expect(onClose, 'the Dialog stays open').not.toHaveBeenCalled();
    expect(menuShown()).toBe(false);
    pressBack();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  const Colors = ({ onLabels = () => {} }: { onLabels?: () => void }) => (
    <HighlightColorsEditor
      customHighlightColors={{
        red: '#f00',
        yellow: '#ff0',
        green: '#0f0',
        blue: '#00f',
        violet: '#80f',
      }}
      userHighlightColors={[]}
      defaultHighlightLabels={{}}
      highlightOpacity={0.3}
      onCustomHighlightColorsChange={() => {}}
      onUserHighlightColorsChange={() => {}}
      onDefaultHighlightLabelsChange={onLabels}
      onOpacityChange={() => {}}
    />
  );
  const drafts = () =>
    screen.queryAllByPlaceholderText<HTMLInputElement>('Name').map((field) => field.value);

  test.each([
    ['Escape', pressEscape],
    ['Back', pressBack],
  ])('%s closes one of two name fields, the one opened last', async (_key, press) => {
    await openDialog(<Colors />);
    await userEvent.click(screen.getByRole('button', { name: 'Yellow' }));
    await userEvent.fill(screen.getByPlaceholderText('Name'), 'Places');
    // By keyboard, as a click outside closes the first
    screen.getByRole('button', { name: 'Red' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(drafts()).toHaveLength(2);

    await press();
    expect(drafts()).toEqual(['Places']);
    await press();
    expect(drafts()).toEqual([]);
  });

  test.each([
    ['Escape', pressEscape],
    ['Back', pressBack],
  ])('%s closes the color picker opened after a name field, then the field', async (_key, press) => {
    const onClose = await openDialog(<Colors />);
    await userEvent.click(screen.getByRole('button', { name: 'Yellow' }));
    await userEvent.fill(screen.getByPlaceholderText('Name'), 'Places');
    screen.getAllByRole('button', { name: 'Edit color' })[0]!.focus();
    await userEvent.keyboard('{Enter}');
    const picker = () => document.querySelector('.react-colorful');
    expect(picker()).toBeTruthy();

    await press();
    expect(picker()).toBeNull();
    expect(drafts()).toEqual(['Places']);
    await press();
    expect(drafts()).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('Escape in an open list beside a name field closes the list only', async () => {
    await openDialog(
      <>
        <Colors />
        <SettingsSelect
          ariaLabel='Ruler Style'
          value='line'
          onChange={() => {}}
          options={[
            { value: 'line', label: 'Line' },
            { value: 'box', label: 'Box' },
          ]}
        />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Red' }));
    await userEvent.fill(screen.getByPlaceholderText('Name'), 'Characters');
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Ruler Style' });
    select.focus();
    await userEvent.keyboard(' ');
    expect(select.matches(':open')).toBe(true);

    await pressEscape();
    expect(select.matches(':open')).toBe(false);
    expect(drafts()).toEqual(['Characters']);
  });

  test.each([
    ['Escape', pressEscape],
    ['Back', pressBack],
  ])("%s closes the field for a highlight color's name, then the Dialog", async (_key, press) => {
    const onLabels = vi.fn();
    const onClose = await openDialog(<Colors onLabels={onLabels} />);
    const label = screen.getByRole('button', { name: 'Red' });
    await userEvent.click(label);
    await userEvent.fill(screen.getByPlaceholderText('Name'), 'Characters');

    await press();
    expect(onClose, 'the Dialog stays open').not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText('Name')).toBeNull();
    expect(onLabels).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(label);

    await press();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
