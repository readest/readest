import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AIMessage } from '@/services/ai/types';
import AIAssistant from '@/app/reader/components/notebook/AIAssistant';

const chat = vi.hoisted(() => ({ messages: [] as AIMessage[], isLoadingHistory: false }));
const book = vi.hoisted(() => ({ data: null as { bookDoc: object } | null, indexed: true }));
// One settings object for every render, as the store hands out.
const settingsState = vi.hoisted(() => ({ settings: { aiSettings: { enabled: true } } }));

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
Element.prototype.scrollIntoView = () => {};

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => false,
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => settingsState,
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (state: { getBookData: () => typeof book.data }) => unknown) =>
    select({ getBookData: () => book.data }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (state: { getView: () => null }) => unknown) =>
    select({ getView: () => null }),
}));
vi.mock('@/store/readerProgressStore', () => ({ useBookProgress: () => null }));
vi.mock('@/store/aiChatStore', () => ({
  useAIChatStore: () => ({
    activeConversationId: 'saved-chat',
    messages: chat.messages,
    isLoadingHistory: chat.isLoadingHistory,
    addMessage: async () => {},
    setActiveConversation: async () => {},
  }),
}));
vi.mock('@/services/ai', () => ({
  aiLogger: { rag: { indexError: () => {} } },
  createTauriAdapter: () => ({
    async run() {
      return { content: [{ type: 'text', text: 'Ready to read' }] };
    },
  }),
}));
vi.mock('@/services/ai/adapters', () => ({
  LegacyIdbBackend: class {
    async isIndexed() {
      return book.indexed;
    }
    async indexBook() {}
  },
  ReedyBackend: class {},
  ReedySourceStore: class {
    get() {
      return [];
    }
    subscribe() {
      return () => {};
    }
    clear() {}
  },
  selectBackend: ({ legacy }: { legacy: unknown }) => legacy,
}));
vi.mock('@/services/reedy/ui/ReedyAssistant', () => ({ ReedyAssistant: () => null }));

const EMPTY_STATE = 'Get answers based on the book content';

afterEach(() => {
  cleanup();
  chat.messages = [];
  chat.isLoadingHistory = false;
  book.data = null;
  book.indexed = true;
});

it('shows the message box for a saved conversation with no messages yet', async () => {
  render(<AIAssistant bookKey='book-1' />);

  expect(await screen.findByText(EMPTY_STATE)).toHaveProperty('tagName', 'P');
  expect(screen.getByPlaceholderText('Ask about this book...').tagName).toBe('TEXTAREA');
});

it('restores a saved conversation without flashing the empty state', async () => {
  chat.messages = [
    {
      id: 'question',
      conversationId: 'saved-chat',
      role: 'user',
      content: 'Saved question',
      createdAt: 0,
    },
  ];
  let emptyStateRendered = false;
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.textContent?.includes(EMPTY_STATE)) emptyStateRendered = true;
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  render(<AIAssistant bookKey='book-1' />);

  expect(await screen.findByText('Saved question')).toHaveProperty('tagName', 'P');
  observer.disconnect();
  expect(emptyStateRendered).toBe(false);
});

it('keeps the empty state hidden while another saved chat loads', async () => {
  chat.isLoadingHistory = true;

  render(<AIAssistant bookKey='book-1' />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  expect(screen.queryByText(EMPTY_STATE)).toBeNull();
});

it('offers Start Indexing again when the index was dropped while indexing', async () => {
  // Another book rebuilt the index at another width during this run.
  book.data = { bookDoc: {} };
  book.indexed = false;

  render(<AIAssistant bookKey='book-1' />);
  fireEvent.click(await screen.findByText('Start Indexing'));
  await waitFor(() => expect(screen.queryByText('Indexing book...')).toBeNull());

  expect(screen.queryByPlaceholderText('Ask about this book...')).toBeNull();
  expect(screen.getByText('Start Indexing').tagName).toBe('BUTTON');
});
