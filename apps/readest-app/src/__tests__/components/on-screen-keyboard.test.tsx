// @vitest-environment happy-dom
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

  it('switches languages from the list on the globe key, and keeps the last one', () => {
    open(<Field />);
    expect(keyboard()!.textContent).toContain('English');
    tap('Language');
    expect(keyboard()!.textContent).toContain('Português');
    tap('lang:fr');
    expect(keyboard()!.textContent).not.toContain('Português');
    expect(letters()).toContain('azertyuiop');
    cleanup();
    open(<Field />);
    expect(letters()).toContain('azertyuiop');
    tap('Language', 'Language');
    expect(letters()).toContain('azertyuiop');
  });

  it.each([
    ['password', 'secret'],
    ['email', 'a@b.c'],
  ])('offers only Latin letters in a %s field', (type, initial) => {
    localStorage.setItem('onScreenKeyboardLang', 'ko');
    open(<Field type={type} initial={initial} />);
    expect(letters()).toContain('qwertyuiop');
    tap('Language');
    expect(() => key('lang:ko')).toThrow();
    expect(key('lang:de')).toBeTruthy();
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

describe('Korean', () => {
  beforeEach(() => localStorage.setItem('onScreenKeyboardLang', 'ko'));

  it('joins letters into syllables in the field', () => {
    const field = open(<Field initial='책 ' />);
    field.setSelectionRange(2, 2);
    tap('ㅎ', 'ㅏ', 'ㄴ');
    expect(field.value).toBe('책 한');
    tap('ㄱ', 'ㅡ', 'ㄹ', ' ', 'ㅇ', 'ㅣ', 'Shift', 'ㅆ', 'ㄷ', 'ㅏ');
    expect(field.value).toBe('책 한글 있다');
  });

  it('takes back a letter of the last syllable, then whole syllables', () => {
    const field = open(<Field />);
    tap('ㅎ', 'ㅏ', 'ㄴ', 'ㄱ', 'ㅡ', 'ㄹ', 'Backspace');
    expect(field.value).toBe('한그');
    tap('Backspace', 'Backspace');
    expect(field.value).toBe('한');
    tap('Backspace');
    expect(field.value).toBe('');
  });

  it('starts a new syllable where the caret moved to, after the same one too', () => {
    localStorage.setItem('onScreenKeyboardLang', 'ko');
    const field = open(<Field initial='가 ' />);
    tap('ㄱ', 'ㅏ');
    expect(field.value).toBe('가 가');
    field.setSelectionRange(1, 1);
    tap('ㄴ');
    expect(field.value).toBe('가ㄴ 가');
  });

  it('offers only Latin letters for a number setting', () => {
    localStorage.setItem('onScreenKeyboardLang', 'zh-CN');
    open(<Field type='text' inputMode='decimal' initial='16' />);
    tap('letters');
    expect(keyboard()!.lang).toBe('en');
    tap('Language');
    expect(() => key('lang:zh-CN')).toThrow();
  });

  it('starts a new syllable where the cursor was moved to', () => {
    const field = open(<Field />);
    tap('ㄱ', 'ㅏ');
    field.setSelectionRange(0, 0);
    tap('ㄴ', 'ㅏ');
    expect(field.value).toBe('나가');
  });
});

describe('Chinese and Japanese', () => {
  const LISTS: Record<string, string> = {
    'zh-CN': 'kan 30看 60刊\nkanshu 45看书\nni 20你 50尼\nnihao 48你好\nshu 40书\n',
    'zh-TW': 'ㄋㄧˇ 30你\nㄋㄧˇㄏㄠˇ 48你好\n',
    ja: 'ほん 40本\nよむ 60読む\nを 22を\n',
  };
  const wordKeys = () =>
    [...keyboard()!.querySelectorAll<HTMLElement>('[data-key^="word:"]')].map((k) => k.textContent);
  const openIn = async (lang: string, ui = <Field />) => {
    localStorage.setItem('onScreenKeyboardLang', lang);
    const field = open(ui);
    await act(async () => {});
    return field;
  };
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => new Response(LISTS[url.slice('/keyboard/'.length, -4)])),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('puts a word in the field once it is chosen', async () => {
    const field = await openIn('zh-CN');
    tap('n', 'i', 'h', 'a', 'o');
    expect(field.value).toBe('');
    expect(keyboard()!.textContent).toContain('nihao');
    expect(wordKeys()).toEqual(['你好', '你', '尼']);
    tap('word:0');
    expect(field.value).toBe('你好');
    expect(keyboard()!.textContent).not.toContain('nihao');
  });

  it('goes on with the letters a chosen word leaves', async () => {
    const field = await openIn('zh-CN');
    tap('k', 'a', 'n', 's', 'h', 'u', 'word:1');
    expect(field.value).toBe('看');
    expect(wordKeys()).toEqual(['书']);
    tap(' ');
    expect(field.value).toBe('看书');
    tap(' ');
    expect(field.value).toBe('看书 ');
  });

  it('takes back a letter before it takes back text', async () => {
    const field = await openIn('zh-CN', <Field initial='书' />);
    field.setSelectionRange(1, 1);
    tap('n', 'i', 'Backspace', 'Backspace');
    expect(field.value).toBe('书');
    tap('Backspace');
    expect(field.value).toBe('');
  });

  it('types the letters themselves on Enter, and the likeliest words before a sign', async () => {
    const field = await openIn('zh-CN');
    tap('n', 'i', 'Enter');
    expect(field.value).toBe('ni');
    tap('n', 'i', '，', 'symbols', '1', 'letters', 'Shift', 'A');
    expect(field.value).toBe('ni你，1A');
  });

  it('offers signs until a letter is typed, a row of them at a time', async () => {
    const field = await openIn('zh-CN');
    vi.stubGlobal('innerWidth', 260);
    tap('Shift', 'Shift', 'Shift');
    expect(wordKeys()).toEqual(['，', '。', '？', '！', '、']);
    tap('More');
    expect(wordKeys()).toEqual(['：', '；', '“', '”', '《']);
    tap('More');
    expect(wordKeys()).toEqual(['》', '（', '）', '…']);
    tap('word:10');
    expect(field.value).toBe('》');
    expect(wordKeys()[0]).toBe('，');
    tap('More', 'More');
    expect(wordKeys()[0]).toBe('》');
    tap('More');
    expect(wordKeys()[0]).toBe('，');
  });

  it('types kana, and turns them into kanji', async () => {
    const field = await openIn('ja');
    tap('h', 'o', 'n', 'w', 'o');
    expect(keyboard()!.textContent).toContain('ほんを');
    tap('y', 'o', 'm', 'u');
    expect(wordKeys().slice(0, 3)).toEqual(['本を読む', 'ほんをよむ', 'ホンヲヨム']);
    tap(' ', '。');
    expect(field.value).toBe('本を読む。');
    tap('h', 'o', 'n', 'Enter');
    expect(field.value).toBe('本を読む。ほん');
  });

  it('has the zhuyin keys, without Shift', async () => {
    const field = await openIn('zh-TW');
    expect(() => key('Shift')).toThrow();
    tap('ㄋ', 'ㄧ', 'ˇ', 'ㄏ', 'ㄠ', 'ˇ', ' ');
    expect(field.value).toBe('你好');
  });

  it.each([
    ['zh-CN', 'zh-CN'],
    ['zh-TW', 'zh-TW'],
    ['ja', 'ja'],
  ])('starts in the UI language %s', async (locale, list) => {
    localStorage.setItem('i18nextLng', locale);
    open(<Field />);
    await act(async () => {});
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`/keyboard/${list}.txt`);
  });

  it('loads a list once, and none for a language without words', async () => {
    const field = await openIn('ja');
    act(() => field.blur());
    act(() => field.focus());
    tap('Language', 'lang:ko', 'Language', 'lang:ja');
    await act(async () => {});
    expect(fetch).toHaveBeenCalledOnce();
  });
});
