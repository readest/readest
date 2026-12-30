/**
 * FontDropdown's "System Fonts" sub-list is a nested daisyUI dropdown. It must
 * open only when the user activates the "System Fonts" row (daisyUI 4 showed it
 * alongside the parent list), and the parent list must keep a real width: the
 * rows are `w-full overflow-hidden`, so a shrink-to-fit menu collapses to 0px.
 */

import { describe, it, expect, afterEach, onTestFinished, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { page, userEvent } from 'vitest/browser';

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 20,
}));

const { default: FontDropdown } = await import('@/components/settings/FontDropDown');
await import('@/styles/globals.css');

afterEach(() => cleanup());

const renderDropdown = () => {
  const onSelect = vi.fn();
  render(
    <div style={{ padding: 400 }}>
      <FontDropdown
        family='sans-serif'
        selected='Roboto'
        options={[{ option: 'Roboto' }, { option: 'Noto Sans' }]}
        moreOptions={[{ option: 'Arial' }, { option: 'Avenir' }]}
        onSelect={onSelect}
        onGetFontFamily={(option) => option}
      />
    </div>,
  );
  const menus = document.querySelectorAll<HTMLElement>('.dropdown-content');
  return { onSelect, list: menus[0]!, subList: menus[1]! };
};

const visible = (el: HTMLElement) => getComputedStyle(el).visibility === 'visible';

describe('FontDropdown system fonts sub-list', () => {
  it('opens the sub-list only from the System Fonts row', async () => {
    const { onSelect, list, subList } = renderDropdown();
    expect(visible(list)).toBe(false);

    await page.elementLocator(document.querySelector('button.btn')!).click();
    expect(visible(list)).toBe(true);
    expect(list.getBoundingClientRect().width).toBeGreaterThan(100);
    expect(visible(subList)).toBe(false);

    await page.getByText('System Fonts').click();
    expect(visible(list)).toBe(true);
    expect(visible(subList)).toBe(true);
    // The sub-list sits beside the parent list with both bottom edges flush.
    expect(
      Math.abs(subList.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom),
    ).toBeLessThanOrEqual(1);
    expect(subList.getBoundingClientRect().right).toBeLessThan(list.getBoundingClientRect().left);

    await page.getByRole('button', { name: 'Avenir' }).click();
    expect(onSelect).toHaveBeenCalledWith('Avenir');
  });

  it.each(['ltr', 'rtl'])('points its arrow to the side it opens on in %s', async (dir) => {
    document.documentElement.dir = dir;
    onTestFinished(() => document.documentElement.removeAttribute('dir'));
    const { list, subList } = renderDropdown();
    await page.elementLocator(document.querySelector('button.btn')!).click();
    await page.getByText('System Fonts').click();
    const menu = list.getBoundingClientRect();
    const sub = subList.getBoundingClientRect();
    if (dir === 'ltr') expect(sub.right).toBeLessThan(menu.left);
    else expect(sub.left).toBeGreaterThan(menu.right);
    // The tip of the arrow is the middle one of its three points.
    const arrow = list.querySelector<SVGPolylineElement>('[aria-haspopup=listbox] polyline')!;
    const [end, tip] = Array.from(arrow.points, (point) => {
      return point.matrixTransform(arrow.getScreenCTM()!).x;
    });
    expect(tip! < end!).toBe(dir === 'ltr');
  });
});

describe('FontDropdown font search', () => {
  const fonts = (names: string[]) => names.map((option) => ({ option }));

  it('filters bundled and system fonts by name', async () => {
    const onSelect = vi.fn();
    render(
      <div style={{ padding: 400 }}>
        <FontDropdown
          family='serif'
          selected='Literata'
          options={fonts(['Literata', 'Lora', 'Merriweather', 'EB Garamond', 'Bitter'])}
          moreOptions={fonts(['Georgia', 'Garamond Premier', 'Palatino', 'Times', 'Baskerville'])}
          onSelect={onSelect}
          onGetFontFamily={(option) => option}
        />
      </div>,
    );
    await page.elementLocator(document.querySelector('button.btn')!).click();
    const search = page.getByRole('searchbox');
    expect(document.querySelector('input[type="search"]')).not.toBeNull();
    await search.fill('gara');

    const shown = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).map(
        (el) => el.textContent,
      );
    expect(shown()).toEqual(['EB Garamond', 'Garamond Premier']);
    expect(document.body.textContent).not.toContain('System Fonts');

    await page.getByRole('button', { name: 'Garamond Premier' }).click();
    expect(onSelect).toHaveBeenCalledWith('Garamond Premier');

    await search.fill('zzz');
    expect(shown()).toEqual([]);
    expect(document.body.textContent).toContain('No search results found');
  });

  it.each(['ltr', 'rtl'])('lines its icon and text up with the fonts in %s', async (dir) => {
    render(
      <div dir={dir} style={{ padding: 400 }}>
        <FontDropdown
          family='serif'
          selected='Lora'
          options={fonts(Array.from({ length: 10 }, (_, i) => (i ? `Font ${i}` : 'Lora')))}
          onSelect={() => {}}
          onGetFontFamily={(option) => option}
        />
      </div>,
    );
    await page.elementLocator(document.querySelector('button.btn')!).click();
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    const font = document.querySelector('[aria-label="Lora"]')!;
    const start = (el: Element) => {
      const { left, right } = el.getBoundingClientRect();
      const { paddingInlineStart, borderInlineStartWidth } = getComputedStyle(el);
      const inset = parseFloat(paddingInlineStart) + parseFloat(borderInlineStartWidth);
      return dir === 'rtl' ? right - inset : left + inset;
    };
    // The placeholder and the typed text start where the names do.
    expect(start(input)).toBe(start(font.querySelector('[title]')!));
    expect(start(input.parentElement!.querySelector('svg')!)).toBe(
      start(font.querySelector('svg')!),
    );
    expect(getComputedStyle(input).backgroundColor).toBe('rgba(0, 0, 0, 0)');
  });

  it.each([false, true])('shows on its icon that it has the focus, e-ink: %s', async (eink) => {
    if (eink) document.documentElement.setAttribute('data-eink', 'true');
    onTestFinished(() => document.documentElement.removeAttribute('data-eink'));
    render(
      <FontDropdown
        selected='Font 1'
        options={fonts(Array.from({ length: 10 }, (_, i) => `Font ${i + 1}`))}
        onSelect={() => {}}
        onGetFontFamily={(option) => option}
      />,
    );
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    // The icon is an unseen square and the magnifying glass.
    const strokes = () =>
      Array.from(input.parentElement!.querySelectorAll('svg path'), (path) => {
        return getComputedStyle(path).strokeWidth;
      });
    document.querySelector<HTMLElement>('button.btn')!.focus();
    expect(strokes()).toEqual(['0px', '0px']);
    input.focus();
    expect(strokes()).toEqual(['0px', '1px']);
  });

  it('clears the search with a button of its own', async () => {
    render(
      <div style={{ padding: 400 }}>
        <FontDropdown
          selected='Font 1'
          options={fonts(Array.from({ length: 10 }, (_, i) => `Font ${i + 1}`))}
          onSelect={() => {}}
          onGetFontFamily={(option) => option}
        />
      </div>,
    );
    await page.elementLocator(document.querySelector('button.btn')!).click();
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    const clear = page.getByRole('button', { name: 'Clear search' });
    expect(clear.query()).toBeNull();

    await page.getByRole('searchbox').fill('Font 7');
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
    // The browser's own button, blue in Chromium, would be at the end of the field.
    const { width, height, right, top } = input.getBoundingClientRect();
    // None of the field takes a tap for the button.
    expect(document.elementFromPoint(right - 1, top + height / 2)).toBe(input);
    await page.getByRole('searchbox').click({ position: { x: width - 10, y: height / 2 } });
    expect(input.value).toBe('Font 7');
    // Its icon ends where the separator below does.
    expect(clear.element().querySelector('svg')!.getBoundingClientRect().right).toBe(
      document.querySelector('hr')!.getBoundingClientRect().right,
    );

    await clear.click();
    expect(input.value).toBe('');
    expect(clear.query()).toBeNull();
    expect(document.querySelectorAll('[role="option"]').length).toBeGreaterThan(1);
    // The next search can be typed right away.
    expect(document.activeElement).toBe(input);
    expect(visible(document.querySelector<HTMLElement>('.dropdown-content')!)).toBe(true);
  });

  it('has no search field when every font fits', async () => {
    renderDropdown();
    await page.elementLocator(document.querySelector('button.btn')!).click();
    expect(document.querySelector('input[type="search"]')).toBeNull();
  });
});

describe('FontDropdown Override Book Font entry', () => {
  const openMenu = async (override?: React.ComponentProps<typeof FontDropdown>['override']) => {
    render(
      <div style={{ padding: 500 }}>
        <FontDropdown
          family='serif'
          selected='Font 1'
          options={Array.from({ length: 10 }, (_, i) => ({ option: `Font ${i + 1}` }))}
          moreOptions={[{ option: 'Arial' }]}
          onSelect={() => {}}
          onGetFontFamily={(option) => option}
          override={override}
        />
      </div>,
    );
    await page.elementLocator(document.querySelector('button.btn')!).click();
    return document.querySelector<HTMLElement>('.dropdown-content')!;
  };

  // The menu opens upward, so a taller one pushes the search field out of the
  // settings panel.
  it('makes the menu taller by no more than its separator', async () => {
    const plain = (await openMenu()).getBoundingClientRect();
    cleanup();
    const menu = (
      await openMenu({ checked: true, disabled: false, onToggle: () => {} })
    ).getBoundingClientRect();
    expect(menu.width).toBe(plain.width);
    expect(menu.height).toBeLessThanOrEqual(plain.height + 9);
  });

  it.each([true, false])('keeps its size while typing, with the entry: %s', async (entry) => {
    const menu = await openMenu(
      entry ? { checked: true, disabled: false, onToggle: () => {} } : undefined,
    );
    const before = menu.getBoundingClientRect().toJSON();
    await page.getByRole('searchbox').fill('font');
    expect(menu.getBoundingClientRect().toJSON()).toEqual(before);
  });

  it.each([
    ['Override Book Font', '[role=checkbox]'],
    ['System Fonts', '[aria-haspopup=listbox]'],
  ])('lays out %s like a font of the list', async (_name, entry) => {
    const menu = await openMenu({ checked: true, disabled: false, onToggle: () => {} });
    const layout = (entry: Element) => ({
      mark: entry.querySelector('svg')!.getBoundingClientRect().left,
      label: entry.querySelector('span:last-child')!.getBoundingClientRect().left,
      height: entry.getBoundingClientRect().height,
    });
    expect(layout(menu.querySelector(entry)!)).toEqual(
      layout(menu.querySelector('[aria-label="Font 1"]')!),
    );
  });

  it('is set apart from the fonts by a separator', async () => {
    const menu = await openMenu({ checked: false, disabled: false, onToggle: () => {} });
    const separator = menu.querySelector('hr:last-of-type')!.getBoundingClientRect();
    const systemFonts = menu.querySelector('[aria-haspopup=listbox]')!.getBoundingClientRect();
    const entry = menu.querySelector('[role=checkbox]')!.getBoundingClientRect();
    expect(separator.top).toBeGreaterThan(systemFonts.bottom);
    expect(separator.bottom).toBeLessThan(entry.top);
    expect(separator.width).toBe(entry.width);
  });

  it.each([false, true])('has the same separator as the search field, e-ink: %s', async (eink) => {
    if (eink) document.documentElement.setAttribute('data-eink', 'true');
    onTestFinished(() => document.documentElement.removeAttribute('data-eink'));
    const menu = await openMenu({ checked: false, disabled: false, onToggle: () => {} });
    const look = (line: Element) => {
      const { left, width, top, bottom } = line.getBoundingClientRect();
      const above = top - line.previousElementSibling!.getBoundingClientRect().bottom;
      const below = line.nextElementSibling!.getBoundingClientRect().top - bottom;
      return { left, width, above, below, border: getComputedStyle(line).borderTop };
    };
    const lines = Array.from(menu.querySelectorAll('hr'), look);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual(lines[1]);
    // Nothing else draws a line under the field.
    const field = menu.querySelector('input')!.parentElement!;
    expect(getComputedStyle(field).borderBottomWidth).toBe('0px');
  });

  it('keeps the menu open while it is used', async () => {
    const onToggle = vi.fn();
    const menu = await openMenu({ checked: false, disabled: false, onToggle });
    await page.getByText('Override Book Font').click();
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(visible(menu)).toBe(true);
  });
});

describe('FontDropdown in a scrolling panel', () => {
  // The button sits `above` px below the top of a panel `height` px tall, as in
  // the settings dialog, whose header hides whatever sticks out of the panel.
  const openMenu = async (above: number, height: number) => {
    render(
      <div data-testid='panel' style={{ marginTop: 60, height, overflowY: 'auto' }}>
        <div style={{ paddingTop: above, paddingLeft: 400, height: 2000 }}>
          <FontDropdown
            family='serif'
            selected='Font 1'
            options={Array.from({ length: 10 }, (_, i) => ({ option: `Font ${i + 1}` }))}
            moreOptions={Array.from({ length: 10 }, (_, i) => ({ option: `System ${i + 1}` }))}
            onSelect={() => {}}
            onGetFontFamily={(option) => option}
            override={{ checked: false, disabled: false, onToggle: () => {} }}
          />
        </div>
      </div>,
    );
    const button = document.querySelector('button.btn')!;
    await page.elementLocator(button).click();
    const [menu, subMenu] = document.querySelectorAll<HTMLElement>('.dropdown-content');
    return {
      menu: menu!,
      subMenu: subMenu!,
      button: button.getBoundingClientRect(),
      panel: document.querySelector('[data-testid=panel]')!.getBoundingClientRect(),
    };
  };

  const expectInside = (el: HTMLElement, panel: DOMRect) => {
    const rect = el.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(panel.top);
    expect(rect.bottom).toBeLessThanOrEqual(panel.bottom);
  };

  it.each([
    { where: 'above a button near the bottom', above: 440, height: 520 },
    { where: 'below a button near the top', above: 40, height: 520 },
    { where: 'over a button with room on neither side', above: 200, height: 460 },
    { where: 'with a shorter list in a low panel', above: 100, height: 300 },
  ])('opens $where', async ({ where, above, height }) => {
    const { menu, subMenu, button, panel } = await openMenu(above, height);
    expectInside(menu, panel);
    const rect = menu.getBoundingClientRect();
    if (where.startsWith('above')) expect(rect.bottom).toBeLessThanOrEqual(button.top);
    if (where.startsWith('below')) expect(rect.top).toBeGreaterThanOrEqual(button.bottom);
    // Only a panel too low for the whole menu costs it any fonts.
    const list = document.querySelector('[role="option"]')!.parentElement!.parentElement!;
    if (height > 300) expect(list.clientHeight).toBe(280);
    // Newly added fonts come first, under the search field.
    expectInside(document.querySelector<HTMLElement>('input[type="search"]')!, panel);
    expectInside(document.querySelector<HTMLElement>('[aria-label="Font 1"]')!, panel);

    await page.getByText('System Fonts').click();
    expect(visible(subMenu)).toBe(true);
    expectInside(subMenu, panel);
  });

  it('is placed anew when it opens again after Escape and a scroll', async () => {
    const { menu, panel } = await openMenu(440, 520);
    await userEvent.keyboard('{Escape}');
    expect(visible(menu)).toBe(false);
    document.querySelector('[data-testid=panel]')!.scrollTop = 400;
    await page.elementLocator(document.querySelector('button.btn')!).click();
    expect(visible(menu)).toBe(true);
    expectInside(menu, panel);
  });

  it('stays inside while a search is typed', async () => {
    const { menu, panel } = await openMenu(200, 460);
    await page.getByRole('searchbox').fill('font');
    expect(document.querySelectorAll('[role="option"]').length).toBeGreaterThan(0);
    expectInside(menu, panel);
  });
});
