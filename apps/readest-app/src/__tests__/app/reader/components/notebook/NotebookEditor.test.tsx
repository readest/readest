// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotebookEditor from '@/app/reader/components/notebook/NotebookEditor';
import { useNotebookDocumentStore } from '@/store/notebookDocumentStore';
import { BookNote } from '@/types/book';

const flushNotebookDocument = vi.fn(async (_bookKey: string) => 'saved');
const handleOpenAnnotations = vi.fn();
const onDeleteExcerpt = vi.fn();
const defaultProps = {
  bookKey: 'book-view',
  handleOpenAnnotations,
  excerpts: [] as BookNote[],
  onDeleteExcerpt,
};
vi.mock('@/app/reader/hooks/useNotebookDocumentCoordinator', () => ({
  flushNotebookDocument: (bookKey: string) => flushNotebookDocument(bookKey),
}));
const openExternalUrl = vi.fn();
vi.mock('@/utils/open', () => ({ openExternalUrl: (url: string) => openExternalUrl(url) }));

const typeAndSelect = (text: string, start: number, end: number) => {
  const editor = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Notebook' });
  fireEvent.input(editor, { target: { value: text } });
  editor.setSelectionRange(start, end);
  return editor;
};

describe('NotebookEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotebookDocumentStore.getState().reset();
    useNotebookDocumentStore.getState().hydrate('book', '', null);
  });

  afterEach(cleanup);

  it('renders a selectable, spellchecked raw Markdown editor as the blank state', async () => {
    render(<NotebookEditor {...defaultProps} />);
    const editor = await screen.findByRole('textbox', { name: 'Notebook' });
    expect(editor.getAttribute('placeholder')).toBe('Start writing about this book…');
    expect(editor.closest('[dir]')?.getAttribute('dir')).toBe('auto');
    expect(editor.getAttribute('spellcheck')).toBe('true');
    expect(editor.classList.contains('select-text')).toBe(true);
    expect(screen.queryByText('No Notes')).toBeNull();
  });

  it('shows the formatting under the text while editing', async () => {
    const { container } = render(<NotebookEditor {...defaultProps} />);
    const editor = await screen.findByRole('textbox', { name: 'Notebook' });
    fireEvent.input(editor, { target: { value: '**Alice** and <u>Rabbit</u>' } });
    expect(container.querySelector('strong')?.textContent ?? '').toContain('Alice');
    expect(container.querySelector('.ot-u')?.textContent).toBe('Rabbit');
  });

  it('formats selected Notebook text and renders a preview', async () => {
    render(<NotebookEditor {...defaultProps} />);
    const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Notebook' });
    fireEvent.input(editor, { target: { value: 'one\ntwo' } });
    editor.setSelectionRange(0, 7);
    fireEvent.click(screen.getByRole('button', { name: 'Bulleted List' }));
    expect(editor.value).toBe('- one\n- two');
    editor.setSelectionRange(2, 5);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    editor.setSelectionRange(12, 15);
    fireEvent.click(screen.getByRole('button', { name: 'Underline' }));
    expect(useNotebookDocumentStore.getState().sessions['book']?.content).toBe(
      '- **one**\n- <u>two</u>',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const preview = within(document.querySelector<HTMLElement>('.prose')!);
    expect(preview.getByText('one').tagName).toBe('STRONG');
    expect(preview.getByText('two').tagName).toBe('U');
    expect(preview.getByText('two').closest('li')).toBeTruthy();
  });

  it('keeps the whitespace of a selection outside the bold markers', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    const editor = typeAndSelect('one two', 0, 4);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(editor.value).toBe('**one** two');
  });

  it('leaves blank lines out of a bulleted list', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    const editor = typeAndSelect('one\n\ntwo', 0, 8);
    fireEvent.click(screen.getByRole('button', { name: 'Bulleted List' }));
    expect(editor.value).toBe('- one\n\n- two');
  });

  it('removes bold, underline and bullets when applied again', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    const editor = typeAndSelect('**one** <u>two</u>', 2, 5);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(editor.value).toBe('one <u>two</u>');
    editor.setSelectionRange(4, 14);
    fireEvent.click(screen.getByRole('button', { name: 'Underline' }));
    expect(editor.value).toBe('one two');
    typeAndSelect('- one\n- two', 0, 11);
    fireEvent.click(screen.getByRole('button', { name: 'Bulleted List' }));
    expect(editor.value).toBe('one\ntwo');
  });

  it('starts a bulleted list on an empty line', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    const editor = typeAndSelect('', 0, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Bulleted List' }));
    expect(editor.value).toBe('- ');
  });

  it('bolds each line of a selection across paragraphs and list items', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    const editor = typeAndSelect('one\n\n- two\n- three', 0, 18);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(editor.value).toBe('**one**\n\n- **two**\n- **three**');
    editor.setSelectionRange(0, editor.value.length);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(editor.value).toBe('one\n\n- two\n- three');
  });

  it('keeps a list marker outside the markers and formatted lines as they are', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    const editor = typeAndSelect('- one', 0, 5);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(editor.value).toBe('- **one**');
    typeAndSelect('one\n<u>two</u>', 0, 14);
    fireEvent.click(screen.getByRole('button', { name: 'Underline' }));
    expect(editor.value).toBe('<u>one</u>\n<u>two</u>');
  });

  it('treats separate formatted spans on a line as unformatted', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    const editor = typeAndSelect('<u>one</u> and <u>two</u>\nthree', 0, 31);
    fireEvent.click(screen.getByRole('button', { name: 'Underline' }));
    expect(editor.value).toBe('<u><u>one</u> and <u>two</u></u>\n<u>three</u>');
    typeAndSelect(editor.value, 0, editor.value.length);
    fireEvent.click(screen.getByRole('button', { name: 'Underline' }));
    expect(editor.value).toBe('<u>one</u> and <u>two</u>\nthree');
  });

  it('toggles Bold off a line that holds bold spans', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    const editor = typeAndSelect('**one** and **two**\nthree', 0, 25);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(editor.value).toBe('****one** and **two****\n**three**');
    typeAndSelect(editor.value, 0, editor.value.length);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(editor.value).toBe('**one** and **two**\nthree');
    typeAndSelect('***one***', 0, 9);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(editor.value).toBe('*one*');
  });

  it('bolds pasted lines that hold a Unicode line separator', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    const editor = typeAndSelect('one\u2028two\nthree', 0, 13);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(editor.value).toBe('**one\u2028two**\n**three**');
  });

  it('keeps the preview selectable and an empty link inert', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    typeAndSelect('[source]()', 0, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const link = screen.getByText('source');
    expect(link.closest('.select-text')).toBeTruthy();
    expect(fireEvent.click(link)).toBe(false);
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it('opens a link in the preview outside the app', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    typeAndSelect('[source](https://example.com/a)', 0, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const link = screen.getByRole('link', { name: 'source' });
    expect(fireEvent.click(link)).toBe(false);
    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/a');
  });

  it('names the way back to editing while previewing', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('textbox', { name: 'Notebook' })).toBeTruthy();
  });

  it('updates the isolated document session while typing', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });

    fireEvent.input(screen.getByRole('textbox', { name: 'Notebook' }), {
      target: { value: '# Reading notes' },
    });

    expect(useNotebookDocumentStore.getState().sessions['book']).toMatchObject({
      content: '# Reading notes',
      status: 'dirty',
      revision: 1,
    });
  });

  it('waits until compositionend before validating IME input', async () => {
    render(<NotebookEditor {...defaultProps} />);
    const editor = await screen.findByRole('textbox', { name: 'Notebook' });

    fireEvent.compositionStart(editor);
    fireEvent.input(editor, { target: { value: '你' } });
    expect(useNotebookDocumentStore.getState().sessions['book']?.content).toBe('');

    fireEvent.compositionEnd(editor, { currentTarget: { value: '你' } });
    expect(useNotebookDocumentStore.getState().sessions['book']?.content).toBe('你');
  });

  it('flushes on the save shortcut and blur', async () => {
    render(<NotebookEditor {...defaultProps} />);
    const editor = await screen.findByRole('textbox', { name: 'Notebook' });

    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
    fireEvent.blur(editor);

    expect(flushNotebookDocument).toHaveBeenCalledTimes(2);
    expect(flushNotebookDocument).toHaveBeenCalledWith('book-view');
  });

  it('shows local durability status in a polite live region', async () => {
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });

    act(() => {
      useNotebookDocumentStore.getState().mutate('book', 'draft');
      useNotebookDocumentStore.getState().markSaving('book', 1);
    });
    expect(screen.getByRole('status').textContent).toBe('Saving…');

    act(() => {
      useNotebookDocumentStore.getState().markSaved('book', 1, 'draft', 100);
    });
    expect(screen.getByRole('status').textContent).toBe('Saved');
  });

  it('offers both recovery choices without overwriting either copy', async () => {
    useNotebookDocumentStore.getState().reset();
    useNotebookDocumentStore.getState().hydrate('book', 'latest saved', 200, 'local draft');
    render(<NotebookEditor {...defaultProps} />);
    await screen.findByRole('textbox', { name: 'Notebook' });

    expect((screen.getByRole('textbox', { name: 'Notebook' }) as HTMLTextAreaElement).value).toBe(
      'latest saved',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Recover draft' }));

    expect(useNotebookDocumentStore.getState().sessions['book']).toMatchObject({
      content: 'local draft',
      status: 'dirty',
    });
    const editor = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Notebook' });
    expect(editor.value).toBe('local draft');
    fireEvent.input(editor, { target: { value: `${editor.value}!` } });
    expect(useNotebookDocumentStore.getState().sessions['book']?.content).toBe('local draft!');
  });

  it('shows a Notebook synced from another device, and types on top of it', async () => {
    useNotebookDocumentStore.getState().reset();
    useNotebookDocumentStore.getState().hydrate('book', 'old', 100);
    render(<NotebookEditor {...defaultProps} />);
    const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Notebook' });

    act(() => {
      useNotebookDocumentStore.getState().applyRemote('book', 'from another device', 200);
    });

    expect(editor.value).toBe('from another device');
    fireEvent.input(editor, { target: { value: `${editor.value}!` } });
    expect(useNotebookDocumentStore.getState().sessions['book']?.content).toBe(
      'from another device!',
    );
  });

  it('shows excerpts above the editor and can delete them', async () => {
    const excerpt: BookNote = {
      id: 'excerpt-1',
      type: 'excerpt',
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
      text: 'To be, or not to be',
      note: '',
      createdAt: 1000,
      updatedAt: 1000,
    };
    const onDeleteExcerpt = vi.fn();

    render(
      <NotebookEditor
        bookKey='book-view'
        handleOpenAnnotations={handleOpenAnnotations}
        excerpts={[excerpt]}
        onDeleteExcerpt={onDeleteExcerpt}
      />,
    );
    await screen.findByRole('textbox', { name: 'Notebook' });

    expect(screen.getByText('Excerpts')).toBeTruthy();
    expect(screen.getAllByText('To be, or not to be')).toHaveLength(2);
    expect(
      screen
        .getByRole('textbox', { name: 'Notebook' })
        .compareDocumentPosition(screen.getByText('Excerpts')) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();

    fireEvent.click(screen.getByText('To be, or not to be', { selector: 'summary span' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDeleteExcerpt).toHaveBeenCalledWith(excerpt);
  });

  it('shows the note an excerpt carries under its text', async () => {
    const excerpt: BookNote = {
      id: 'excerpt-2',
      type: 'excerpt',
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
      text: 'Curiouser and curiouser',
      note: 'Written in Grimmory',
      createdAt: 1000,
      updatedAt: 1000,
    };
    render(<NotebookEditor {...defaultProps} excerpts={[excerpt]} />);
    await screen.findByRole('textbox', { name: 'Notebook' });

    const note = screen.getByText('Written in Grimmory');
    expect(note.closest('details')).toBe(
      screen.getByText('Curiouser and curiouser', { selector: 'summary span' }).closest('details'),
    );
  });
});
