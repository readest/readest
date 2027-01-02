// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));

const { mockAppService } = vi.hoisted(() => ({ mockAppService: {} }));

vi.mock('@/context/EnvContext', () => ({
  // Stable across renders, like the real provider's state value.
  useEnv: () => ({ appService: mockAppService }),
}));

const mockSelectFiles = vi.fn();
vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles: mockSelectFiles }),
}));

const mockImportNoteImage = vi.fn();
vi.mock('@/services/noteImages', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/noteImages')>();
  return { ...actual, importNoteImage: mockImportNoteImage };
});

const { default: AnnotationNoteEditor } = await import(
  '@/app/reader/components/annotator/AnnotationNoteEditor'
);

afterEach(cleanup);

describe('AnnotationNoteEditor', () => {
  it('opens focused and ready to type', () => {
    render(<AnnotationNoteEditor value='' onSave={vi.fn()} onCancel={vi.fn()} />);

    const editor = screen.getByRole('textbox');
    expect(document.activeElement).toBe(editor);
  });

  it('seeds the draft with the existing note text', () => {
    render(<AnnotationNoteEditor value='earlier thought' onSave={vi.fn()} onCancel={vi.fn()} />);

    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('earlier thought');
  });

  it('saves what was typed', () => {
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='' onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fresh thought' } });
    fireEvent.click(screen.getByText('Save'));

    expect(onSave).toHaveBeenCalledWith('fresh thought');
  });

  it('cancels from the button and from Escape', () => {
    const onCancel = vi.fn();
    render(<AnnotationNoteEditor value='' onSave={vi.fn()} onCancel={onCancel} />);

    fireEvent.click(screen.getByText('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('carries the shared note-editor test id so both surfaces are drivable', () => {
    render(<AnnotationNoteEditor value='' onSave={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByTestId('booknote-note-editor')).toBeTruthy();
  });

  it('offers an Add Image button', () => {
    render(<AnnotationNoteEditor value='' onSave={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByText('Add Image')).toBeTruthy();
  });

  it('adds the picked image without showing its reference, and saves it with the note', async () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'photo.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    mockSelectFiles.mockResolvedValue({
      files: [{ file: new File(['x'], 'photo.png', { type: 'image/png' }) }],
    });
    mockImportNoteImage.mockResolvedValue(attachment);
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='' onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.click(screen.getByText('Add Image'));

    await waitFor(() => expect(screen.getByLabelText('Remove image')).toBeTruthy());
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).not.toContain('attachment:');
    fireEvent.click(screen.getByText('Save'));

    expect(onSave).toHaveBeenCalledWith('![](attachment:img-1)', [attachment]);
  });

  it('removing an image also removes its reference from the text', async () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'photo.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    mockSelectFiles.mockResolvedValue({
      files: [{ file: new File(['x'], 'photo.png', { type: 'image/png' }) }],
    });
    mockImportNoteImage.mockResolvedValue(attachment);
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='' onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.click(screen.getByText('Add Image'));
    await waitFor(() => expect(screen.getByLabelText('Remove image')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Remove image'));
    fireEvent.click(screen.getByText('Save'));

    expect(onSave).toHaveBeenCalledWith('', []);
  });

  it('hides references when editing an existing note and re-appends them on save', () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'photo.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    const onSave = vi.fn();
    render(
      <AnnotationNoteEditor
        value={'earlier thought\n![](attachment:img-1)'}
        attachments={[attachment]}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );

    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('earlier thought');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited thought' } });
    fireEvent.click(screen.getByText('Save'));

    expect(onSave).toHaveBeenCalledWith('edited thought\n![](attachment:img-1)', [attachment]);
  });

  it('adds a pasted image through the same import path', async () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'image.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    mockImportNoteImage.mockClear();
    mockImportNoteImage.mockResolvedValue(attachment);
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='thought' onSave={onSave} onCancel={vi.fn()} />);

    const pasted = new File(['x'], 'image.png', { type: 'image/png' });
    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { files: [pasted], items: [] },
    });

    await waitFor(() => expect(screen.getByLabelText('Remove image')).toBeTruthy());
    expect(mockImportNoteImage).toHaveBeenCalledWith(mockAppService, pasted);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('thought');
    fireEvent.click(screen.getByText('Save'));
    expect(onSave).toHaveBeenCalledWith('thought\n![](attachment:img-1)', [attachment]);
  });

  it('leaves plain-text paste alone', () => {
    mockImportNoteImage.mockClear();
    render(<AnnotationNoteEditor value='' onSave={vi.fn()} onCancel={vi.fn()} />);

    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { files: [], items: [] },
    });

    expect(mockImportNoteImage).not.toHaveBeenCalled();
  });

  it('auto-saves on blur when the text changed', () => {
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='earlier' onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } });
    fireEvent.blur(screen.getByRole('textbox'));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith('edited');
  });

  it('does not auto-save on blur when nothing changed or the note is empty', () => {
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='earlier' onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.blur(screen.getByRole('textbox'));
    expect(onSave).not.toHaveBeenCalled();
    cleanup();

    render(<AnnotationNoteEditor value='' onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } });
    fireEvent.blur(screen.getByRole('textbox'));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('does not auto-save when focus moves to Cancel, and Cancel discards', () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(<AnnotationNoteEditor value='earlier' onSave={onSave} onCancel={onCancel} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } });
    fireEvent.blur(screen.getByRole('textbox'), { relatedTarget: screen.getByText('Cancel') });
    fireEvent.click(screen.getByText('Cancel'));

    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('auto-saves added images on blur, with their references', async () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'image.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    mockImportNoteImage.mockClear();
    mockImportNoteImage.mockResolvedValue(attachment);
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='' onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: {
        files: [new File(['x'], 'image.png', { type: 'image/png' })],
        items: [],
      },
    });
    await waitFor(() => expect(screen.getByLabelText('Remove image')).toBeTruthy());
    fireEvent.blur(screen.getByRole('textbox'));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith('![](attachment:img-1)', [attachment]);
  });

  it('auto-saves when pressing outside after picking an image, without refocusing the text', async () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'blue sample.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    mockSelectFiles.mockResolvedValue({
      files: [{ file: new File(['x'], 'blue sample.png', { type: 'image/png' }) }],
    });
    mockImportNoteImage.mockClear();
    mockImportNoteImage.mockResolvedValue(attachment);
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(<AnnotationNoteEditor value='' onSave={onSave} onCancel={onCancel} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fresh thought' } });
    fireEvent.click(screen.getByText('Add Image'));
    await waitFor(() => expect(screen.getByLabelText('Remove image')).toBeTruthy());

    // The native picker returns focus outside the textarea, so no blur
    // fires; pressing outside the popup must still save, not cancel.
    fireEvent.pointerDown(document.body);

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith('fresh thought\n![](attachment:img-1)', [attachment]);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('does not auto-save on a press inside the editor, so Cancel still discards', () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(<AnnotationNoteEditor value='earlier' onSave={onSave} onCancel={onCancel} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } });
    fireEvent.pointerDown(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Cancel'));

    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('waits for a pending import before saving', async () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'image.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    let finishImport!: (value: typeof attachment) => void;
    mockImportNoteImage.mockClear();
    mockImportNoteImage.mockReturnValue(
      new Promise((resolve) => {
        finishImport = resolve;
      }),
    );
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='thought' onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { files: [new File(['x'], 'image.png', { type: 'image/png' })], items: [] },
    });
    fireEvent.click(screen.getByText('Save'));
    expect(onSave).not.toHaveBeenCalled();
    finishImport(attachment);
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith('thought\n![](attachment:img-1)', [attachment]),
    );
  });

  it('merges overlapping imports and keeps a removal made meanwhile', async () => {
    const existing = {
      id: 'img-old',
      contentId: 'content-old',
      filename: 'old.png',
      mimeType: 'image/png',
      byteSize: 1,
      createdAt: 1,
    };
    const first = { ...existing, id: 'img-1', contentId: 'content-1' };
    const second = { ...existing, id: 'img-2', contentId: 'content-2' };
    const finishers: ((value: typeof first) => void)[] = [];
    mockImportNoteImage.mockClear();
    mockImportNoteImage.mockImplementation(() => new Promise((resolve) => finishers.push(resolve)));
    const onSave = vi.fn();
    render(
      <AnnotationNoteEditor
        value={'thought\n![](attachment:img-old)'}
        attachments={[existing]}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    const paste = () =>
      fireEvent.paste(screen.getByRole('textbox'), {
        clipboardData: {
          files: [new File(['x'], 'image.png', { type: 'image/png' })],
          items: [],
        },
      });
    paste();
    paste();
    fireEvent.click(screen.getByLabelText('Remove image'));
    finishers[1]!(second);
    finishers[0]!(first);
    await waitFor(() => expect(screen.getAllByLabelText('Remove image')).toHaveLength(2));
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith('thought\n![](attachment:img-2)\n![](attachment:img-1)', [
        second,
        first,
      ]),
    );
  });

  it('retries a failed save on the next outside press', async () => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<AnnotationNoteEditor value='earlier' onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } });
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave).toHaveBeenLastCalledWith('edited');
  });

  it('auto-saves removing the last image from an image-only note', async () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'image.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    const onSave = vi.fn();
    render(
      <AnnotationNoteEditor
        value='![](attachment:img-1)'
        attachments={[attachment]}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText('Remove image'));
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('', []));
  });

  it('auto-saves on a press inside the book document', async () => {
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='earlier' onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } });
    eventDispatcher.dispatchSync('iframe-single-click');
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('edited'));
  });

  it('sets the host save guard before waiting for a pending import on a page press', async () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'image.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    let finishImport!: (value: typeof attachment) => void;
    mockImportNoteImage.mockClear();
    mockImportNoteImage.mockReturnValue(
      new Promise((resolve) => {
        finishImport = resolve;
      }),
    );
    const onSave = vi.fn();
    const onSaveStart = vi.fn();
    const onSaveEnd = vi.fn();
    render(
      <AnnotationNoteEditor
        value=''
        onSave={onSave}
        onSaveStart={onSaveStart}
        onSaveEnd={onSaveEnd}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { files: [new File(['x'], 'image.png', { type: 'image/png' })], items: [] },
    });
    // The press is consumed (no dismissal) and the guard is set
    // synchronously, while the import is still pending.
    expect(eventDispatcher.dispatchSync('iframe-single-click')).toBe(true);
    expect(onSaveStart).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    finishImport(attachment);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('![](attachment:img-1)', [attachment]));
    expect(onSaveEnd).toHaveBeenCalledTimes(1);
  });

  it('consumes the page press while auto-saving so a failed save keeps the draft', async () => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<AnnotationNoteEditor value='earlier' onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } });
    expect(eventDispatcher.dispatchSync('iframe-single-click')).toBe(true);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // Draft still here for a retry; the next press saves it.
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('edited');
    expect(eventDispatcher.dispatchSync('iframe-single-click')).toBe(true);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  });

  it('lets the page press dismiss when the draft is unchanged', () => {
    const onSave = vi.fn();
    render(<AnnotationNoteEditor value='earlier' onSave={onSave} onCancel={vi.fn()} />);
    expect(eventDispatcher.dispatchSync('iframe-single-click')).toBe(false);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps focus on a Cancel press so Safari blur cannot auto-save the draft', () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(<AnnotationNoteEditor value='earlier' onSave={onSave} onCancel={onCancel} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } });
    // preventDefault on mousedown is what stops the null-relatedTarget
    // blur in Safari/WKWebView; fireEvent returns false when prevented.
    expect(fireEvent.mouseDown(screen.getByText('Cancel'))).toBe(false);
    fireEvent.click(screen.getByText('Cancel'));
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('discards a pending import on Cancel', async () => {
    const attachment = {
      id: 'img-1',
      contentId: 'content-1',
      filename: 'image.png',
      mimeType: 'image/png',
      byteSize: 1234,
      createdAt: 2000,
    };
    let finishImport!: (value: typeof attachment) => void;
    mockImportNoteImage.mockClear();
    mockImportNoteImage.mockReturnValue(
      new Promise((resolve) => {
        finishImport = resolve;
      }),
    );
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(<AnnotationNoteEditor value='thought' onSave={onSave} onCancel={onCancel} />);
    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { files: [new File(['x'], 'image.png', { type: 'image/png' })], items: [] },
    });
    fireEvent.click(screen.getByText('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    finishImport(attachment);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByLabelText('Remove image')).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });
});
