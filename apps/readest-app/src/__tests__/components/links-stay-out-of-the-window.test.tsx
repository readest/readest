// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, BookNote } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import { DropdownProvider } from '@/context/DropdownContext';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import { eventDispatcher } from '@/utils/event';

// A link in rendered text replaced Readest's own window with the website
// (#10136). Every place that renders such text is clicked here.
const openUrl = vi.hoisted(() => vi.fn(async (_url: string, _openWith?: string) => {}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: false } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
vi.mock('@/components/CachedImage', () => ({ CachedImage: () => null }));

import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useLocalRuntime,
} from '@assistant-ui/react';
import { MarkdownText } from '@/components/assistant/MarkdownText';
import { AssistantTextPart, UserTextPart } from '@/services/reedy/ui/parts/TextPart';
import AnnotationNoteItem from '@/app/reader/components/annotator/AnnotationNoteItem';
import BooknoteItem from '@/app/reader/components/sidebar/BooknoteItem';
import { BooknoteTimeProvider } from '@/app/reader/components/sidebar/BooknoteTime';
import { PublicationView } from '@/app/opds/components/PublicationView';
import BookDetailView from '@/components/metadata/BookDetailView';
import { useSidebarStore } from '@/store/sidebarStore';

dayjs.extend(relativeTime);

const URL = 'https://example.com/a';
const note: BookNote = {
  id: 'n1',
  type: 'annotation',
  cfi: 'epubcfi(/6/2!/4/1:0)',
  style: 'highlight',
  color: 'yellow',
  text: 'highlighted words',
  note: `See [the source](${URL}) and [this](/library).`,
  createdAt: 1000,
  updatedAt: 1000,
};
const description = `<p>See <a href="${URL}">the source</a> and <a href="/library">this</a>.</p>`;
const book = { hash: 'h', format: 'EPUB', title: 'T', author: 'A' } as Book;

const popup = () => (
  <AnnotationNoteItem
    bookKey='h-1'
    note={note}
    popupHeight={100}
    onDismiss={() => {}}
    isVertical={false}
  />
);
const sidebar = (props = {}) => (
  <BooknoteTimeProvider>
    <ul>
      <BooknoteItem bookKey='h-1' item={note} {...props} />
    </ul>
  </BooknoteTimeProvider>
);
const AnswerText = () => <MessagePrimitive.Parts components={{ Text: MarkdownText }} />;
const Answer = () => {
  const runtime = useLocalRuntime(
    { run: async () => ({ content: [] }) },
    { initialMessages: [{ role: 'assistant', content: note.note }] },
  );
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Messages components={{ Message: AnswerText }} />
    </AssistantRuntimeProvider>
  );
};
const surfaces: [string, () => React.ReactElement][] = [
  ['a note popup', popup],
  ['the list of notes', sidebar],
  ["the assistant's answer", () => <Answer />],
  ["a chat's answer", () => <AssistantTextPart text={note.note} />],
  ["a chat's question", () => <UserTextPart text={note.note} />],
  [
    'the description in Book Details',
    () => (
      <DropdownProvider>
        <BookDetailView
          book={book}
          metadata={{ description } as BookMetadata}
          fileSize={1}
          onDelete={() => {}}
          onDeleteCloudBackup={() => {}}
          onDeleteLocalCopy={() => {}}
        />
      </DropdownProvider>
    ),
  ],
  [
    'the description of a catalog book',
    () => (
      <DropdownProvider>
        <PublicationView
          publication={{
            metadata: { title: 'T', content: { type: 'html', value: description } },
            links: [],
            images: [],
          }}
          baseURL='https://catalog.example.com/'
          onDownload={async () => null}
          onNavigate={() => {}}
          resolveURL={(url: string) => url}
          onGenerateCachedImageUrl={async (url: string) => url}
        />
      </DropdownProvider>
    ),
  ],
];

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({
    settings: {
      metadataDescriptionCollapsed: false,
      globalReadSettings: { customHighlightColors: {} },
      globalViewSettings: {},
    } as unknown as SystemSettings,
  });
  useSidebarStore.setState({ isSideBarVisible: false });
});
afterEach(cleanup);

describe('links in rendered text', () => {
  it.each(surfaces)('open in the browser from %s', (_name, surface) => {
    render(surface());
    // false: the click was cancelled, so the window itself goes nowhere.
    expect(fireEvent.click(screen.getByRole('link', { name: 'the source' }))).toBe(false);
    expect(openUrl.mock.calls).toEqual([[URL, undefined]]);
  });

  it.each(surfaces)('open over Readest from %s with Open Links in App on', (_name, surface) => {
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { ...settings, openLinksInApp: true } });
    render(surface());
    expect(fireEvent.click(screen.getByRole('link', { name: 'the source' }))).toBe(false);
    expect(openUrl.mock.calls).toEqual([[URL, 'inAppBrowser']]);
  });

  it.each(surfaces)('that lead nowhere outside do nothing in %s', (_name, surface) => {
    render(surface());
    expect(fireEvent.click(screen.getByRole('link', { name: 'this' }))).toBe(false);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('do not also open the sidebar from a note popup', () => {
    render(popup());
    fireEvent.click(screen.getByRole('link', { name: 'the source' }));
    expect(useSidebarStore.getState().isSideBarVisible).toBe(false);
  });

  it('do not also jump to the note from the list', () => {
    const navigate = vi.fn();
    eventDispatcher.on('navigate', navigate);
    render(sidebar());
    fireEvent.click(screen.getByRole('link', { name: 'the source' }));
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('highlighted words'));
    expect(navigate).toHaveBeenCalledTimes(1);
    eventDispatcher.off('navigate', navigate);
  });

  it('select the note while notes are being selected', () => {
    const onToggleSelection = vi.fn();
    render(sidebar({ onToggleSelection }));
    fireEvent.click(screen.getByRole('link', { name: 'the source' }));
    expect(onToggleSelection).toHaveBeenCalledWith('n1');
    expect(openUrl).not.toHaveBeenCalled();
  });
});
