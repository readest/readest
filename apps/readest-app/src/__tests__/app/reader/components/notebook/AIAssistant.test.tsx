import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AIMessage } from '@/services/ai/types';
import AIAssistant from '@/app/reader/components/notebook/AIAssistant';

const chat = vi.hoisted(() => ({ messages: [] as AIMessage[], isLoadingHistory: false }));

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
  useSettingsStore: () => ({ settings: { aiSettings: { enabled: true } } }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (state: { getBookData: () => null }) => unknown) =>
    select({ getBookData: () => null }),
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
      return true;
    }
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
