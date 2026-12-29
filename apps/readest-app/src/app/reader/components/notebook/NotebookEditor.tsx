import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Lexer } from 'marked';
import { MdFormatBold, MdFormatListBulleted, MdFormatUnderlined } from 'react-icons/md';
import { parseNoteMarkdown } from '../../utils/noteMarkdown';
import { PiCaretDown, PiNotePencil } from 'react-icons/pi';
import { getDirFromUILanguage } from '@/utils/rtl';
import { openExternalUrl } from '@/utils/open';
import type { TextEditorRef } from '@/components/TextEditor';
import { useTranslation } from '@/hooks/useTranslation';
import { useNotebookDocumentStore } from '@/store/notebookDocumentStore';
import { BookNote } from '@/types/book';
import { flushNotebookDocument } from '../../hooks/useNotebookDocumentCoordinator';
import NotebookMarkdownEditor from './NotebookMarkdownEditor';

interface NotebookEditorProps {
  bookKey: string;
  handleOpenAnnotations: () => void;
  excerpts: BookNote[];
  onDeleteExcerpt: (excerpt: BookNote) => void;
}

const NotebookEditor: React.FC<NotebookEditorProps> = ({
  bookKey,
  handleOpenAnnotations,
  excerpts,
  onDeleteExcerpt,
}) => {
  const _ = useTranslation();
  const bookHash = bookKey.split('-')[0]!;
  const session = useNotebookDocumentStore((state) => state.sessions[bookHash]);
  const mutate = useNotebookDocumentStore((state) => state.mutate);
  const setSelection = useNotebookDocumentStore((state) => state.setSelection);
  const chooseRecovery = useNotebookDocumentStore((state) => state.chooseRecovery);
  const editorRef = useRef<TextEditorRef>(null);
  const composingRef = useRef(false);
  const [preview, setPreview] = useState(false);
  const content = session?.content ?? '';
  const previewHtml = useMemo(
    () =>
      preview
        ? parseNoteMarkdown(content, undefined, (alt) =>
            alt ? _('[Image: {{alt}}]', { alt }) : _('[Image]'),
          )
        : '',
    [preview, content, _],
  );
  // Text replaced from outside the editor (a sync from another device,
  // Recover draft, Discard) has to reach it, or the next keystroke saves the
  // old text over it. Typing already matches, and a composition is left alone.
  useEffect(() => {
    const editor = editorRef.current;
    if (editor && !composingRef.current && editor.getValue() !== content) {
      editor.setValue(content);
    }
  }, [content]);

  if (!session) return null;

  const applyContent = (value: string) => {
    const result = mutate(bookHash, value);
    if (!result.accepted) editorRef.current?.setValue(session.content);
    return result.accepted;
  };

  const format = (kind: 'bold' | 'underline' | 'bullet') => {
    const editor = editorRef.current?.getElement();
    if (!editor || composingRef.current || session.status === 'recovery-choice') return;
    const { value } = editor;
    let { selectionStart: start, selectionEnd: end } = editor;
    let replacement: string;
    let caret: number | undefined;
    if (kind === 'bullet') {
      start = start > 0 ? value.lastIndexOf('\n', start - 1) + 1 : 0;
      const lastLineEnd = value.indexOf(
        '\n',
        end > start && value[end - 1] === '\n' ? end - 1 : end,
      );
      end = lastLineEnd < 0 ? value.length : lastLineEnd;
      const bullet = /^(\s*)[-+*]\s/;
      const lines = value.slice(start, end).split('\n');
      const content = lines.filter((line) => line.trim());
      const listed = content.length > 0 && content.every((line) => bullet.test(line));
      replacement = lines
        .map((line) => {
          if (content.length && !line.trim()) return line;
          if (listed) return line.replace(bullet, '$1');
          return bullet.test(line) ? line : `- ${line}`;
        })
        .join('\n');
    } else {
      const [open, close] = kind === 'bold' ? ['**', '**'] : ['<u>', '</u>'];
      // Markdown ignores `**` beside whitespace, so the edges stay outside.
      while (start < end && /\s/.test(value[start]!)) start++;
      while (end > start && /\s/.test(value[end - 1]!)) end--;
      // One span covering the whole text: `<u>a</u> b <u>c</u>` is two,
      // `<u><u>a</u> b</u>` is one. Bold's markers are all `**`, so Markdown
      // pairs them: `**a** b **c**` is two spans, `****a** b**` one.
      const isWrapped = (text: string) => {
        if (open === close) {
          // `***a***` is italic around the bold span.
          let [token, ...rest] = Lexer.lexInline(text);
          if (token?.type === 'em' && token.tokens?.length === 1) token = token.tokens[0];
          return !rest.length && token?.type === 'strong';
        }
        if (text.length < open.length + close.length) return false;
        if (!text.startsWith(open) || !text.endsWith(close)) return false;
        const inner = text.slice(open.length, -close.length);
        let depth = 0;
        for (let i = 0; i < inner.length; i++) {
          if (inner.startsWith(open, i)) {
            depth++;
            i += open.length - 1;
          } else if (inner.startsWith(close, i)) {
            if (--depth < 0) return false;
            i += close.length - 1;
          }
        }
        return depth === 0;
      };
      const text = value.slice(start, end);
      if (
        start >= open.length &&
        value.slice(start - open.length, start) === open &&
        value.slice(end, end + close.length) === close
      ) {
        start -= open.length;
        end += close.length;
        replacement = text;
      } else if (!text) {
        replacement = `${open}${close}`;
        caret = start + open.length;
      } else {
        // Markdown can't carry the markers across paragraphs or list items,
        // so each line gets its own pair, after any list marker.
        const lines = text.split('\n').map((line) => /^(\s*(?:[-+*]\s+)?)(.*?)(\s*)$/s.exec(line)!);
        const unwrap = lines.every(([, , body]) => !body || isWrapped(body));
        replacement = lines
          .map(([line, marker, body, rest]) => {
            if (!body || (!unwrap && isWrapped(body))) return line;
            const inner = unwrap
              ? body.slice(open.length, -close.length)
              : `${open}${body}${close}`;
            return `${marker}${inner}${rest}`;
          })
          .join('\n');
      }
    }
    editor.focus();
    editor.setSelectionRange(start, end);
    // insertText keeps the edit on the undo stack, which setRangeText doesn't.
    if (!document.execCommand?.('insertText', false, replacement)) {
      editor.setRangeText(replacement, start, end, 'end');
      if (!applyContent(editor.value)) return;
    }
    caret ??= start + replacement.length;
    editor.setSelectionRange(caret, caret);
    setSelection(bookHash, caret, caret);
  };

  const status = (() => {
    if (session.status === 'saving') return _('Saving…');
    if (session.status === 'error') return _("Couldn't save");
    if (session.status === 'waiting-for-position') return _('Waiting for a valid book position');
    if (session.status === 'clean' && session.hasEdited) return _('Saved');
    return '';
  })();

  return (
    // The editor's chrome follows the UI language; the excerpts and the
    // notebook text keep their own direction (dir='auto').
    <div
      className='flex min-h-0 flex-1 flex-col gap-2 px-3 pb-2'
      dir={getDirFromUILanguage() === 'rtl' ? 'rtl' : 'ltr'}
    >
      {session.status === 'recovery-choice' && (
        <div className='eink-bordered bg-base-100 rounded-lg border p-3 text-sm'>
          <p>{_('Unsaved Notebook changes conflict with the latest saved version.')}</p>
          <div className='mt-2 flex justify-end gap-2'>
            <button
              type='button'
              className='eink-bordered btn btn-ghost h-8 min-h-8 px-3'
              onClick={() => chooseRecovery(bookHash, 'latest')}
            >
              {_('Use latest saved')}
            </button>
            <button
              type='button'
              className='btn btn-contrast h-8 min-h-8 px-3'
              onClick={() => chooseRecovery(bookHash, 'recover')}
            >
              {_('Recover draft')}
            </button>
          </div>
        </div>
      )}
      {excerpts.length > 0 && (
        <section className='shrink-0' aria-labelledby='notebook-excerpts-heading'>
          <h2 id='notebook-excerpts-heading' className='content font-size-base mb-1'>
            {_('Excerpts')}
          </h2>
          <ul className='max-h-48 overflow-y-auto'>
            {excerpts.map((excerpt) => (
              <li key={excerpt.id} className='mb-2'>
                <details className='booknote-item eink-bordered border-base-300 bg-base-100 group rounded-lg border'>
                  <summary className='focus-visible:ring-base-content/15 flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium focus-visible:outline-hidden focus-visible:ring-2'>
                    <span dir='auto' className='line-clamp-1 min-w-0 flex-1'>
                      {excerpt.text}
                    </span>
                    <PiCaretDown
                      aria-hidden='true'
                      className='size-4 shrink-0 transition-transform group-open:rotate-180'
                    />
                  </summary>
                  <div className='font-size-xs select-text px-3 pb-2'>
                    <p dir='auto' className='hyphens-auto text-justify'>
                      {excerpt.text}
                    </p>
                    {excerpt.note && (
                      <p dir='auto' className='text-base-content/70 mt-1 whitespace-pre-wrap'>
                        {excerpt.note}
                      </p>
                    )}
                    <div className='flex justify-end'>
                      <button
                        type='button'
                        aria-label={_('Delete')}
                        onClick={() => onDeleteExcerpt(excerpt)}
                        className='eink-bordered btn btn-ghost h-8 min-h-8 px-2 text-xs font-normal max-sm:h-11 max-sm:min-h-11'
                      >
                        {_('Delete')}
                      </button>
                    </div>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div
        role='group'
        aria-label={_('Notebook Formatting')}
        className='flex shrink-0 flex-wrap gap-1'
      >
        {(
          [
            ['bold', _('Bold'), MdFormatBold],
            ['underline', _('Underline'), MdFormatUnderlined],
            ['bullet', _('Bulleted List'), MdFormatListBulleted],
          ] as const
        ).map(([kind, label, Icon]) => (
          <button
            key={kind}
            type='button'
            aria-label={label}
            title={label}
            className='btn btn-ghost size-8 min-h-8 p-0 max-sm:size-11'
            disabled={preview || session.status === 'recovery-choice'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => format(kind)}
          >
            <Icon size={18} aria-hidden='true' />
          </button>
        ))}
        <button
          type='button'
          className='btn btn-ghost ms-auto h-8 min-h-8 px-2 text-xs max-sm:h-11'
          onClick={() => setPreview(!preview)}
        >
          {preview ? _('Edit') : _('Preview')}
        </button>
      </div>
      <div className='eink-bordered bg-base-100 min-h-0 flex-1 rounded-lg border p-3'>
        {preview && (
          // Links open outside the app; the reader window must stay on Readest.
          <div
            className='prose prose-sm h-full max-w-none select-text overflow-y-auto'
            dir='auto'
            onClick={(event) => {
              const link = (event.target as Element).closest('a');
              if (!link) return;
              event.preventDefault();
              const href = link.getAttribute('href') ?? '';
              if (/^https?:\/\//i.test(href)) openExternalUrl(href);
            }}
            dangerouslySetInnerHTML={{ __html: previewHtml }}
          />
        )}
        <NotebookMarkdownEditor
          ref={editorRef}
          value={session.content}
          onChange={(value) => {
            if (!composingRef.current) applyContent(value);
          }}
          onSave={() => void flushNotebookDocument(bookKey)}
          onBlur={() => void flushNotebookDocument(bookKey)}
          onSelect={(start, end) => setSelection(bookHash, start, end)}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(value) => {
            composingRef.current = false;
            applyContent(value);
          }}
          placeholder={_('Start writing about this book…')}
          ariaLabel={_('Notebook')}
          className={preview ? 'hidden' : 'h-full min-h-0'}
        />
      </div>
      <div className='flex min-h-8 flex-wrap items-center gap-2 text-xs'>
        <button
          type='button'
          onClick={handleOpenAnnotations}
          className='eink-bordered btn btn-ghost h-8 min-h-8 gap-1 px-2 text-xs font-normal max-sm:h-11 max-sm:min-h-11'
        >
          <PiNotePencil size={16} />
          {_('All notes')}
        </button>
        <span className='text-error flex-1'>
          {session.error === 'size-limit'
            ? _('Notebook is too large to save. Copy or remove some text to continue.')
            : !session.recoveryAvailable && session.revision > session.savedRevision
              ? _('Notebook recovery is unavailable. Keep this book open until it saves.')
              : ''}
        </span>
        <span role='status' aria-live='polite' className='text-base-content/60 ms-auto shrink-0'>
          {status}
        </span>
      </div>
    </div>
  );
};

export default NotebookEditor;
