// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import NotebookMarkdownEditor from '@/app/reader/components/notebook/NotebookMarkdownEditor';
import type { TextEditorRef } from '@/components/TextEditor';

const setup = async (value = '') => {
  const props = {
    value,
    onChange: vi.fn(),
    onBlur: vi.fn(),
    onSave: vi.fn(),
    onSelect: vi.fn(),
    onCompositionStart: vi.fn(),
    onCompositionEnd: vi.fn(),
    placeholder: 'Start writing',
    ariaLabel: 'Notebook',
  };
  const ref = createRef<TextEditorRef>();
  const view = render(<NotebookMarkdownEditor ref={ref} {...props} />);
  const textarea = (await screen.findByRole('textbox', {
    name: 'Notebook',
  })) as HTMLTextAreaElement;
  const styled = () => view.container.querySelector('.overtype-preview')!;
  return { props, ref, textarea, styled };
};

describe('NotebookMarkdownEditor', () => {
  afterEach(() => cleanup());

  it('shows the note formatted under the textarea', async () => {
    const { textarea, styled } = await setup('**bold** and <u>under</u> x ~~gone~~\n- item');
    expect(textarea.value).toBe('**bold** and <u>under</u> x ~~gone~~\n- item');
    expect(styled().querySelector('strong')?.textContent).toContain('bold');
    expect(styled().querySelector('.ot-u')?.textContent).toBe('under');
    // Strikethrough runs through patches/overtype, which drops its lookbehind.
    expect(styled().querySelector('del')?.textContent).toBe('~~gone~~');
    // Every character stays, so the styled copy lines up with the textarea.
    expect(styled().textContent?.replace(/\n/g, '')).toBe(textarea.value.replace(/\n/g, ''));
  });

  it('reports typing, IME composition and the save shortcut', async () => {
    const { props, textarea, styled } = await setup();
    fireEvent.compositionStart(textarea);
    expect(props.onCompositionStart).toHaveBeenCalled();
    textarea.value = '**中文**';
    fireEvent.input(textarea);
    expect(props.onChange).toHaveBeenLastCalledWith('**中文**');
    expect(styled().querySelector('strong')?.textContent).toContain('中文');
    fireEvent.compositionEnd(textarea);
    expect(props.onCompositionEnd).toHaveBeenCalledWith('**中文**');
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(props.onSave).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });

  it('continues a list on Enter, but not on the Enter that confirms an IME candidate', async () => {
    const { textarea } = await setup('- 中文');
    // happy-dom has no execCommand, which OverType inserts list items with.
    document.execCommand = (command: string, _showUI?: boolean, text?: string) => {
      textarea.setRangeText(text ?? '', textarea.selectionStart, textarea.selectionEnd, 'end');
      return command === 'insertText';
    };
    onTestFinished(() => {
      Reflect.deleteProperty(document, 'execCommand');
    });
    textarea.setSelectionRange(4, 4);
    // Chrome confirms while composing; Safari ends the composition first but
    // still sends keyCode 229.
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true, keyCode: 229 });
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
    expect(textarea.value).toBe('- 中文');
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 13 });
    expect(textarea.value).toBe('- 中文\n- ');
  });

  it('exposes the textarea and replaces its text through the ref', async () => {
    const { ref, textarea, styled } = await setup('one');
    expect(ref.current?.getElement()).toBe(textarea);
    ref.current?.setValue('**two**');
    expect(textarea.value).toBe('**two**');
    expect(styled().querySelector('strong')?.textContent).toContain('two');
  });
});
