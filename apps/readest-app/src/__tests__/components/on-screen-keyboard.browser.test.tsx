// With real layout and a real pointer: a key keeps the field focused, and the page moves up when
// the keyboard would cover the field, fixed dialogs included.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import '@/styles/globals.css';
import OnScreenKeyboard from '@/components/OnScreenKeyboard';
import { KEYBOARD_LAYOUTS } from '@/utils/keyboardLayouts';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

const keyboard = () => document.querySelector<HTMLElement>('.on-screen-keyboard')!;
const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

const onSave = vi.fn();
const open = async (top: string) => {
  await page.viewport(536, 724);
  const view = render(
    <>
      <div style={{ height: '100vh' }}>
        <div style={{ position: 'fixed', left: 0, right: 0, top }}>
          <input data-testid='field' style={{ height: 40 }} />
          <button type='button' style={{ display: 'block', height: 20 }} onClick={onSave}>
            Save
          </button>
        </div>
      </div>
      <OnScreenKeyboard />
    </>,
  );
  const field = view.getByTestId('field') as HTMLInputElement;
  field.focus();
  await settle();
  return field;
};

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset['eink'];
});

describe('OnScreenKeyboard', () => {
  it('types with taps on its keys, the field keeping focus', async () => {
    const field = await open('20px');
    for (const k of ['h', 'i']) {
      await page.elementLocator(keyboard().querySelector(`[data-key="${k}"]`)!).click();
    }
    expect(field.value).toBe('hi');
    expect(document.activeElement).toBe(field);
    expect(document.body.style.transform).toBe('');
  });

  it('types the nearest key for a tap in the gap between keys', async () => {
    const field = await open('20px');
    const edges = (k: string) =>
      keyboard().querySelector(`[data-key="${k}"]`)!.getBoundingClientRect();
    const { x, y } = keyboard().getBoundingClientRect();
    const tap = (left: number, top: number) =>
      page.elementLocator(keyboard()).click({ position: { x: left - x, y: top - y } });
    const [q, w, a] = [edges('q'), edges('w'), edges('a')];
    expect(w.left - q.right).toBeGreaterThan(2);
    await tap(q.right + 1, q.top + 20);
    await tap(w.left - 1, w.top + 20);
    await tap(a.left + 20, a.top - 1.5);
    expect(field.value).toBe('qwa');
    // beside a short row there is no key to miss
    await tap(a.left - 15, a.top + 20);
    expect(field.value).toBe('qwa');
  });

  it('takes the whole of a tap that closes it, not what is under it', async () => {
    const field = await open('20px');
    const clicks: string[] = [];
    const log = (e: Event) => clicks.push(e.type);
    const types = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
    types.forEach((t) => document.addEventListener(t, log));
    try {
      await page.elementLocator(keyboard().querySelector('[data-key="Hide"]')!).click();
      expect(keyboard()).toBeNull();
      expect(clicks).toEqual([]);
      expect(document.activeElement).toBe(field);
      await page.elementLocator(field).click();
      await settle();
      expect(keyboard()).not.toBeNull();
      expect(clicks).toEqual(types);
    } finally {
      types.forEach((t) => document.removeEventListener(t, log));
    }
  });

  it('moves the page up to show a field it would cover and what is below, and back', async () => {
    const field = await open('660px');
    const shown = field.getBoundingClientRect();
    const top = keyboard().getBoundingClientRect().top;
    expect(Math.round(keyboard().getBoundingClientRect().bottom)).toBe(724);
    expect(shown.top).toBeGreaterThan(0);
    const save = document.querySelector('button:not([data-key])')!.getBoundingClientRect();
    expect(save.bottom).toBeLessThanOrEqual(top);
    // typed into in the same frame
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    field.blur();
    await settle();
    expect(field.getBoundingClientRect().top).toBe(660);
  });

  it('keeps the page still under a finger that presses a button, then moves it back', async () => {
    const field = await open('660px');
    const save = document.querySelector('button:not([data-key])')!;
    // a finger stays down for some 100 ms, longer than it takes to move the page
    await page.elementLocator(save).click({ delay: 100 });
    expect(onSave).toHaveBeenCalledOnce();
    await settle();
    expect(keyboard()).toBeNull();
    expect(field.getBoundingClientRect().top).toBe(660);
  });

  it('turns a key to ink while pressed in e-ink mode, and draws that before the letter', async () => {
    document.documentElement.dataset['eink'] = 'true';
    const field = await open('20px');
    const key = keyboard().querySelector('[data-key="h"]')!;
    const colors = () => {
      const { color, backgroundColor } = getComputedStyle(key);
      return [color, backgroundColor];
    };
    const finger = (type: string) =>
      key.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true }));
    const [ink, paper] = colors();
    finger('pointerdown');
    expect([colors(), field.value]).toEqual([[paper, ink], '']);
    await vi.waitFor(() => expect(field.value).toBe('h'));
    await settle();
    expect(colors()).toEqual([paper, ink]);
    finger('pointerup');
    await vi.waitFor(() => expect(colors()).toEqual([ink, paper]));

    // lifted before its letter is drawn
    finger('pointerdown');
    finger('pointerup');
    expect(colors()).toEqual([paper, ink]);
    await vi.waitFor(() => expect(field.value).toBe('hh'));
    await vi.waitFor(() => expect(colors()).toEqual([ink, paper]));
  });

  it('types a pressed key before a tap elsewhere, and turns it back', async () => {
    document.documentElement.dataset['eink'] = 'true';
    const field = await open('20px');
    const key = keyboard().querySelector<HTMLElement>('[data-key="h"]')!;
    const down = { bubbles: true, cancelable: true };
    key.dispatchEvent(new PointerEvent('pointerdown', down));
    document.body.dispatchEvent(new PointerEvent('pointerdown', down));
    expect(field.value).toBe('h');
    await vi.waitFor(() => expect(key.dataset['pressed']).toBeUndefined());
    await settle();
    expect(field.value).toBe('h');
  });

  it('types what is under the finger once the key before it is typed', async () => {
    document.documentElement.dataset['eink'] = 'true';
    const field = await open('20px');
    const down = (name: string) => {
      const key = keyboard().querySelector(`[data-key="${name}"]`)!;
      const { x, y, width, height } = key.getBoundingClientRect();
      const at = { clientX: x + width / 2, clientY: y + height / 2 };
      key.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, cancelable: true, ...at }),
      );
    };
    down('Shift');
    down('h');
    await vi.waitFor(() => expect(field.value).toBe('H'));
    down('Shift');
    await vi.waitFor(() => expect(keyboard().querySelector('[data-key="E"]')).not.toBeNull());
    down('E');
    down('Y');
    await vi.waitFor(() => expect(field.value).toBe('HEy'));
  });

  it('leaves the page where it is while typing, once the field shows', async () => {
    const field = await open('660px');
    // as a form that scrolls its focused field into view does
    field.parentElement!.style.top = '415px';
    await settle();
    const { top } = field.getBoundingClientRect();
    await page.elementLocator(keyboard().querySelector('[data-key="a"]')!).click();
    await settle();
    expect(field.value).toBe('a');
    expect(field.getBoundingClientRect().top).toBe(top);
  });

  it('fits every row of every layout', async () => {
    const field = await open('660px');
    const press = (key: string) =>
      page.elementLocator(keyboard().querySelector(`[data-key="${key}"]`)!).click();
    for (const lang of Object.keys(KEYBOARD_LAYOUTS)) {
      await press('Language');
      await press(`lang:${lang}`);
      for (const name of ['symbols', 'letters']) {
        const box = keyboard().getBoundingClientRect();
        const keys = [...keyboard().querySelectorAll('[data-key]')].map((k) =>
          k.getBoundingClientRect(),
        );
        expect(Math.min(...keys.map((r) => r.width))).toBeGreaterThan(30);
        expect(Math.min(...keys.map((r) => r.left))).toBeGreaterThanOrEqual(0);
        expect(Math.max(...keys.map((r) => r.right))).toBeLessThanOrEqual(536);
        expect(Math.max(...keys.map((r) => r.bottom))).toBeLessThanOrEqual(box.bottom);
        await press(name);
      }
      // those with a row of words above the keys are taller
      await settle();
      expect(field.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        keyboard().getBoundingClientRect().top,
      );
    }
  });
});
