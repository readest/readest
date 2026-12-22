import clsx from 'clsx';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { MdKeyboardHide, MdKeyboardReturn, MdLanguage, MdOutlineBackspace } from 'react-icons/md';
import { PiArrowFatLineUpFill, PiArrowFatUp, PiArrowFatUpFill } from 'react-icons/pi';
import { useTranslation } from '@/hooks/useTranslation';
import { TRANSLATED_LANGS } from '@/services/constants';
import { KEYBOARD_LAYOUTS, SYMBOL_ROWS } from '@/utils/keyboardLayouts';
import { getUserLang } from '@/utils/misc';
import { asTextField, pressKey, type TextField, typeText } from '@/utils/textField';

const HEIGHT = 260;
const FIELD_MARGIN = 12;
const LANG_KEY = 'onScreenKeyboardLang';
const REPEAT_DELAY_MS = 500;
const REPEAT_MS = 100;
const TAP_EVENTS = [
  'pointerdown',
  'pointerup',
  'pointercancel',
  'mousedown',
  'mouseup',
  'touchstart',
  'touchend',
  'click',
  'contextmenu',
];

const LANGS = Object.keys(KEYBOARD_LAYOUTS);
const SHIFT_ICONS = { off: PiArrowFatUp, once: PiArrowFatUpFill, locked: PiArrowFatLineUpFill };
const startsWithDigits = (field: TextField | null) =>
  !!field?.matches('[type="number"], [inputmode="numeric"], [inputmode="decimal"]');
// 'ß'.toUpperCase() is 'SS'
const upper = (letter: string) => (letter === 'ß' ? 'ẞ' : letter.toUpperCase());

/** Calls back once what has changed so far is on screen. */
const afterPaint = (callback: () => void) => requestAnimationFrame(() => setTimeout(callback));

/**
 * Readest's own keyboard, for a device that has none (`appService.hasKeyboard`). It shows while a
 * text field has focus, and types into that field.
 */
const OnScreenKeyboard = () => {
  const _ = useTranslation();
  const [field, setField] = useState(() => asTextField(document.activeElement));
  const [chosenLang, setChosenLang] = useState(() => localStorage.getItem(LANG_KEY));
  const [symbols, setSymbols] = useState(() => startsWithDigits(field));
  const [shift, setShift] = useState<'off' | 'once' | 'locked'>('off');
  // Beside the body, which moves up. (React puts a portal into <html> itself in the body.)
  const [host] = useState(() => document.createElement('div'));

  useEffect(() => {
    document.documentElement.appendChild(host);
    return () => host.remove();
  }, [host]);

  useEffect(() => {
    // Focus leaves the field as a finger lands on a button. Opening or closing moves the page, and
    // the button from under the finger, so that waits until it has lifted and clicked.
    let isPressed = false;
    let pending: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const press = () => {
      clearTimeout(timer);
      isPressed = true;
    };
    const release = () => {
      timer = setTimeout(() => {
        isPressed = false;
        pending?.();
        pending = undefined;
      });
    };
    const change = (next: () => void) => {
      if (isPressed) pending = next;
      else next();
    };
    const handleFocusIn = (event: Event) => {
      const target = asTextField(event.target);
      if (!target) return;
      change(() => {
        setField(target);
        setSymbols(startsWithDigits(target));
        setShift('off');
      });
    };
    const handleFocusOut = () => change(() => setField(null));
    // A tap on the focused field brings back a keyboard its Hide key put away.
    const handleClick = (event: Event) => {
      const target = asTextField(event.target);
      if (target && !pending) change(() => setField(target));
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    document.addEventListener('click', handleClick, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      document.removeEventListener('click', handleClick, true);
    };
  }, []);

  useEffect(() => {
    if (!field) return;
    // A field taken off the page doesn't lose focus with an event.
    const observer = new MutationObserver(() => {
      if (!field.isConnected) setField(null);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [field]);

  // While the keyboard would cover the field, move the whole page up by its height, so that the
  // buttons below the field show too, or by less to keep the field on screen.
  useLayoutEffect(() => {
    if (!field) return;
    const { style } = document.body;
    let moved = 0;
    const reveal = () => {
      const { top, bottom } = field.getBoundingClientRect();
      if (bottom <= window.innerHeight - HEIGHT) return;
      moved = Math.max(0, Math.min(top + moved - FIELD_MARGIN, HEIGHT));
      style.transform = `translateY(${-moved}px)`;
    };
    reveal();
    // a note's field grows as it fills
    let frame = 0;
    const handleInput = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(reveal);
    };
    field.addEventListener('input', handleInput);
    return () => {
      field.removeEventListener('input', handleInput);
      cancelAnimationFrame(frame);
      style.transform = '';
    };
  }, [field]);

  const wantedLang = chosenLang ?? getUserLang();
  const lang = LANGS.includes(wantedLang) ? wantedLang : 'en';

  const press = (key: string) => {
    if (!field) return;
    if (key === 'Shift') {
      setShift(shift === 'off' ? 'once' : shift === 'once' ? 'locked' : 'off');
    } else if (key === 'symbols' || key === 'letters') {
      setSymbols(key === 'symbols');
    } else if (key === 'Language') {
      const next = LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length]!;
      setChosenLang(next);
      setSymbols(false);
      localStorage.setItem(LANG_KEY, next);
    } else if (key === 'Hide') {
      setField(null);
    } else if (key === 'Backspace' || key === 'Enter') {
      pressKey(field, key);
    } else {
      typeText(field, key);
      if (shift === 'once') setShift('off');
    }
  };
  const pressRef = useRef(press);
  pressRef.current = press;

  // A tap that starts on the keyboard is its own to the end, wherever it ends: it takes no focus
  // from the field, closes nothing that closes on a tap outside itself, and doesn't click what is
  // under a keyboard it closed. So these run on the window, before any listener of the page.
  useEffect(() => {
    let isOurs = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lift: (() => void) | undefined;
    let typePressed: (() => void) | undefined;
    // In e-ink mode a key is ink while pressed (globals.css), as the Kindle's own are. The ink, the
    // letter and the key turning back are drawn one after the other: Lite draws all that changes at
    // once as one box, and one around both the key and the field takes a Kindle 0.3 s.
    const pressInInk = (button: HTMLElement, key: string, id: string) => {
      let waitsFor = 2; // the letter drawn, the finger lifted
      const release = () => {
        waitsFor -= 1;
        // the key may be pressed again by now
        if (!waitsFor && button.dataset['pressed'] === id) delete button.dataset['pressed'];
      };
      button.dataset['pressed'] = id;
      lift = release;
      const type = () => {
        if (typePressed !== type) return;
        typePressed = undefined;
        pressRef.current(key);
        afterPaint(release);
      };
      typePressed = type;
      afterPaint(type);
    };
    const handleTap = (event: Event) => {
      if (['pointerdown', 'pointerup', 'pointercancel'].includes(event.type)) {
        clearTimeout(timer);
        lift?.();
        lift = undefined;
      }
      if (event.type === 'pointerdown') {
        isOurs = host.contains(event.target as Node);
        // This tap may move the focus to another field, or be on a key that changes with this.
        if (typePressed) flushSync(typePressed);
      }
      // Enter may click the form's button itself: that click is the page's.
      if (!isOurs || (event.type === 'click' && !event.isTrusted)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== 'pointerdown') return;
      const { clientX, clientY } = event as PointerEvent;
      const target = event.target as Element;
      const button = (
        target.isConnected ? target : document.elementFromPoint(clientX, clientY)
      )?.closest<HTMLElement>('[data-key]');
      const key = button?.dataset['key'];
      if (!button || !key) return;
      if (document.documentElement.dataset['eink'] === 'true') {
        pressInInk(button, key, String(event.timeStamp));
      } else {
        pressRef.current(key);
      }
      if (key !== 'Backspace') return;
      const repeat = () => {
        pressRef.current(key);
        timer = setTimeout(repeat, REPEAT_MS);
      };
      timer = setTimeout(repeat, REPEAT_DELAY_MS);
    };
    const options = { capture: true, passive: false };
    for (const type of TAP_EVENTS) window.addEventListener(type, handleTap, options);
    return () => {
      clearTimeout(timer);
      for (const type of TAP_EVENTS) window.removeEventListener(type, handleTap, options);
    };
  }, [host]);

  if (!field) return null;

  const layout = KEYBOARD_LAYOUTS[lang]!;
  const rows = symbols
    ? SYMBOL_ROWS
    : layout.map((row) => (shift === 'off' ? row : Array.from(row, upper).join('')));
  // Every letter key is as wide as those of the longest row, but for a row of accents above.
  const columns = Math.max(...rows.slice(-3).map((row) => row.length));

  const ShiftIcon = SHIFT_ICONS[shift];

  const renderKey = (key: string, label: ReactNode, className: string, name?: string) => (
    <button
      key={key}
      type='button'
      tabIndex={-1}
      data-key={key}
      aria-label={name}
      className={clsx(
        'eink-bordered bg-base-100 text-base-content rounded-md border border-transparent',
        'flex h-full min-w-0 items-center justify-center text-lg',
        className,
      )}
      style={key.length === 1 && key !== ' ' ? { flexBasis: `${100 / columns}%` } : undefined}
    >
      {label}
    </button>
  );

  return createPortal(
    <div
      dir='ltr'
      className={clsx(
        'on-screen-keyboard border-base-content/20 fixed inset-x-0 bottom-0 z-[205]',
        'flex touch-none flex-col gap-1 border-t p-1 select-none',
        'bg-base-300 eink:bg-base-100 eink:border-base-content',
      )}
      style={{ height: HEIGHT }}
    >
      {rows.map((row, i) => (
        <div key={i} className='flex min-h-0 flex-1 justify-center gap-1'>
          {i === rows.length - 1 &&
            !symbols &&
            renderKey('Shift', <ShiftIcon size={22} />, 'grow basis-[12%]', _('Shift'))}
          {Array.from(row, (key) => renderKey(key, key, 'shrink'))}
          {i === rows.length - 1 &&
            renderKey(
              'Backspace',
              <MdOutlineBackspace size={22} />,
              'grow basis-[12%]',
              _('Delete'),
            )}
        </div>
      ))}
      <div className='flex min-h-0 flex-1 gap-1'>
        {symbols
          ? renderKey('letters', 'ABC', 'basis-[13%]')
          : renderKey('symbols', '?123', 'basis-[13%]')}
        {renderKey('Language', <MdLanguage size={22} />, 'basis-[9%]', _('Language'))}
        {renderKey(',', ',', 'shrink')}
        {renderKey(' ', TRANSLATED_LANGS[lang as keyof typeof TRANSLATED_LANGS], 'grow text-sm')}
        {renderKey('.', '.', 'shrink')}
        {renderKey('Hide', <MdKeyboardHide size={22} />, 'basis-[9%]', _('Hide'))}
        {renderKey('Enter', <MdKeyboardReturn size={22} />, 'basis-[13%]', _('Enter'))}
      </div>
    </div>,
    host,
  );
};

export default OnScreenKeyboard;
