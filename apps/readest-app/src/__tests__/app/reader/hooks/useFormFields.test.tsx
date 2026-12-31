// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import * as CFI from 'foliate-js/epubcfi.js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { useFormFields } from '@/app/reader/hooks/useFormFields';
import { growToText, withFormValue } from '@/app/reader/utils/formFields';
import { useBookDataStore } from '@/store/bookDataStore';
import type { BookNote } from '@/types/book';
import type { FoliateView } from '@/types/view';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
// happy-dom has no layout to measure (form-fields-grow.browser.test.ts).
vi.mock('@/app/reader/utils/formFields', async (original) => ({
  ...(await original<typeof import('@/app/reader/utils/formFields')>()),
  growToText: vi.fn(),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: { getState: () => ({ settings: {} }) },
}));

const QUIZ = `
  <p>Why the Moon?</p>
  <textarea id="t1"></textarea>
  <textarea id="t2"></textarea>
  <label><input type="radio" name="mc1" value="a"> Saturn I</label>
  <label><input type="radio" name="mc1" value="b"> Saturn V</label>
  <input type="checkbox" id="film1">
`;

const INDEX = 7;
const saveConfig = vi.fn(async () => {});

// A field is saved at its element's CFI.
const cfiOf = (el: Element) => CFI.joinIndir(CFI.fake.fromIndex(INDEX), CFI.fromElements([el])[0]!);

const makeView = (doc: Document) =>
  Object.assign(new EventTarget(), {
    getCFI: (index: number) => CFI.fake.fromIndex(index),
    renderer: Object.assign(new EventTarget(), { getContents: () => [{ doc, index: INDEX }] }),
  }) as unknown as FoliateView;

const seed = (booknotes: BookNote[], isFixedLayout = false) =>
  useBookDataStore.setState({
    booksData: {
      h1: {
        id: 'h1',
        book: null,
        file: null,
        bookDoc: null,
        isFixedLayout,
        config: { booknotes, updatedAt: 0 },
      },
    },
    saveConfig,
  });

const notes = () => useBookDataStore.getState().getConfig('h1-key')?.booknotes ?? [];
const answers = () =>
  notes()
    .filter((n) => n.type === 'form')
    .map((n) => [n.cfi, n.note]);

const load = (view: FoliateView, doc: Document) =>
  view.dispatchEvent(new CustomEvent('load', { detail: { doc, index: INDEX } }));

const input = (el: Element) => el.dispatchEvent(new Event('input', { bubbles: true }));

describe('useFormFields', () => {
  let doc: Document;
  let view: FoliateView;
  const $ = <T extends Element>(selector: string) => doc.querySelector(selector) as unknown as T;

  beforeEach(() => {
    vi.useFakeTimers();
    saveConfig.mockClear();
    doc = document;
    doc.body.innerHTML = QUIZ;
    view = makeView(doc);
    seed([]);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('fills a loaded section with the answers saved for its fields', () => {
    const radioB = $<HTMLInputElement>('input[value="b"]');
    seed(
      withFormValue(
        withFormValue(
          withFormValue([], cfiOf($('#t1')), 'Cold War', 1),
          cfiOf(radioB),
          'checked',
          1,
        ),
        cfiOf($('#film1')),
        'checked',
        1,
      ),
    );
    // The section shown at open may load before the hook binds.
    doc.body.innerHTML = QUIZ;
    renderHook(() => useFormFields('h1-key', view));
    expect($<HTMLTextAreaElement>('#t1').value).toBe('Cold War');
    expect($<HTMLInputElement>('input[value="b"]').checked).toBe(true);
    expect($<HTMLInputElement>('#film1').checked).toBe(true);

    // Leaving the chapter and coming back loads a fresh document.
    doc.body.innerHTML = QUIZ;
    load(view, doc);
    expect($<HTMLTextAreaElement>('#t1').value).toBe('Cold War');
    expect($<HTMLTextAreaElement>('#t2').value).toBe('');
  });

  test('saves what the reader types once they pause, to the store and to disk', () => {
    renderHook(() => useFormFields('h1-key', view));
    const t1 = $<HTMLTextAreaElement>('#t1');
    t1.value = 'Kennedy';
    input(t1);
    expect(answers()).toEqual([]);

    act(() => vi.advanceTimersByTime(1000));
    expect(answers()).toEqual([[cfiOf(t1), 'Kennedy']]);
    expect(notes()[0]).toMatchObject({ type: 'form', note: 'Kennedy' });
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });

  // Closing the reader saves the book's config before this hook unmounts.
  test('hands an answer still waiting to the reader closing the book', async () => {
    const { unmount } = renderHook(() => useFormFields('h1-key', view));
    const t1 = $<HTMLTextAreaElement>('#t1');
    t1.value = 'Kennedy';
    input(t1);

    await eventDispatcher.dispatch('flush-form-fields', { bookKey: 'h1-key' });
    expect(answers()).toEqual([[cfiOf(t1), 'Kennedy']]);
    unmount();
    expect(saveConfig).not.toHaveBeenCalled();
  });

  // Closing a window saves the book from its primary pane, and a second pane of
  // the same book doesn't unmount before the window goes.
  test('hands its waiting answers to the close of another pane of the same book', async () => {
    renderHook(() => useFormFields('h1-second', view));
    const t1 = $<HTMLTextAreaElement>('#t1');
    t1.value = 'Kennedy';
    input(t1);

    await eventDispatcher.dispatch('flush-form-fields', { bookKey: 'h1-key' });
    expect(answers()).toEqual([[cfiOf(t1), 'Kennedy']]);
  });

  // A phone can freeze the app in the background, and kill it, before the
  // pause is over.
  test('saves an answer still waiting when the app goes to the background', () => {
    renderHook(() => useFormFields('h1-key', view));
    const t1 = $<HTMLTextAreaElement>('#t1');
    t1.value = 'Kennedy';
    input(t1);

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(answers()).toEqual([[cfiOf(t1), 'Kennedy']]);
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });

  // Choosing a radio clears the rest of its group without an event of theirs.
  test('saves every radio of a group when one is chosen', () => {
    renderHook(() => useFormFields('h1-key', view));
    const a = $<HTMLInputElement>('input[value="a"]');
    const b = $<HTMLInputElement>('input[value="b"]');
    a.checked = true;
    input(a);
    act(() => vi.advanceTimersByTime(1000));
    b.checked = true;
    input(b);
    act(() => vi.advanceTimersByTime(1000));
    expect(answers()).toEqual([
      [cfiOf(a), ''],
      [cfiOf(b), 'checked'],
    ]);
  });

  test('writes an answer to disk when the book closes before the pause', () => {
    const { unmount } = renderHook(() => useFormFields('h1-key', view));
    const box = $<HTMLInputElement>('#film1');
    box.checked = true;
    input(box);
    unmount();
    expect(answers()).toEqual([[cfiOf(box), 'checked']]);
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });

  test('shows answers synced from another device, in the field being typed in once it is left', () => {
    renderHook(() => useFormFields('h1-key', view));
    const t1 = $<HTMLTextAreaElement>('#t1');
    const t2 = $<HTMLTextAreaElement>('#t2');
    t1.focus();
    t1.value = 'typing';
    input(t1);
    act(() => vi.advanceTimersByTime(1000));

    act(() =>
      useBookDataStore.getState().setConfig('h1-key', {
        booknotes: withFormValue(
          withFormValue([], cfiOf(t1), 'remote 1', 5),
          cfiOf(t2),
          'remote 2',
          5,
        ),
      }),
    );
    expect(t2.value).toBe('remote 2');
    expect(t1.value).toBe('typing');

    // Left as it was, a later edit would save the stale answer over the synced one.
    t1.blur();
    expect(t1.value).toBe('remote 1');
  });

  // Leaving the book for the app's own controls, or the app itself, keeps the
  // field the book's active element, and no focusout comes later.
  test('shows a synced answer in the last field typed in once the book has lost focus', () => {
    renderHook(() => useFormFields('h1-key', view));
    const t1 = $<HTMLTextAreaElement>('#t1');
    t1.focus();
    t1.value = 'mine';
    input(t1);
    act(() => vi.advanceTimersByTime(1000));

    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    act(() =>
      useBookDataStore.getState().setConfig('h1-key', {
        booknotes: withFormValue([], cfiOf(t1), 'remote 1', 5),
      }),
    );
    expect(document.activeElement).toBe(t1);
    expect(t1.value).toBe('remote 1');
  });

  // A reset button clears its form without an event for any of the fields.
  test('saves the cleared fields when a form is reset', () => {
    doc.body.innerHTML = '<form><textarea id="t1"></textarea><input type="reset"></form>';
    renderHook(() => useFormFields('h1-key', view));
    const t1 = $<HTMLTextAreaElement>('#t1');
    t1.value = 'answer';
    input(t1);
    act(() => vi.advanceTimersByTime(1000));
    expect(answers()).toEqual([[cfiOf(t1), 'answer']]);

    $<HTMLFormElement>('form').reset();
    // Nor does an answer synced meanwhile put the old one back.
    act(() =>
      useBookDataStore.getState().setConfig('h1-key', {
        booknotes: withFormValue(notes(), 'epubcfi(/6/4!/4/2)', 'elsewhere', 5),
      }),
    );
    expect(t1.value).toBe('');
    act(() => vi.advanceTimersByTime(1000));
    expect(answers()).toEqual([
      ['epubcfi(/6/4!/4/2)', 'elsewhere'],
      [cfiOf(t1), ''],
    ]);
  });

  describe('a textarea grows with its text (#10222)', () => {
    const grown = () => vi.mocked(growToText).mock.calls.map(([field]) => field.id);
    beforeEach(() => vi.mocked(growToText).mockClear());

    test('as the reader types', () => {
      renderHook(() => useFormFields('h1-key', view));
      input($('#t2'));
      expect(grown()).toEqual(['t2']);
      // The other fields have a size of their own.
      input($('#film1'));
      expect(grown()).toEqual(['t2']);
    });

    test('once its chapter is laid out, and when an answer is synced', () => {
      renderHook(() => useFormFields('h1-key', view));
      expect(grown()).toEqual([]);
      view.renderer.dispatchEvent(new Event('create-overlayer'));
      expect(grown()).toEqual(['t1', 't2']);
      view.renderer.dispatchEvent(new Event('stabilized'));
      expect(grown()).toEqual(['t1', 't2', 't1', 't2']);
      vi.mocked(growToText).mockClear();
      act(() => seed(withFormValue([], cfiOf($('#t1')), 'Cold War', 1)));
      expect(grown()).toEqual(['t1', 't2']);
    });

    test('when the reader leaves a field whose answer was synced meanwhile', () => {
      renderHook(() => useFormFields('h1-key', view));
      const field = $<HTMLTextAreaElement>('#t1');
      vi.spyOn(doc, 'hasFocus').mockReturnValue(true);
      field.focus();
      act(() => seed(withFormValue([], cfiOf(field), 'Cold War', 1)));
      expect(field.value).toBe('');
      vi.mocked(growToText).mockClear();
      vi.mocked(growToText).mockImplementationOnce((f) => expect(f.value).toBe('Cold War'));
      field.blur();
      expect(grown()).toEqual(['t1']);
    });

    test('but not in a fixed-layout book, where it would cover the page', () => {
      seed([], true);
      renderHook(() => useFormFields('h1-key', view));
      input($('#t1'));
      view.renderer.dispatchEvent(new Event('stabilized'));
      expect(grown()).toEqual([]);
    });
  });
});
