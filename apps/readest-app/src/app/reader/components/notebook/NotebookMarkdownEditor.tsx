import clsx from 'clsx';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { OverTypeInstance, Theme } from 'overtype';
import type { TextEditorRef } from '@/components/TextEditor';

interface NotebookMarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  onSave: () => void;
  onSelect: (start: number, end: number) => void;
  onCompositionStart: () => void;
  onCompositionEnd: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  className?: string;
}

// Theme colors, so dark mode and e-ink follow the app.
const text = 'var(--color-base-content)';
const muted = 'color-mix(in oklab, var(--color-base-content) 45%, transparent)';
const THEME: Theme = {
  name: 'readest',
  colors: {
    bgPrimary: 'transparent',
    bgSecondary: 'transparent',
    text,
    textPrimary: text,
    textSecondary: muted,
    h1: text,
    h2: text,
    h3: text,
    strong: text,
    em: text,
    del: text,
    code: text,
    blockquote: text,
    hr: muted,
    link: text,
    codeBg: 'color-mix(in oklab, var(--color-base-content) 10%, transparent)',
    syntaxMarker: muted,
    syntax: muted,
    listMarker: muted,
    rawLine: muted,
    placeholder: muted,
    cursor: text,
    selection: 'color-mix(in oklab, var(--color-primary) 25%, transparent)',
  },
};

// Markdown has no underline; notes write `<u>`, which OverType shows as text.
// Wrapping keeps every character, which the overlay's alignment needs.
const underline = (html: string) =>
  html.replace(
    /(&lt;u&gt;)(.*?)(&lt;\/u&gt;)/g,
    '<span class="syntax-marker">$1</span><span class="ot-u">$2</span><span class="syntax-marker">$3</span>',
  );

/**
 * The Notebook's text area: OverType lays a styled copy of the Markdown under
 * a transparent textarea, so bold, lists and links show as you type while
 * input, IME, spellcheck and undo stay the browser's own.
 */
const NotebookMarkdownEditor = forwardRef<TextEditorRef, NotebookMarkdownEditorProps>(
  (props, ref) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<OverTypeInstance | null>(null);
    const propsRef = useRef(props);
    propsRef.current = props;

    useImperativeHandle(ref, () => ({
      focus: () => editorRef.current?.focus(),
      blur: () => editorRef.current?.blur(),
      getValue: () => editorRef.current?.getValue() ?? '',
      setValue: (value: string) => editorRef.current?.setValue(value),
      getElement: () => editorRef.current?.textarea ?? null,
    }));

    useEffect(() => {
      let cancelled = false;
      import('overtype').then(({ default: OverType }) => {
        const host = hostRef.current;
        if (cancelled || !host) return;
        const { fontFamily, fontSize } = getComputedStyle(host);
        const { value, placeholder, ariaLabel } = propsRef.current;
        const [editor] = new OverType(host, {
          value,
          theme: THEME,
          // The textarea and the styled copy must share every letter width,
          // so bold is drawn as a stroke and italic keeps upright letters.
          fontFamily,
          fontSize,
          proportional: true,
          lineHeight: 1.6,
          padding: '0',
          mobile: { fontSize, padding: '0', lineHeight: 1.6 },
          // Follow the host, whose dir='auto' reads the note's own text.
          dir: 'auto',
          placeholder,
          spellcheck: true,
          textareaProps: { 'aria-label': ariaLabel },
          customSyntax: underline,
          onChange: (next) => propsRef.current.onChange(next),
          onBlur: () => propsRef.current.onBlur(),
        });
        if (!editor) return;
        const textarea = editor.textarea;
        textarea.classList.add('select-text');
        const select = () =>
          propsRef.current.onSelect(textarea.selectionStart, textarea.selectionEnd);
        for (const type of ['select', 'keyup', 'pointerup']) {
          textarea.addEventListener(type, select);
        }
        textarea.addEventListener('compositionstart', () => propsRef.current.onCompositionStart());
        textarea.addEventListener('compositionend', () =>
          propsRef.current.onCompositionEnd(textarea.value),
        );
        textarea.addEventListener(
          'keydown',
          (event) => {
            if (event.key !== 'Enter') return;
            // The Enter that confirms an IME candidate (Safari sends 229 after
            // compositionend) must not reach OverType's list continuation,
            // which listens on document.
            if (event.isComposing || event.keyCode === 229) {
              event.stopPropagation();
              return;
            }
            if (!(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            event.stopPropagation();
            propsRef.current.onSave();
          },
          true,
        );
        editorRef.current = editor;
      });
      return () => {
        cancelled = true;
        editorRef.current?.destroy();
        editorRef.current = null;
      };
    }, []);

    return (
      <div
        ref={hostRef}
        dir='auto'
        className={clsx(
          'content font-size-sm',
          // The link tooltip opens links with window.open; Preview opens them
          // outside the app instead.
          '[&_.ot-u]:underline! [&_.overtype-link-tooltip]:hidden!',
          props.className,
        )}
      />
    );
  },
);

NotebookMarkdownEditor.displayName = 'NotebookMarkdownEditor';

export default NotebookMarkdownEditor;
