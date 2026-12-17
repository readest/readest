import { Book } from '@/types/book';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { eventDispatcher } from '@/utils/event';

export const openBookDetails = (book: Book) => {
  // `book` is the snapshot taken when the reader opened it, so its page count
  // is the previous session's — and missing altogether on a first read. The
  // live config carries the count for the layout on screen now (#5516).
  const { sideBarBookKey } = useSidebarStore.getState();
  const progress = useBookDataStore.getState().getConfig(sideBarBookKey)?.progress;
  eventDispatcher.dispatchSync('show-book-details', progress ? { ...book, progress } : book);
};
