import type { Page } from '@playwright/test';
import { SAMPLE_EPUB, SAMPLE_PDF, SAMPLE_VERTICAL_EPUB } from './books';

/**
 * One way the reader ships. The invariants in `e2e/tests/invariants` run in
 * every mode, so a change made and tried in one is checked in the others.
 */
export interface ReaderMode {
  name: string;
  book: string;
  /** The book's section that opens on prose. */
  section: number;
  /** Matches only while the app is in this mode, so a mode can't silently not apply. */
  proof: string;
  /** Merged into the saved `globalViewSettings` before the book is opened. */
  view?: Record<string, unknown>;
  /** localStorage entries the app reads as it starts. */
  storage?: Record<string, string>;
  viewport?: { width: number; height: number };
  scrolled?: true;
  /** The book is set in vertical text, which scrolls sideways. */
  vertical?: true;
  /** Pages are fixed: out of Scrolled Mode the reader's place is a page, not a line. */
  fixedLayout?: true;
}

const PHONE = { width: 393, height: 852 };
const alice = { book: SAMPLE_EPUB, section: 3 };
const vertical = { book: SAMPLE_VERTICAL_EPUB, section: 0, vertical: true as const };
const pdf = { book: SAMPLE_PDF, section: 3, fixedLayout: true as const };
const scrolled = { scrolled: true as const, view: { scrolled: true } };
const PAGINATED = 'foliate-paginator:not([flow="scrolled"])';
const SCROLLED = 'foliate-paginator[flow="scrolled"]';

export const READER_MODES: ReaderMode[] = [
  { name: 'paginated', ...alice, proof: PAGINATED },
  { name: 'scrolled', ...alice, ...scrolled, proof: SCROLLED },
  { name: 'phone', ...alice, viewport: PHONE, proof: PAGINATED },
  {
    name: 'phone, scrolled',
    ...alice,
    viewport: PHONE,
    ...scrolled,
    proof: SCROLLED,
  },
  {
    name: 'short window, wide margins', // #7966
    ...alice,
    viewport: { width: 1124, height: 494 },
    view: { marginBottomPx: 144 },
    proof: PAGINATED,
  },
  {
    name: 'e-ink',
    ...alice,
    view: { isEink: true, animated: false },
    proof: 'html[data-eink="true"]',
  },
  { name: 'dark', ...alice, storage: { themeMode: 'dark' }, proof: 'html[data-theme$="-dark"]' },
  { name: 'RTL interface', ...alice, view: { uiLanguage: 'ar' }, proof: 'html[dir="rtl"]' },
  { name: 'vertical text', ...vertical, proof: PAGINATED },
  { name: 'vertical text, scrolled', ...vertical, ...scrolled, proof: SCROLLED },
  { name: 'PDF', ...pdf, proof: 'foliate-fxl:not([flow="scrolled"])' },
  { name: 'PDF, scrolled', ...pdf, ...scrolled, proof: 'foliate-fxl[flow="scrolled"]' },
];

/** Merge `view` into the saved settings. Reload the page for it to apply. */
export const saveViewSettings = (page: Page, view: Record<string, unknown>) =>
  page.evaluate(
    (patch) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('AppFileSystem');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('files', 'readwrite');
          const files = tx.objectStore('files');
          const read = files.get('Settings/settings.json');
          read.onsuccess = () => {
            const settings = JSON.parse(read.result.content);
            Object.assign(settings.globalViewSettings, patch);
            files.put({ ...read.result, content: JSON.stringify(settings) });
          };
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
    view,
  );
