import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OnScreenKeyboard from '@/components/OnScreenKeyboard';
import NumberInput from '@/components/settings/NumberInput';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

const keyboard = () => document.querySelector<HTMLElement>('.on-screen-keyboard');
const key = (name: string) => {
  const el = [...keyboard()!.querySelectorAll<HTMLElement>('[data-key]')].find(
    (k) => k.dataset['key'] === name,
  );
  if (!el) throw new Error(`no "${name}" key`);
  return el;
};
const tap = (...names: string[]) => {
  for (const name of names) {
    fireEvent.pointerDown(key(name));
    fireEvent.pointerUp(document.body);
  }
};
const letters = () =>
  [...keyboard()!.querySelectorAll<HTMLElement>('[data-key]')]
    .map((k) => k.dataset['key']!)
    .filter((k) => k.length === 1)
    .join('');

// A controlled field, as Readest's are: it shows what its change handler kept.
const Field = ({ initial = '', ...props }: { initial?: string } & Record<string, unknown>) => {
  const [value, setValue] = useState(initial);
  return (
    <input
      data-testid='field'
      value={value}
      onChange={(e) => setValue(e.target.value)}
      {...props}
    />
  );
};
const Note = () => {
  const [value, setValue] = useState('one');
  return <textarea data-testid='field' value={value} onChange={(e) => setValue(e.target.value)} />;
};

const open = (ui: React.ReactElement) => {
  const view = render(
    <>
      {ui}
      <OnScreenKeyboard />
    </>,
  );
  const field = view.getByTestId('field') as HTMLInputElement;
  act(() => field.focus());
  return field;
};

beforeEach(() => localStorage.setItem('i18nextLng', 'en'));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('OnScreenKeyboard', () => {
  it('shows while a text field has focus', () => {
    const field = open(<Field />);
    expect(keyboard()).not.toBeNull();
    act(() => field.blur());
    expect(keyboard()).toBeNull();
  });

  it('shows for a field that had focus before it mounted', () => {
    render(<Field autoFocus />);
    render(<OnScreenKeyboard />);
    expect(keyboard()).not.toBeNull();
  });

  it.each([
    ['a checkbox', <input key='c' type='checkbox' data-testid='field' />],
    ['a slider', <input key='r' type='range' data-testid='field' />],
    ['a read-only field', <input key='o' readOnly value='x' data-testid='field' />],
    ['a button', <button key='b' type='button' data-testid='field' />],
    ['a select', <select key='s' data-testid='field' />],
  ])('stays hidden for %s', (_name, ui) => {
    open(ui);
    expect(keyboard()).toBeNull();
  });

  it('closes with a field that is taken off the page', async () => {
    const view = render(<Field />);
    render(<OnScreenKeyboard />);
    act(() => view.getByTestId('field').focus());
    expect(keyboard()).not.toBeNull();
    await act(async () => view.unmount());
    expect(keyboard()).toBeNull();
  });

  it('types at the cursor, over a selection, and moves the cursor on', () => {
    const field = open(<Field initial='bok' />);
    field.setSelectionRange(1, 1);
    tap('o');
    expect(field.value).toBe('book');
    expect(field.selectionStart).toBe(2);
    field.setSelectionRange(0, 4);
    tap('t', 'e', 'a', ' ');
    expect(field.value).toBe('tea ');
  });

  it('deletes the selection, or the whole character before the cursor', () => {
    const field = open(<Field initial='ab😀c' />);
    field.setSelectionRange(4, 4);
    tap('Backspace');
    expect(field.value).toBe('abc');
    expect(field.selectionStart).toBe(2);
    field.setSelectionRange(0, 2);
    tap('Backspace');
    expect(field.value).toBe('c');
    tap('Backspace');
    expect(field.value).toBe('c');
  });

  it('keeps deleting while Backspace is held', () => {
    vi.useFakeTimers();
    try {
      const field = open(<Field initial='a long address' />);
      field.setSelectionRange(14, 14);
      fireEvent.pointerDown(key('Backspace'));
      act(() => void vi.advanceTimersByTime(5000));
      expect(field.value).toBe('');
      fireEvent.pointerUp(document.body);
      tap('a');
      act(() => void vi.advanceTimersByTime(5000));
      expect(field.value).toBe('a');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets go of a held key when another finger lands elsewhere', () => {
    vi.useFakeTimers();
    try {
      const field = open(<Field initial='abcdef' />);
      fireEvent.pointerDown(key('Backspace'));
      fireEvent.pointerDown(document.body);
      fireEvent.pointerUp(document.body);
      act(() => void vi.advanceTimersByTime(5000));
      expect(field.value).toBe('abcde');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps to the length the field allows', () => {
    const field = open(<Field initial='123' maxLength={4} />);
    field.setSelectionRange(3, 3);
    tap('symbols', '4', '5');
    expect(field.value).toBe('1234');
  });

  it('capitalizes one letter, or every letter once locked', () => {
    const field = open(<Field />);
    tap('Shift', 'A', 'b', 'Shift', 'Shift', 'C', 'D', 'Shift', 'e');
    expect(field.value).toBe('AbCDe');
  });

  it('submits the form of a field on Enter', () => {
    const submit = vi.fn((e: React.FormEvent) => e.preventDefault());
    open(
      <form onSubmit={submit}>
        <Field />
        <button type='submit'>Go</button>
      </form>,
    );
    tap('Enter');
    expect(submit).toHaveBeenCalledOnce();
  });

  it('applies a number setting on Enter, whose form has no button', () => {
    const onChange = vi.fn();
    const view = render(
      <>
        <NumberInput label='Font Size' value={16} min={1} max={120} onChange={onChange} />
        <OnScreenKeyboard />
      </>,
    );
    const field = view.container.querySelector('input')!;
    act(() => field.focus());
    field.setSelectionRange(0, 2);
    tap('2', '4', 'Enter');
    expect(field.value).toBe('24');
    expect(onChange).toHaveBeenLastCalledWith(24);
  });

  it('gives Enter to the field first, as a keyboard does', () => {
    const submit = vi.fn();
    const onKeyDown = vi.fn((e: React.KeyboardEvent) => {
      if (e.key === 'Enter') e.preventDefault();
    });
    open(
      <form onSubmit={submit}>
        <Field onKeyDown={onKeyDown} />
        <button type='submit'>Go</button>
      </form>,
    );
    tap('Enter');
    expect(onKeyDown).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
  });

  it('starts a new line on Enter in a note', () => {
    const field = open(<Note />);
    field.setSelectionRange(3, 3);
    tap('Enter', 't', 'w', 'o');
    expect(field.value).toBe('one\ntwo');
  });

  it("starts with the digits for a number, in the UI language's letters otherwise", () => {
    localStorage.setItem('i18nextLng', 'de-DE');
    const field = open(<Field />);
    expect(letters()).toMatch(/^qwertzuiopüasdfghjklöäyxcvbnmß/);
    tap('Shift', 'ẞ');
    expect(field.value).toBe('ẞ');
    cleanup();
    for (const props of [{ inputMode: 'numeric' }, { inputMode: 'decimal' }, { type: 'number' }]) {
      open(<Field {...props} />);
      expect(letters()).toMatch(/^1234567890/);
      cleanup();
    }
  });

  it('follows the UI language, which is known only once the settings have loaded', () => {
    const ui = (
      <>
        <Field />
        <OnScreenKeyboard />
      </>
    );
    const view = render(ui);
    localStorage.setItem('i18nextLng', 'pt-BR');
    view.rerender(ui);
    act(() => view.getByTestId('field').focus());
    expect(keyboard()!.textContent).toContain('Português');
  });

  it('has every ASCII sign, for passwords and addresses', () => {
    open(<Field />);
    const typed = letters();
    tap('symbols');
    const all = typed + typed.toUpperCase() + letters() + ' ';
    const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
    expect(ascii.filter((c) => !all.includes(c))).toEqual([]);
  });

  it('switches languages, and keeps the last one', () => {
    open(<Field />);
    expect(keyboard()!.textContent).toContain('English');
    tap('Language');
    expect(keyboard()!.textContent).toContain('Français');
    expect(letters()).toContain('azertyuiop');
    cleanup();
    open(<Field />);
    expect(keyboard()!.textContent).toContain('Français');
    for (const name of ['Deutsch', 'Español', 'Italiano', 'Português', 'English']) {
      tap('Language');
      expect(keyboard()!.textContent).toContain(name);
    }
  });

  it('hides without taking focus, and comes back on a tap on the field only', async () => {
    const field = open(<Field />);
    tap('Hide');
    expect(keyboard()).toBeNull();
    expect(document.activeElement).toBe(field);
    const lifted = () => act(() => new Promise<void>((done) => setTimeout(done)));
    await lifted();
    fireEvent.click(document.body);
    expect(keyboard()).toBeNull();
    fireEvent.click(field);
    expect(keyboard()).not.toBeNull();
  });

  it('keeps its taps from what closes on a tap outside', () => {
    const outside = vi.fn();
    const types = ['pointerdown', 'mousedown', 'touchstart', 'pointerup'];
    types.forEach((t) => document.addEventListener(t, outside));
    try {
      open(<Field />);
      const a = key('a');
      expect(fireEvent.pointerDown(a)).toBe(false);
      expect(fireEvent.touchStart(a)).toBe(false);
      expect(fireEvent.mouseDown(a)).toBe(false);
      fireEvent.pointerUp(a);
      expect(outside).not.toHaveBeenCalled();
    } finally {
      types.forEach((t) => document.removeEventListener(t, outside));
    }
  });
});
