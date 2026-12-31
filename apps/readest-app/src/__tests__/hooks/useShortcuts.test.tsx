// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useShortcuts, { KeyActionHandlers } from '@/hooks/useShortcuts';
import { eventDispatcher } from '@/utils/event';
import { MEDIA_HIGHLIGHT_KEY } from '@/utils/shortcutKeys';

interface ShortcutHarnessProps {
  actions: KeyActionHandlers;
  noteEditor?: boolean;
  options?: Parameters<typeof useShortcuts>[2] & { requireModifierInInputs?: boolean };
}

const ShortcutHarness = ({ actions, noteEditor = false, options }: ShortcutHarnessProps) => {
  useShortcuts(actions, [], options);
  return noteEditor ? (
    <textarea aria-label='Editor' className='note-editor' />
  ) : (
    <input aria-label='Input' />
  );
};

const keyboardEventFor = (target: HTMLElement, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};

describe('useShortcuts input handling', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('honors remapped save and close actions in note editors', () => {
    localStorage.setItem(
      'customShortcuts',
      JSON.stringify({ onSaveNote: ['ctrl+s'], onEscape: ['ctrl+e'] }),
    );
    const onSaveNote = vi.fn();
    const onEscape = vi.fn();
    render(<ShortcutHarness actions={{ onSaveNote, onEscape }} noteEditor />);
    const editor = screen.getByRole('textbox', { name: 'Editor' });
    editor.focus();

    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    fireEvent.keyDown(editor, { key: 'e', ctrlKey: true });

    expect(onSaveNote).toHaveBeenCalledOnce();
    expect(onEscape).toHaveBeenCalledOnce();
  });

  it('does not run unmodified global shortcuts while typing', () => {
    localStorage.setItem(
      'customShortcuts',
      JSON.stringify({ onOpenCommandPalette: ['p', 'ctrl+p'] }),
    );
    const onOpenCommandPalette = vi.fn();
    render(
      <ShortcutHarness
        actions={{ onOpenCommandPalette }}
        options={{ allowInInputs: true, capture: true, requireModifierInInputs: true }}
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Input' });
    input.focus();

    fireEvent.keyDown(input, { key: 'p' });
    expect(onOpenCommandPalette).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'p', ctrlKey: true });
    expect(onOpenCommandPalette).toHaveBeenCalledOnce();
  });

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Meta', { metaKey: true }],
  ])('preserves native %s+Backspace editing in inputs', (_modifier, modifiers) => {
    const onOpenCommandPalette = vi.fn();
    render(
      <ShortcutHarness
        actions={{ onOpenCommandPalette }}
        options={{ allowInInputs: true, requireModifierInInputs: true }}
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Input' });
    input.focus();
    const event = new KeyboardEvent('keydown', {
      key: 'Backspace',
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });

    input.dispatchEvent(event);

    expect(onOpenCommandPalette).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('still prevents unmodified Backspace outside inputs', () => {
    render(<ShortcutHarness actions={{}} />);
    const event = new KeyboardEvent('keydown', {
      key: 'Backspace',
      bubbles: true,
      cancelable: true,
    });

    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  // The vim find line closes on Enter or Escape, so its input is gone before
  // the key reaches the window: the key was still typed in it.
  it.each([
    ['Enter', 'onToggleToolbar'],
    ['Escape', 'onEscape'],
  ] as const)('skips %s typed in an input its own handler removes', (key, action) => {
    const handler = vi.fn();
    render(<ShortcutHarness actions={{ [action]: handler }} />);
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    field.addEventListener('keydown', () => field.remove());

    const event = keyboardEventFor(field, { key });

    expect(document.activeElement).toBe(document.body);
    expect(handler).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('preserves mouse defaults when a contextual shortcut declines the action', () => {
    localStorage.setItem('customShortcuts', JSON.stringify({ onHighlightSelection: ['MouseX1'] }));
    const onHighlightSelection = vi.fn(() => false);
    render(<ShortcutHarness actions={{ onHighlightSelection }} />);
    const events = ['mousedown', 'mouseup', 'auxclick'].map(
      (type) => new MouseEvent(type, { button: 3, bubbles: true, cancelable: true }),
    );

    for (const event of events) window.dispatchEvent(event);

    expect(onHighlightSelection).toHaveBeenCalledOnce();
    expect(events.every((event) => !event.defaultPrevented)).toBe(true);
  });

  it('prevents only the mouseup default when a mouse shortcut is handled', () => {
    localStorage.setItem('customShortcuts', JSON.stringify({ onHighlightSelection: ['MouseX1'] }));
    const onHighlightSelection = vi.fn(() => true);
    render(<ShortcutHarness actions={{ onHighlightSelection }} />);
    const events = ['mousedown', 'mouseup', 'auxclick'].map(
      (type) => new MouseEvent(type, { button: 3, bubbles: true, cancelable: true }),
    );

    for (const event of events) window.dispatchEvent(event);

    expect(onHighlightSelection).toHaveBeenCalledOnce();
    expect(events.map((event) => event.defaultPrevented)).toEqual([false, true, false]);
  });

  // The highlight button in the Read Aloud player and the media notification
  // (#6060) runs whichever highlight its binding names, for the book it plays.
  it('runs the action the highlight button is bound to', async () => {
    const onTTSHighlightSentence = vi.fn();
    const onTTSHighlightParagraph = vi.fn();
    const { unmount } = render(
      <ShortcutHarness actions={{ onTTSHighlightSentence, onTTSHighlightParagraph }} />,
    );

    await eventDispatcher.dispatch('shortcut-button', {
      key: MEDIA_HIGHLIGHT_KEY,
      bookKey: 'book-1',
    });
    expect(onTTSHighlightSentence).toHaveBeenCalledOnce();
    expect((onTTSHighlightSentence.mock.calls[0]![0] as MessageEvent).data.bookKey).toBe('book-1');
    expect(onTTSHighlightParagraph).not.toHaveBeenCalled();
    unmount();

    localStorage.setItem(
      'customShortcuts',
      JSON.stringify({
        onTTSHighlightSentence: ['shift+m'],
        onTTSHighlightParagraph: [MEDIA_HIGHLIGHT_KEY],
      }),
    );
    render(<ShortcutHarness actions={{ onTTSHighlightSentence, onTTSHighlightParagraph }} />);
    await eventDispatcher.dispatch('shortcut-button', { key: MEDIA_HIGHLIGHT_KEY });
    expect(onTTSHighlightSentence).toHaveBeenCalledOnce();
    expect(onTTSHighlightParagraph).toHaveBeenCalledOnce();
  });

  it('leaves the highlight button to a binding being recorded', async () => {
    const onTTSHighlightSentence = vi.fn();
    render(<ShortcutHarness actions={{ onTTSHighlightSentence }} />);
    const recorder = document.createElement('div');
    recorder.dataset['shortcutRecording'] = 'true';
    document.body.append(recorder);

    await eventDispatcher.dispatch('shortcut-button', { key: MEDIA_HIGHLIGHT_KEY });

    recorder.remove();
    expect(onTTSHighlightSentence).not.toHaveBeenCalled();
  });

  it('requires a modifier for direct iframe shortcuts from inputs', () => {
    localStorage.setItem(
      'customShortcuts',
      JSON.stringify({ onOpenCommandPalette: ['p', 'ctrl+p'] }),
    );
    const onOpenCommandPalette = vi.fn(() => true);
    render(
      <ShortcutHarness
        actions={{ onOpenCommandPalette }}
        options={{ allowInInputs: true, requireModifierInInputs: true }}
      />,
    );
    const iframeInput = document.createElement('input');

    const unmodifiedHandled = eventDispatcher.dispatchSync('iframe-shortcut-keydown', {
      bookKey: 'book-1',
      event: keyboardEventFor(iframeInput, { key: 'p', code: 'KeyP' }),
    });

    expect(unmodifiedHandled).toBe(false);
    expect(onOpenCommandPalette).not.toHaveBeenCalled();

    const modifiedHandled = eventDispatcher.dispatchSync('iframe-shortcut-keydown', {
      bookKey: 'book-1',
      event: keyboardEventFor(iframeInput, { key: 'p', code: 'KeyP', ctrlKey: true }),
    });

    expect(modifiedHandled).toBe(true);
    expect(onOpenCommandPalette).toHaveBeenCalledOnce();
  });

  // #10220: a fixed-layout page loads as XHTML, where a tag name is lowercase.
  it('leaves a key typed in a text field of an XHTML page to the field', () => {
    const onGoRight = vi.fn(() => true);
    render(<ShortcutHarness actions={{ onGoRight }} />);
    const press = (target: HTMLElement) =>
      eventDispatcher.dispatchSync('iframe-shortcut-keydown', {
        bookKey: 'book-1',
        event: keyboardEventFor(target, { key: 'l' }),
      });
    // happy-dom has the name in capitals, whatever the type of the document.
    const field = document.createElement('textarea');
    Object.defineProperty(field, 'tagName', { value: 'textarea' });

    expect(press(field)).toBe(false);
    expect(onGoRight).not.toHaveBeenCalled();
    expect(press(document.createElement('p'))).toBe(true);
    expect(onGoRight).toHaveBeenCalledOnce();
  });

  // Enter on a sidebar row (a bookmark, a search result) both opened the row
  // and toggled the toolbar, which then took focus from the destination.
  it.each(['Enter', ' '])('leaves %j on a role="button" element to the element', (key) => {
    localStorage.setItem(
      'customShortcuts',
      JSON.stringify({ onToggleToolbar: ['Enter'], onGoRight: [' '] }),
    );
    const onToggleToolbar = vi.fn();
    const onGoRight = vi.fn();
    render(<ShortcutHarness actions={{ onToggleToolbar, onGoRight }} />);
    const row = document.createElement('li');
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    document.body.appendChild(row);
    const plain = document.createElement('div');
    document.body.appendChild(plain);
    try {
      keyboardEventFor(row, { key });
      expect(onToggleToolbar).not.toHaveBeenCalled();
      expect(onGoRight).not.toHaveBeenCalled();

      keyboardEventFor(plain, { key });
      expect(onToggleToolbar.mock.calls.length + onGoRight.mock.calls.length).toBe(1);
    } finally {
      row.remove();
      plain.remove();
    }
  });

  it('preserves iframe button activation while allowing noninteractive shortcuts', () => {
    localStorage.setItem('customShortcuts', JSON.stringify({ onOpenCommandPalette: ['Enter'] }));
    const onOpenCommandPalette = vi.fn(() => true);
    render(
      <ShortcutHarness
        actions={{ onOpenCommandPalette }}
        options={{ allowInInputs: true, requireModifierInInputs: true }}
      />,
    );

    const buttonHandled = eventDispatcher.dispatchSync('iframe-shortcut-keydown', {
      bookKey: 'book-1',
      event: keyboardEventFor(document.createElement('button'), {
        key: 'Enter',
        code: 'Enter',
      }),
    });
    const contentHandled = eventDispatcher.dispatchSync('iframe-shortcut-keydown', {
      bookKey: 'book-1',
      event: keyboardEventFor(document.createElement('div'), {
        key: 'Enter',
        code: 'Enter',
      }),
    });

    expect(buttonHandled).toBe(false);
    expect(contentHandled).toBe(true);
    expect(onOpenCommandPalette).toHaveBeenCalledOnce();
  });
});
