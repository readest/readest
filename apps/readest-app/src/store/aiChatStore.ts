import { create } from 'zustand';
import { AIConversation, AIMessage } from '@/services/ai/types';
import { aiStore } from '@/services/ai/storage/aiStore';

interface AIChatState {
  activeConversationId: string | null;
  activeConversationBookHash: string | null;
  conversations: AIConversation[];
  messages: AIMessage[];
  isLoadingHistory: boolean;
  currentBookHash: string | null;

  loadConversations: (bookHash: string) => Promise<void>;
  setActiveConversation: (id: string | null) => Promise<void>;
  createConversation: (bookHash: string, title: string) => Promise<string>;
  addMessage: (message: Omit<AIMessage, 'id' | 'createdAt'>) => Promise<void>;
  deleteConversation: (id: string) => Promise<void>;
  renameConversation: (id: string, title: string) => Promise<void>;
  clearActiveConversation: () => void;
  clearBook: (bookHash: string) => void;
}

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export const useAIChatStore = create<AIChatState>((set, get) => ({
  activeConversationId: null,
  activeConversationBookHash: null,
  conversations: [],
  messages: [],
  isLoadingHistory: false,
  currentBookHash: null,

  loadConversations: async (bookHash: string) => {
    const {
      currentBookHash,
      conversations: existingConversations,
      activeConversationId,
      activeConversationBookHash,
      messages,
    } = get();
    const activeBookHash = activeConversationBookHash ?? currentBookHash;
    const hasStaleActive =
      (activeConversationId !== null || messages.length > 0) && activeBookHash !== bookHash;

    if (currentBookHash === bookHash && existingConversations.length > 0) {
      if (hasStaleActive) {
        set({
          activeConversationId: null,
          activeConversationBookHash: null,
          messages: [],
        });
      }
      return;
    }

    set({
      isLoadingHistory: true,
      ...(hasStaleActive
        ? { activeConversationId: null, activeConversationBookHash: null, messages: [] }
        : {}),
    });
    try {
      const conversations = await aiStore.getConversations(bookHash);
      set({
        conversations,
        currentBookHash: bookHash,
        isLoadingHistory: false,
      });
    } catch {
      set({ isLoadingHistory: false });
    }
  },

  setActiveConversation: async (id: string | null) => {
    if (id === null) {
      set({ activeConversationId: null, activeConversationBookHash: null, messages: [] });
      return;
    }
    const { conversations, currentBookHash } = get();
    const activeConversationBookHash =
      conversations.find((c) => c.id === id)?.bookHash ?? currentBookHash;
    set({ isLoadingHistory: true });
    try {
      const messages = await aiStore.getMessages(id);
      set({
        activeConversationId: id,
        activeConversationBookHash,
        messages,
        isLoadingHistory: false,
      });
    } catch {
      set({
        activeConversationId: id,
        activeConversationBookHash,
        messages: [],
        isLoadingHistory: false,
      });
    }
  },

  createConversation: async (bookHash: string, title: string) => {
    const id = generateId();
    const now = Date.now();
    const conversation: AIConversation = {
      id,
      bookHash,
      title: title.slice(0, 50) || 'New conversation',
      createdAt: now,
      updatedAt: now,
    };
    await aiStore.saveConversation(conversation);
    const conversations = await aiStore.getConversations(bookHash);
    set({
      conversations,
      activeConversationId: id,
      activeConversationBookHash: bookHash,
      messages: [],
      currentBookHash: bookHash,
    });
    return id;
  },

  addMessage: async (message: Omit<AIMessage, 'id' | 'createdAt'>) => {
    const id = generateId();
    const fullMessage: AIMessage = {
      ...message,
      id,
      createdAt: Date.now(),
    };
    await aiStore.saveMessage(fullMessage);

    // update conversation updatedAt
    const { activeConversationId, currentBookHash } = get();
    if (activeConversationId && currentBookHash) {
      const conversations = get().conversations;
      const conv = conversations.find((c) => c.id === activeConversationId);
      if (conv) {
        conv.updatedAt = Date.now();
        await aiStore.saveConversation(conv);
      }
    }

    set((state) => ({
      messages: [...state.messages, fullMessage],
    }));
  },

  deleteConversation: async (id: string) => {
    const { currentBookHash, activeConversationId } = get();
    await aiStore.deleteConversation(id);

    if (currentBookHash) {
      const conversations = await aiStore.getConversations(currentBookHash);
      set({
        conversations,
        ...(activeConversationId === id
          ? { activeConversationId: null, activeConversationBookHash: null, messages: [] }
          : {}),
      });
    }
  },

  renameConversation: async (id: string, title: string) => {
    const { currentBookHash } = get();
    await aiStore.updateConversationTitle(id, title);

    if (currentBookHash) {
      const conversations = await aiStore.getConversations(currentBookHash);
      set({ conversations });
    }
  },

  clearActiveConversation: () => {
    set({ activeConversationId: null, activeConversationBookHash: null, messages: [] });
  },

  clearBook: (bookHash: string) => {
    const { currentBookHash, activeConversationBookHash } = get();
    const clearCurrentBook = currentBookHash === bookHash;
    const clearActive =
      activeConversationBookHash === bookHash ||
      (clearCurrentBook && activeConversationBookHash === null);

    if (!clearCurrentBook && !clearActive) return;

    set({
      ...(clearCurrentBook ? { conversations: [], currentBookHash: null } : {}),
      ...(clearActive
        ? { activeConversationId: null, activeConversationBookHash: null, messages: [] }
        : {}),
    });
  },
}));
