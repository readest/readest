import clsx from 'clsx';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  MdChevronRight,
  MdKeyboardHide,
  MdKeyboardReturn,
  MdLanguage,
  MdOutlineBackspace,
} from 'react-icons/md';
import { PiArrowFatLineUpFill, PiArrowFatUp, PiArrowFatUpFill } from 'react-icons/pi';
import { useTranslation } from '@/hooks/useTranslation';
import { TRANSLATED_LANGS } from '@/services/constants';
import { composeHangul, splitHangul } from '@/utils/hangul';
import { getCandidates, toKana, WordList } from '@/utils/inputMethods';
import { KEYBOARD_LAYOUTS, SYMBOL_ROWS, shiftRow, WORD_LANGS } from '@/utils/keyboardLayouts';
import { getTargetLang } from '@/utils/misc';
import {
  asTextField,
  pressKey,
  type TextField,
  textBeforeCaret,
  typeText,
} from '@/utils/textField';

const KEYS_HEIGHT = 260;
const WORDS_HEIGHT = 56;
const WORD_FONT_PX = 18;
const WORD_PADDING_PX = 24;
const MORE_WIDTH = 44;
const FIELD_MARGIN = 12;
const KEY_GAP = 4;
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
const LATIN_LANGS = LANGS.filter((lang) => lang !== 'ko' && !(lang in WORD_LANGS));
const LANGS_PER_ROW = 4;
const CHINESE: Record<string, string> = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW' };
const SHIFT_ICONS = { off: PiArrowFatUp, once: PiArrowFatUpFill, locked: PiArrowFatLineUpFill };
/** The key back to the letters, where these aren't Latin. */
const LETTERS_LABELS: Record<string, string> = { ko: '가', ja: 'あ', 'zh-CN': '拼', 'zh-TW': 'ㄅ' };
const langName = (lang: string) => TRANSLATED_LANGS[lang as keyof typeof TRANSLATED_LANGS];
const startsWithDigits = (field: TextField | null) =>
  !!field?.matches('[type="number"], [inputmode="numeric"], [inputmode="decimal"]');
const takesLatinOnly = (field: TextField | null) =>
  startsWithDigits(field) || !!field?.matches('[type="password"], [type="email"], [type="url"]');

/** The key nearest to a point in the gap between keys. */
const keyBeside = (keyboard: HTMLElement, x: number, y: number) => {
  let nearest: HTMLElement | undefined;
  let distance = KEY_GAP;
  for (const key of keyboard.querySelectorAll<HTMLElement>('[data-key]')) {
    const { left, right, top, bottom } = key.getBoundingClientRect();
    const away = Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));
    if (away < distance) [nearest, distance] = [key, away];
  }
  return nearest;
};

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
  const [page, setPage] = useState<'letters' | 'symbols' | 'languages'>(() =>
    startsWithDigits(field) ? 'symbols' : 'letters',
  );
  const [shift, setShift] = useState<'off' | 'once' | 'locked'>('off');
  // The letters no word has been chosen for yet; in Korean, those of the syllable before the caret.
  const [typed, setTyped] = useState('');
  const syllableEnd = useRef(0);
  const [firstShown, setFirstShown] = useState(0);
  const [words, setWords] = useState<{ lang: string; list: WordList }>();
  const keepTyped = useCallback((letters: string) => {
    setTyped(letters);
    setFirstShown(0);
  }, []);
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
        setPage(startsWithDigits(target) ? 'symbols' : 'letters');
        setShift('off');
        keepTyped('');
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
  }, [keepTyped]);

  useEffect(() => {
    if (!field) return;
    // A field taken off the page doesn't lose focus with an event.
    const observer = new MutationObserver(() => {
      if (!field.isConnected) setField(null);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [field]);

  const langs = takesLatinOnly(field) ? LATIN_LANGS : LANGS;
  const uiLang = getTargetLang();
  const wantedLang = chosenLang ?? CHINESE[uiLang] ?? uiLang;
  const lang = langs.includes(wantedLang) ? wantedLang : 'en';
  const signs = WORD_LANGS[lang];
  const height = signs ? KEYS_HEIGHT + WORDS_HEIGHT : KEYS_HEIGHT;

  const neededWords = field && signs ? lang : words?.lang;
  useEffect(() => {
    if (!neededWords || neededWords === words?.lang) return;
    let isStale = false;
    void fetch(`/keyboard/${neededWords}.txt`)
      .then((response) => response.text())
      .then((text) => {
        if (!isStale) setWords({ lang: neededWords, list: new WordList(text) });
      });
    return () => {
      isStale = true;
    };
  }, [neededWords, words]);

  const candidates = useMemo(() => {
    if (!signs) return [];
    if (!typed) return Array.from(signs, (text) => ({ text, length: 0 }));
    return words?.lang === lang ? getCandidates(lang, typed, words.list) : [];
  }, [lang, signs, typed, words]);

  // While the keyboard would cover the field, move the whole page up by its height, so that the
  // buttons below the field show too, or by less to keep the field on screen.
  useLayoutEffect(() => {
    if (!field) return;
    const { style } = document.body;
    let moved = 0;
    const reveal = () => {
      const { top, bottom } = field.getBoundingClientRect();
      if (bottom <= window.innerHeight - height) return;
      moved = Math.max(0, Math.min(top + moved - FIELD_MARGIN, height));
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
  }, [field, height]);

  const layout = KEYBOARD_LAYOUTS[lang]!;

  /** How many of the words from `firstShown` on fit in their row. */
  const countShown = () => {
    let width = window.innerWidth - MORE_WIDTH;
    const past = candidates.slice(firstShown).findIndex(({ text }) => {
      width -= text.length * WORD_FONT_PX + WORD_PADDING_PX;
      return width < 0;
    });
    return past < 0 ? candidates.length - firstShown : Math.max(1, past);
  };
  const shown = candidates.slice(firstShown, firstShown + countShown());

  const press = (key: string) => {
    if (!field) return;
    const isChoosing = !!signs && !!typed;
    const [first] = candidates;
    // the caret may have moved since the last letter
    const before = textBeforeCaret(field);
    const isAtCaret =
      lang === 'ko' &&
      before.length === syllableEnd.current &&
      before.endsWith(composeHangul(typed));
    const syllable = isAtCaret ? typed : '';
    const typeSyllable = (letters: string) => {
      typeText(field, composeHangul(letters), composeHangul(syllable).length);
      syllableEnd.current = textBeforeCaret(field).length;
      keepTyped(splitHangul(letters).at(-1) ?? '');
    };
    if (key === 'Shift') {
      setShift(shift === 'off' ? 'once' : shift === 'once' ? 'locked' : 'off');
    } else if (key === 'symbols' || key === 'letters') {
      setPage(key);
    } else if (key === 'Language') {
      setPage(page === 'languages' ? 'letters' : 'languages');
    } else if (key.startsWith('lang:')) {
      const next = key.slice('lang:'.length);
      setChosenLang(next);
      setPage('letters');
      keepTyped('');
      localStorage.setItem(LANG_KEY, next);
    } else if (key === 'Hide') {
      setField(null);
      keepTyped('');
    } else if (key === 'More') {
      const next = firstShown + shown.length;
      setFirstShown(next < candidates.length ? next : 0);
    } else if (key.startsWith('word:')) {
      const { text, length } = candidates[Number(key.slice('word:'.length))]!;
      typeText(field, text);
      keepTyped(typed.slice(length));
    } else if (isChoosing && key === 'Backspace') {
      keepTyped(typed.slice(0, -1));
    } else if (isChoosing && (key === 'Enter' || (key === ' ' && !first))) {
      typeText(field, lang === 'ja' ? typed.replace(/n$/, 'ん') : typed);
      keepTyped('');
    } else if (isChoosing && key === ' ') {
      typeText(field, first!.text);
      keepTyped(typed.slice(first!.length));
    } else if (signs && layout.some((row) => row.includes(key))) {
      keepTyped(lang === 'ja' ? toKana(typed + key) : typed + key);
    } else if (syllable && key === 'Backspace') {
      typeSyllable(syllable.slice(0, -1));
    } else if (key === 'Backspace' || key === 'Enter') {
      keepTyped('');
      pressKey(field, key);
    } else {
      if (lang === 'ko' && layout.some((row) => row.includes(key) || shiftRow(row).includes(key))) {
        typeSyllable(syllable + key);
      } else {
        // what no word was chosen for goes in as its likeliest words
        const words = isChoosing ? (first?.text ?? '') + typed.slice(first?.length ?? 0) : '';
        typeText(field, words + key);
        keepTyped('');
      }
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
      const touched = target.isConnected ? target : document.elementFromPoint(clientX, clientY);
      const button =
        touched?.closest<HTMLElement>('[data-key]') ?? keyBeside(host, clientX, clientY);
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

  const rows =
    page === 'symbols' ? SYMBOL_ROWS : layout.map((row) => (shift === 'off' ? row : shiftRow(row)));
  const hasShift = page === 'letters' && layout.some((row) => shiftRow(row) !== row);
  // Every letter key is as wide as those of the longest row, but for a row of accents above.
  const columns = Math.max(...rows.slice(-3).map((row) => row.length));
  const [comma, period] = signs ?? ',.';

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
      lang={lang}
      style={{ height }}
    >
      {signs && (
        <div className='flex shrink-0 flex-col' style={{ height: WORDS_HEIGHT }}>
          <div className='h-4 truncate px-2 text-xs leading-4'>{typed}</div>
          <div className='flex min-h-0 flex-1'>
            <div className='flex min-w-0 flex-1'>
              {shown.map(({ text }, i) => (
                <button
                  key={text}
                  type='button'
                  tabIndex={-1}
                  data-key={`word:${firstShown + i}`}
                  className='truncate px-3 text-lg'
                >
                  {text}
                </button>
              ))}
            </div>
            {shown.length < candidates.length && (
              <button
                type='button'
                tabIndex={-1}
                data-key='More'
                aria-label={_('More')}
                className='flex items-center justify-center'
                style={{ width: MORE_WIDTH }}
              >
                <MdChevronRight size={24} />
              </button>
            )}
          </div>
        </div>
      )}
      {page === 'languages' &&
        Array.from({ length: Math.ceil(langs.length / LANGS_PER_ROW) }, (_row, i) => (
          <div key={i} className='flex min-h-0 flex-1 gap-1'>
            {langs
              .slice(i * LANGS_PER_ROW, (i + 1) * LANGS_PER_ROW)
              .map((l) => renderKey(`lang:${l}`, langName(l), 'basis-1/4 text-base'))}
          </div>
        ))}
      {page !== 'languages' &&
        rows.map((row, i) => (
          <div key={i} className='flex min-h-0 flex-1 justify-center gap-1'>
            {i === rows.length - 1 &&
              hasShift &&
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
        {page === 'letters'
          ? renderKey('symbols', '?123', 'basis-[13%]')
          : renderKey('letters', LETTERS_LABELS[lang] ?? 'ABC', 'basis-[13%]')}
        {renderKey('Language', <MdLanguage size={22} />, 'basis-[9%]', _('Language'))}
        {renderKey(comma!, comma, 'shrink')}
        {renderKey(' ', langName(lang), 'grow text-sm')}
        {renderKey(period!, period, 'shrink')}
        {renderKey('Hide', <MdKeyboardHide size={22} />, 'basis-[9%]', _('Hide'))}
        {renderKey('Enter', <MdKeyboardReturn size={22} />, 'basis-[13%]', _('Enter'))}
      </div>
    </div>,
    host,
  );
};

export default OnScreenKeyboard;
