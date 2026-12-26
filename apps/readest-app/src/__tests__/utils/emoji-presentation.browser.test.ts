// On Linux the reader sets font-variant-emoji: unicode so 😭 is drawn with the
// color emoji font, not DejaVu Sans' black-and-white glyph (#8690). A book's
// own font or font-variant shorthand resets the property (InDesign writes
// font-variant: normal into every paragraph style), so it must survive the
// book's CSS, !important rules included.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getOSPlatform } from '@/utils/misc';
import { getStyles, transformStylesheet } from '@/utils/style';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_VIEW_CONFIG,
} from '@/services/constants';
import type { ViewSettings } from '@/types/book';

vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getOSPlatform: vi.fn(() => 'linux' as const),
}));

const frames: HTMLIFrameElement[] = [];
afterEach(() => {
  for (const frame of frames.splice(0)) frame.remove();
  vi.mocked(getOSPlatform).mockReturnValue('linux');
});

const BOOK_CSS = `
  body { font-family: sans-serif; }
  .indesign { font-family: "Myriad Pro", sans-serif; font-size: 1em; font-style: normal; font-variant: normal; font-weight: normal; }
  h1 { font-variant: small-caps; }
  #shorthand { font: 1em/1.5 sans-serif; }
  body p.important { font: 1em/1.5 sans-serif !important; }
`;

const BODY =
  '<p id="plain">😭</p><p id="indesign" class="indesign">😭</p><h1 id="heading">😭</h1>' +
  '<p id="shorthand">😭</p><p id="inline" style="font: italic 1em sans-serif">😭</p>' +
  '<p id="important" class="important">😭</p>';

const IDS = ['plain', 'indesign', 'heading', 'shorthand', 'inline', 'important'];

const render = () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  frames.push(frame);
  const doc = frame.contentDocument!;
  const book = doc.createElement('style');
  book.textContent = transformStylesheet(BOOK_CSS, 800, 600, false);
  doc.head.append(book);
  doc.body.innerHTML = BODY;
  const reader = doc.createElement('style');
  reader.textContent = getStyles({
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_VIEW_CONFIG,
  } as ViewSettings);
  doc.head.append(reader);
  return (id: string) =>
    frame.contentWindow!.getComputedStyle(doc.getElementById(id)!).fontVariantEmoji;
};

describe('emoji presentation in book pages (#8690)', () => {
  it('keeps Unicode presentation on Linux through the book font shorthands', () => {
    const emoji = render();
    for (const id of IDS) expect(emoji(id), id).toBe('unicode');
  });

  it('leaves the book alone on other platforms', () => {
    vi.mocked(getOSPlatform).mockReturnValue('windows');
    const emoji = render();
    for (const id of IDS) expect(emoji(id), id).toBe('normal');
  });
});
