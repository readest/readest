import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BooknoteGroup } from '@/types/book';

const h = vi.hoisted(() => ({
  appService: {} as Record<string, unknown>,
  bookData: undefined as unknown,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: h.appService }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: {} }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: () => h.bookData })),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => undefined }),
}));

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn(),
}));

vi.mock('@/services/annotation/context', () => ({
  getAnnotationContexts: vi.fn(async () => ({ 'note-1': 'Say hello to the world.' })),
}));

vi.mock('@/components/Dialog', () => ({
  __esModule: true,
  default: ({ title, children }: { title?: string; children: React.ReactNode }) => (
    <div role='dialog' aria-label={title}>
      {children}
    </div>
  ),
}));

import { getAnnotationContexts } from '@/services/annotation/context';
import ExportMarkdownDialog from '@/app/reader/components/annotator/ExportMarkdownDialog';

const booknoteGroups: Record<string, BooknoteGroup> = {
  'chapter.xhtml': {
    id: 0,
    href: 'chapter.xhtml',
    label: 'Chapter 1',
    booknotes: [
      {
        id: 'note-1',
        type: 'annotation',
        cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
        text: 'hello',
        note: '',
        style: 'highlight',
        color: 'yellow',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  },
};

const renderDialog = (props: Partial<React.ComponentProps<typeof ExportMarkdownDialog>> = {}) => {
  const onExport = vi.fn();
  render(
    <ExportMarkdownDialog
      bookKey='book-1'
      isOpen
      bookHash='hash'
      bookTitle='Title'
      bookAuthor='Author'
      bookFormat='EPUB'
      booknoteGroups={booknoteGroups}
      onCancel={vi.fn()}
      onExport={onExport}
      {...props}
    />,
  );
  return onExport;
};

const exported = (onExport: ReturnType<typeof vi.fn>) => {
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  return onExport.mock.lastCall?.[0] as string;
};

const useTemplate = (template: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Show' }));
  fireEvent.click(screen.getByLabelText('Use Custom Template'));
  fireEvent.change(screen.getByLabelText('Export Template'), { target: { value: template } });
};

describe('ExportMarkdownDialog export actions', () => {
  beforeEach(() => {
    h.appService = {};
  });

  afterEach(() => {
    cleanup();
  });

  // macOS is the one platform with both a system share sheet and a native
  // Save panel. A single Export button that only opened the share sheet left
  // no way to write the file to disk (#6201).
  it('offers Save (to disk) and Share (share sheet) on macOS', () => {
    h.appService = { isMacOSApp: true };
    const onExport = renderDialog();

    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onExport.mock.calls[0]?.[2]).toMatchObject({
      share: false,
      sharePosition: { preferredEdge: 'bottom' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(onExport).toHaveBeenCalledTimes(2);
    expect(onExport.mock.calls[1]?.[2]).toMatchObject({
      share: true,
      sharePosition: { preferredEdge: 'bottom' },
    });
  });

  it('keeps the single Export button that shares on other platforms', () => {
    h.appService = { isIOSApp: true };
    const onExport = renderDialog();

    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onExport.mock.calls[0]?.[2]).toMatchObject({ share: true });
  });

  // The Android share sheet offers no way to save the file to storage, so
  // Export writes it through the system save dialog and Share keeps the sheet.
  it('offers Export (to storage) and Share (share sheet) on Android', () => {
    h.appService = { isAndroidApp: true };
    const onExport = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onExport.mock.calls[0]?.[2]).toMatchObject({ share: false });

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(onExport).toHaveBeenCalledTimes(2);
    expect(onExport.mock.calls[1]?.[2]).toMatchObject({ share: true });
  });

  it('styles the main action with btn-contrast', () => {
    h.appService = { isAndroidApp: true };
    renderDialog();
    expect(screen.getByRole('button', { name: 'Share' }).className).toContain('btn-contrast');
    cleanup();

    h.appService = { isIOSApp: true };
    renderDialog();
    expect(screen.getByRole('button', { name: 'Export' }).className).toContain('btn-contrast');
  });
});

describe('ExportMarkdownDialog highlight context', () => {
  beforeEach(() => {
    h.appService = {};
    h.bookData = { bookDoc: {} };
    vi.mocked(getAnnotationContexts).mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('leaves context out by default and never reads the book', () => {
    const onExport = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(onExport.mock.calls[0]?.[0]).not.toContain('Context');
    expect(getAnnotationContexts).not.toHaveBeenCalled();
  });

  it('adds the containing sentence below each highlight when Context is checked', async () => {
    const onExport = renderDialog();

    let resolveContexts!: (contexts: Record<string, string>) => void;
    vi.mocked(getAnnotationContexts).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveContexts = resolve;
      }),
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Context' }));
    await waitFor(() => expect(getAnnotationContexts).toHaveBeenCalledTimes(1));
    // Exporting before the context is read would silently leave it out.
    expect(screen.getByRole('button', { name: 'Export' })).toHaveProperty('disabled', true);

    resolveContexts({ 'note-1': 'Say hello to the world.' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export' })).toHaveProperty('disabled', false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(onExport.mock.lastCall?.[0]).toContain(
      '> hello\n\n**Context**: Say hello to the world.',
    );
  });
});

// Half past midnight is still the day before in UTC: the unit tests run in
// Asia/Tokyo (vitest.config.mts).
const localNov23 = new Date(2026, 10, 23, 0, 30);

describe('ExportMarkdownDialog export date', () => {
  beforeEach(() => {
    h.appService = {};
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('writes the local date the notes were exported on', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(localNov23);
    const onExport = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(onExport.mock.lastCall?.[0]).toContain('**Exported from Readest**: 2026-11-23');
  });
});

describe('ExportMarkdownDialog preview', () => {
  beforeEach(() => {
    h.appService = {};
    h.bookData = { bookDoc: {} };
  });

  afterEach(() => {
    cleanup();
  });

  // Titles, highlighted text and notes come from book files and annotation
  // imports, so markup inside them must not reach the rendered preview live.
  it('renders markup from book data and notes inert', () => {
    const hostile: Record<string, BooknoteGroup> = {
      'chapter.xhtml': {
        ...booknoteGroups['chapter.xhtml']!,
        booknotes: [
          {
            ...booknoteGroups['chapter.xhtml']!.booknotes[0]!,
            text: '<img src=x onerror="window.__pwned=1">',
            note: '<svg onload="window.__pwned=2"></svg><script>window.__pwned=3</script>',
          },
        ],
      },
    };
    const { container } = render(
      <ExportMarkdownDialog
        bookKey='book-1'
        isOpen
        bookHash='hash'
        bookTitle='<iframe srcdoc="<script>parent.__pwned=4</script>"></iframe>'
        bookAuthor='Author'
        bookFormat='EPUB'
        booknoteGroups={hostile}
        onCancel={vi.fn()}
        onExport={vi.fn()}
      />,
    );

    expect(container.querySelector('img')).not.toBeNull();
    expect(container.querySelector('[onerror], [onload], script, iframe')).toBeNull();
  });
});

describe('ExportMarkdownDialog custom template', () => {
  beforeEach(() => {
    h.appService = {};
  });

  afterEach(() => {
    cleanup();
  });

  // The template editor's label named nothing, so screen readers read an
  // unnamed text area and tapping the label didn't focus it (#7911).
  it('names the template editor by its Export Template label', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    fireEvent.click(screen.getByLabelText('Use Custom Template'));

    const editor = screen.getByLabelText('Export Template');
    expect(editor.tagName).toBe('TEXTAREA');
  });
});

describe('ExportMarkdownDialog Notebook page', () => {
  const notebook = '# My thoughts\n\nA line of my own.';

  beforeEach(() => {
    h.appService = {};
  });

  afterEach(() => {
    cleanup();
  });

  // The page was kept out of exports as a private workspace (#5928), so it
  // goes in only when the reader asks for it.
  it('leaves the page out until Notebook is checked, then adds it after the highlights', () => {
    const onExport = renderDialog({ notebook });
    expect(exported(onExport)).not.toContain('A line of my own.');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Notebook' }));
    const markdown = exported(onExport);
    expect(markdown).toContain('## Notebook\n\n### My thoughts\n\nA line of my own.');
    expect(markdown.indexOf('## Notebook')).toBeGreaterThan(markdown.indexOf('> hello'));
  });

  // The page's own headings sit under the export's "## Notebook", the way
  // chapter titles sit under "## Highlights & Annotations".
  const notebookSection = (page: string) => {
    const onExport = renderDialog({ notebook: page });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Notebook' }));
    const markdown = exported(onExport);
    cleanup();
    return markdown.slice(markdown.indexOf('## Notebook\n\n') + '## Notebook\n\n'.length);
  };

  it('moves the page headings two levels down, leaving code blocks alone', () => {
    expect(
      notebookSection('# One\n## Two\n##### Five\n#tag\n```sh\n# a comment\n```\n### Three'),
    ).toBe('### One\n#### Two\n###### Five\n#tag\n```sh\n# a comment\n```\n##### Three');
  });

  // Headings and code blocks are found the way the preview's Markdown parser
  // finds them.
  it('reads headings and code blocks as Markdown does', () => {
    // A fence line with text after it doesn't close the block.
    expect(notebookSection('```md\r\n```js\r\n# code\r\n```\r\n# heading')).toBe(
      '```md\n```js\n# code\n```\n### heading',
    );
    // A code block inside a list item.
    expect(notebookSection('- ```js\n  # code\n  ```\n\n# heading')).toBe(
      '- ```js\n  # code\n  ```\n\n### heading',
    );
    // A backtick fence whose info string has a backtick opens no block.
    expect(notebookSection('```foo`bar\n\n# Heading')).toBe('```foo`bar\n\n### Heading');
    // Underlined headings.
    expect(notebookSection('Title\n=====\n\nSub\n---\n')).toBe('### Title\n\n#### Sub\n');
    // Link reference definitions stay.
    expect(notebookSection('# A\n\n[x][r]\n\n[r]: https://example.com')).toBe(
      '### A\n\n[x][r]\n\n[r]: https://example.com',
    );
  });

  // A book whose only note is its Notebook page opens the dialog too.
  it('exports a book with no annotations once its Notebook page goes in', () => {
    const onExport = renderDialog({ booknoteGroups: {}, notebook });
    const exportButton = screen.getByRole('button', { name: 'Export' });
    expect(exportButton).toHaveProperty('disabled', true);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Notebook' }));
    expect(exportButton).toHaveProperty('disabled', false);
    const markdown = exported(onExport);
    expect(markdown).toContain('## Notebook');
    expect(markdown).not.toContain('Highlights & Annotations');
  });

  it('exports a book with no annotations when a custom template uses the page', () => {
    const onExport = renderDialog({ booknoteGroups: {}, notebook });
    useTemplate('[{{ notebook }}]');
    expect(screen.getByRole('button', { name: 'Export' })).toHaveProperty('disabled', false);
    expect(exported(onExport)).toBe(`[${notebook}]`);
  });

  it('offers no Notebook option when the page is empty', () => {
    renderDialog({ notebook: '  \n' });
    expect(screen.queryByRole('checkbox', { name: 'Notebook' })).toBeNull();
  });

  it('gives a custom template the page as notebook', () => {
    const onExport = renderDialog({ notebook });
    useTemplate('[{{ notebook }}]');
    expect(exported(onExport)).toBe(`[${notebook}]`);
  });
});

describe('ExportMarkdownDialog drawings', () => {
  const drawingGroups: Record<string, BooknoteGroup> = {
    'chapter.xhtml': {
      ...booknoteGroups['chapter.xhtml']!,
      booknotes: [
        {
          id: 'ink-1',
          type: 'ink',
          cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
          page: 1,
          text: 'hello',
          note: '',
          ink: [
            {
              id: 'stroke-1',
              page: 0,
              points: [
                [0.1, 0.1],
                [0.2, 0.1],
              ],
              color: '#1a1a1a',
              width: 0.01,
            },
          ],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    },
  };
  const DRAWING = /!\[Drawing\]\(data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*\)/;

  beforeEach(() => {
    h.appService = {};
  });

  afterEach(() => {
    cleanup();
  });

  it('shows each drawing as an image under the passage it was drawn on', () => {
    const onExport = renderDialog({ booknoteGroups: drawingGroups });
    expect(exported(onExport)).toMatch(new RegExp(`> hello\\n\\n${DRAWING.source}`));
  });

  it('shows the drawing in the preview', () => {
    const { container } = render(
      <ExportMarkdownDialog
        bookKey='book-1'
        isOpen
        bookHash='hash'
        bookTitle='Title'
        bookAuthor='Author'
        bookFormat='EPUB'
        booknoteGroups={drawingGroups}
        onCancel={vi.fn()}
        onExport={vi.fn()}
      />,
    );
    expect(container.querySelector('img[src^="data:image/svg+xml;base64,"]')).not.toBeNull();
  });

  it('leaves the image out of plain text', () => {
    const onExport = renderDialog({ booknoteGroups: drawingGroups });
    fireEvent.change(screen.getByDisplayValue('Markdown'), { target: { value: 'text' } });
    expect(exported(onExport)).not.toContain('data:image');
  });

  it('gives a custom template the drawing as annotation.drawing', () => {
    const onExport = renderDialog({ booknoteGroups: drawingGroups });
    useTemplate(
      '{% for c in chapters %}{% for a in c.annotations %}![x]({{ a.drawing }}){% endfor %}{% endfor %}',
    );
    expect(exported(onExport)).toMatch(/^!\[x\]\(data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*\)$/);
  });
});
