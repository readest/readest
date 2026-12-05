import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ViewSettings } from '@/types/book';
import type { AppService } from '@/types/system';

// Mock the pack loader: it's the boundary we assert the gate reaches. Resolving
// null lets refreshSectionGlosses bail right after the await (no DOM work).
vi.mock('@/services/wordlens/glossPacks', () => ({
  loadGlossIndex: vi.fn().mockResolvedValue(null),
}));

// The en-zh pack is Simplified; a Traditional hint converts glosses through the
// bundled OpenCC tables. Stub the WASM so the variant chosen is observable.
vi.mock('@/utils/simplecc', () => ({
  initSimpleCC: vi.fn().mockResolvedValue(undefined),
  runSimpleCC: vi.fn((text: string, variant: string) => `${variant}:${text}`),
}));

import { refreshSectionGlosses } from '@/app/reader/utils/wordlensSection';
import { applyGlosses, buildSectionTextModel, clearGlosses } from '@/app/reader/utils/wordlensRuby';
import { loadGlossIndex } from '@/services/wordlens/glossPacks';
import type { GlossIndex } from '@/services/wordlens/glossIndex';
import { runSimpleCC } from '@/utils/simplecc';

const mockedLoad = vi.mocked(loadGlossIndex);
const mockedConvert = vi.mocked(runSimpleCC);

const viewSettings = (overrides: Partial<ViewSettings> = {}): ViewSettings =>
  ({
    wordLensEnabled: true,
    wordLensLevel: 3,
    wordLensHintLang: '',
    ...overrides,
  }) as unknown as ViewSettings;

const ctx = (overrides: Record<string, unknown> = {}) => ({
  appService: {} as unknown as AppService,
  bookLang: 'en',
  appLang: 'en',
  allowDownload: false,
  ...overrides,
});

beforeEach(() => {
  mockedLoad.mockClear();
  mockedLoad.mockResolvedValue(null);
  mockedConvert.mockClear();
});

describe('refreshSectionGlosses gating', () => {
  it('loads an en-en index when book and hint are both English (same-language allowed)', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    await refreshSectionGlosses(doc, viewSettings({ wordLensHintLang: 'en' }), ctx());
    expect(mockedLoad).toHaveBeenCalledWith(
      expect.anything(),
      'en',
      'en',
      expect.objectContaining({ allowDownload: false }),
    );
  });

  it('resolves a same-language hint from the app locale when no hint is set', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    // hint falls back to appLang ('en'); source is also 'en' → still allowed.
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'en' }));
    expect(mockedLoad).toHaveBeenCalledWith(expect.anything(), 'en', 'en', expect.anything());
  });

  it('does not load when no hint can be resolved (no app locale, no selection)', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: '' }));
    expect(mockedLoad).not.toHaveBeenCalled();
  });
});

describe('refreshSectionGlosses Traditional Chinese hints', () => {
  // A fake en-zh index: one difficult word with a Simplified gloss.
  const enZh = {
    lookup: (word: string) =>
      word.toLowerCase() === 'computer' ? { rank: 99999, gloss: '电脑' } : null,
  } as unknown as GlossIndex;

  const glossOf = async (hintLang: string, appLang = 'en') => {
    mockedLoad.mockResolvedValue(enZh);
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>The computer</p>';
    await refreshSectionGlosses(
      doc,
      viewSettings({ wordLensHintLang: hintLang }),
      ctx({ appLang }),
    );
    return doc.querySelector('ruby.wl-gloss > rt')?.textContent ?? null;
  };

  it('keeps the Simplified gloss for zh-CN', async () => {
    expect(await glossOf('zh-CN')).toBe('电脑');
    expect(mockedConvert).not.toHaveBeenCalled();
  });

  it('converts with the Taiwan phrase table for zh-TW (same en-zh pack)', async () => {
    expect(await glossOf('zh-TW')).toBe('s2twp:电脑');
    expect(mockedLoad).toHaveBeenCalledWith(expect.anything(), 'en', 'zh', expect.anything());
  });

  it('converts with the Hong Kong table for zh-HK and plain s2t for zh-Hant', async () => {
    expect(await glossOf('zh-HK')).toBe('s2hk:电脑');
    expect(await glossOf('zh-Hant')).toBe('s2t:电脑');
  });

  it('honours the Traditional app locale when the hint is Auto', async () => {
    expect(await glossOf('', 'zh-TW')).toBe('s2twp:电脑');
    expect(await glossOf('', 'zh-Hant-TW')).toBe('s2twp:电脑'); // Android / iOS locale shape
    expect(await glossOf('', 'zh-Hans-CN')).toBe('电脑');
  });
});

describe('refreshSectionGlosses vocabulary marks (#6613)', () => {
  const marks = (learning: [string, string | undefined][], mastered: string[] = []) => ({
    learning: new Map(learning),
    mastered: new Set(mastered),
  });
  const render = async (vs: ViewSettings, extra: Record<string, unknown>) => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    await refreshSectionGlosses(doc, vs, ctx({ appLang: 'zh-CN', ...extra }));
    return [...doc.querySelectorAll('ruby.wl-gloss > rt')].map((rt) => rt.textContent);
  };

  it('hints a Learning word with a saved hint even when no pack is available', async () => {
    mockedLoad.mockResolvedValue(null);
    expect(await render(viewSettings(), { vocabulary: marks([['nemo', '尼莫']]) })).toEqual([
      '尼莫',
    ]);
  });

  it('draws nothing when Word Lens is off', async () => {
    const vs = viewSettings({ wordLensEnabled: false });
    expect(await render(vs, { vocabulary: marks([['nemo', '尼莫']]) })).toEqual([]);
    expect(mockedLoad).not.toHaveBeenCalled();
  });

  // Marking a word can start a refresh; a reader may select text while the pack
  // index loads, and drawing hints then would close the dictionary popup.
  const selectDuringLoad = (doc: Document) => {
    const fake = { isCollapsed: true, rangeCount: 0 };
    vi.spyOn(doc, 'getSelection').mockReturnValue(fake as unknown as Selection);
    mockedLoad.mockImplementation(async () => {
      fake.isCollapsed = false;
      fake.rangeCount = 1;
      return null;
    });
    return () => {
      fake.isCollapsed = true;
      doc.dispatchEvent(new Event('selectionchange'));
    };
  };
  const hintsIn = (doc: Document) =>
    [...doc.querySelectorAll('ruby.wl-gloss > rt')].map((rt) => rt.textContent);

  it('waits to draw hints when a selection starts while the pack loads', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const clearSelection = selectDuringLoad(doc);
    const vocabulary = marks([['nemo', '尼莫']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(hintsIn(doc)).toEqual([]);
    clearSelection();
    expect(hintsIn(doc)).toEqual(['尼莫']);
  });

  it('leaves drawn hints alone until a live selection clears', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const vocabulary = marks([['nemo', '尼莫']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(hintsIn(doc)).toEqual(['尼莫']);
    const fake = { isCollapsed: false, rangeCount: 1 };
    vi.spyOn(doc, 'getSelection').mockReturnValue(fake as unknown as Selection);
    const off = viewSettings({ wordLensEnabled: false });
    await refreshSectionGlosses(doc, off, ctx({ appLang: 'zh-CN', vocabulary }));
    expect(hintsIn(doc)).toEqual(['尼莫']);
    fake.isCollapsed = true;
    doc.dispatchEvent(new Event('selectionchange'));
    await vi.waitFor(() => expect(hintsIn(doc)).toEqual([]));
  });

  it('drops a waiting draw once a newer refresh has run', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const clearSelection = selectDuringLoad(doc);
    const vocabulary = marks([['nemo', '尼莫']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    const off = viewSettings({ wordLensEnabled: false });
    await refreshSectionGlosses(doc, off, ctx({ appLang: 'zh-CN', vocabulary }));
    clearSelection();
    expect(hintsIn(doc)).toEqual([]);
  });

  it('hints a Learning phrase inside one text node (#7325)', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>The matter is decreed, Divine aid is at hand.</p>';
    const vocabulary = marks([['matter is decreed', 'test']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(doc.querySelector('ruby.wl-gloss')?.firstChild?.textContent).toBe('matter is decreed');
  });

  it('keeps the word hints of a phrase split across inline markup', async () => {
    const pack = {
      lookup: (w: string) =>
        w.toLowerCase() === 'cryptic' ? { rank: 99999, gloss: '晦涩' } : null,
    } as unknown as GlossIndex;
    mockedLoad.mockResolvedValue(pack);
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>A cryptic <i>note</i>.</p>';
    const vocabulary = marks([['cryptic note', '密信']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(hintsIn(doc)).toEqual(['晦涩']);
  });

  it('skips a Mastered word the pack would hint', async () => {
    const pack = {
      lookup: (w: string) => (w.toLowerCase() === 'smiled' ? { rank: 99999, gloss: '笑' } : null),
    } as unknown as GlossIndex;
    mockedLoad.mockResolvedValue(pack);
    expect(await render(viewSettings(), {})).toEqual(['笑']);
    expect(await render(viewSettings(), { vocabulary: marks([], ['smiled']) })).toEqual([]);
  });

  // A hint drawn or removed reflows the page under the highlights drawn on it,
  // and nothing else tells the reader to redraw them: the section keeps its size.
  it('reports each refresh that draws or removes hints', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const onGlossesChanged = vi.fn();
    const refresh = (vocabulary: ReturnType<typeof marks>) =>
      refreshSectionGlosses(
        doc,
        viewSettings(),
        ctx({ appLang: 'zh-CN', vocabulary, onGlossesChanged }),
      );

    await refresh(marks([['nemo', '尼莫']]));
    expect(hintsIn(doc)).toEqual(['尼莫']);
    expect(onGlossesChanged).toHaveBeenCalledTimes(1);

    onGlossesChanged.mockClear();
    await refresh(marks([], ['nemo']));
    expect(hintsIn(doc)).toEqual([]);
    expect(onGlossesChanged).toHaveBeenCalledTimes(1);

    onGlossesChanged.mockClear();
    await refresh(marks([], ['nemo']));
    expect(onGlossesChanged).not.toHaveBeenCalled();
  });
});

// The reader refreshes every loaded section each time one loads. Redrawing
// unwraps and rewraps every hint, which stalled the reader for seconds with
// thousands of hints (#8295).
describe('refreshSectionGlosses redraws only what changed (#8295)', () => {
  const enZh = {
    lookup: (w: string) => (w.toLowerCase() === 'smiled' ? { rank: 99999, gloss: '笑' } : null),
  } as unknown as GlossIndex;
  // Each refresh gets fresh marks, as the reader builds them per call.
  const nemo = () => ({ learning: new Map([['nemo', '尼莫']]), mastered: new Set<string>() });
  const section = () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    return doc;
  };
  const refresh = (doc: Document, vs = viewSettings(), extra: Record<string, unknown> = {}) =>
    refreshSectionGlosses(doc, vs, ctx({ appLang: 'zh-CN', vocabulary: nemo(), ...extra }));
  const hintsIn = (doc: Document) =>
    [...doc.querySelectorAll('ruby.wl-gloss > rt')].map((rt) => rt.textContent);

  it('leaves the hints in place when nothing changed', async () => {
    mockedLoad.mockResolvedValue(enZh);
    const doc = section();
    await refresh(doc);
    const drawn = [...doc.querySelectorAll('ruby.wl-gloss')];
    expect(drawn).toHaveLength(2);
    await refresh(doc);
    // A redraw would have unwrapped these and drawn new ones.
    expect(drawn.map((ruby) => ruby.isConnected)).toEqual([true, true]);
  });

  it('redraws when a setting changes', async () => {
    mockedLoad.mockResolvedValue(enZh);
    const doc = section();
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫', '笑']);
    await refresh(doc, viewSettings({ wordLensHintLang: 'zh-TW' }));
    expect(hintsIn(doc)).toEqual(['s2twp:尼莫', 's2twp:笑']);
  });

  it('draws again after Word Lens is turned off and back on', async () => {
    const doc = section();
    await refresh(doc);
    await refresh(doc, viewSettings({ wordLensEnabled: false }));
    expect(hintsIn(doc)).toEqual([]);
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫']);
  });

  it('draws with a pack that loads after the section was drawn without it', async () => {
    // A download that failed and now succeeds, or a pack another window
    // downloaded: nothing in the settings changes.
    const doc = section();
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫']);
    mockedLoad.mockResolvedValue(enZh);
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫', '笑']);
  });

  it('draws without the pack once it is deleted', async () => {
    mockedLoad.mockResolvedValue(enZh);
    const doc = section();
    await refresh(doc);
    mockedLoad.mockResolvedValue(null);
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫']);
  });

  it('draws again a hint something else removed', async () => {
    const doc = section();
    await refresh(doc);
    // Laying warichu out again after a resize rebuilds its text without hints.
    const ruby = doc.querySelector('ruby.wl-gloss')!;
    ruby.replaceWith(doc.createTextNode('Nemo'));
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫']);
  });

  it('draws hints in text added after the draw', async () => {
    const doc = section();
    await refresh(doc);
    // A translation arrives after the hints were drawn.
    const translation = doc.createElement('p');
    translation.textContent = 'Le capitaine Nemo sourit.';
    doc.body.append(translation);
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫', '尼莫']);
  });

  it('draws hints in text edited in place', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Memo smiled.</p>';
    await refresh(doc);
    expect(hintsIn(doc)).toEqual([]);
    // Proofreading replaces a word with one of the same length.
    const text = doc.querySelector('p')!.firstChild as Text;
    text.data = text.data.replace('Memo', 'Nemo');
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫']);
  });

  it('draws hints in text added while the pack loads', async () => {
    const doc = section();
    await refresh(doc);
    // The pack isn't cached, so loading it waits; a translation lands meanwhile.
    mockedLoad.mockImplementationOnce(async () => {
      const translation = doc.createElement('p');
      translation.textContent = 'Le capitaine Nemo sourit.';
      doc.body.append(translation);
      return null;
    });
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫', '尼莫']);
  });

  it('draws again after warichu is laid out again', async () => {
    // Laid out for one column width, a warichu note splits "Nemo" between
    // its two lines, so it can't be hinted; at another width it doesn't.
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML =
      '<p>Captain <span class="warichu-head" data-warichu-id="w0">Ne</span>' +
      '<span data-warichu-id="w0">mo</span> smiled.</p>';
    await refresh(doc);
    expect(hintsIn(doc)).toEqual([]);
    const [head, rest] = doc.querySelectorAll('[data-warichu-id]');
    const relaid = doc.createElement('span');
    relaid.className = 'warichu-head';
    relaid.textContent = 'Nemo';
    head!.replaceWith(relaid);
    rest!.remove();
    await refresh(doc);
    expect(hintsIn(doc)).toEqual(['尼莫']);
  });

  it('drops a refresh waiting on a selection once a later one finds nothing to change', async () => {
    const doc = section();
    await refresh(doc);
    const fake = { isCollapsed: false, rangeCount: 1 };
    vi.spyOn(doc, 'getSelection').mockReturnValue(fake as unknown as Selection);
    // Marking the word Mastered from the dictionary popup waits for the
    // selection; unmarking it before the selection clears restores the inputs.
    await refresh(doc, viewSettings(), {
      vocabulary: { learning: new Map(), mastered: new Set(['nemo']) },
    });
    fake.isCollapsed = true;
    await refresh(doc);
    doc.dispatchEvent(new Event('selectionchange'));
    await Promise.resolve();
    expect(hintsIn(doc)).toEqual(['尼莫']);
  });
});

describe('whenSelectionClears', () => {
  // Re-rendering hints unwraps <ruby> around the selected word, which collapses
  // the selection and closes the dictionary popup the reader is using.
  it('runs at once without a selection, otherwise after it collapses', async () => {
    const { whenSelectionClears } = await import('@/app/reader/utils/wordlensSection');
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const run = vi.fn();
    const fake = { isCollapsed: false, rangeCount: 1 };
    vi.spyOn(doc, 'getSelection').mockReturnValue(fake as unknown as Selection);

    whenSelectionClears(doc, run);
    expect(run).not.toHaveBeenCalled();
    doc.dispatchEvent(new Event('selectionchange'));
    expect(run).not.toHaveBeenCalled();
    fake.isCollapsed = true;
    doc.dispatchEvent(new Event('selectionchange'));
    expect(run).toHaveBeenCalledTimes(1);
    doc.dispatchEvent(new Event('selectionchange'));
    expect(run).toHaveBeenCalledTimes(1);

    const now = vi.fn();
    whenSelectionClears(doc, now);
    expect(now).toHaveBeenCalledTimes(1);
  });
});

// The reader refreshes the hints of every loaded section after each section
// load, with Word Lens on or off. Clearing then joined the text nodes of the
// whole section every time, which in Readest Lite is a walk over every node
// of every loaded section.
const hintsOf = (doc: Document) =>
  [...doc.querySelectorAll('ruby.wl-gloss')].map(
    (ruby) => `${ruby.firstChild?.textContent}:${ruby.querySelector('rt')?.textContent}`,
  );

describe('clearing hints', () => {
  it('leaves a section without hints untouched', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    const p = doc.createElement('p');
    p.append(doc.createTextNode('Captain '), doc.createTextNode('Nemo smiled.'));
    doc.body.append(p);
    await refreshSectionGlosses(doc, viewSettings({ wordLensEnabled: false }), ctx());
    expect(p.childNodes.length).toBe(2);
  });

  it('hints a word split across adjacent text nodes when Word Lens is on', async () => {
    // A translation's unwrapped tags leave its text in adjacent text nodes.
    const doc = document.implementation.createHTMLDocument('t');
    const p = doc.createElement('p');
    p.append(doc.createTextNode('Captain Ne'), doc.createTextNode('mo smiled.'));
    doc.body.append(p);
    const vocabulary = { learning: new Map([['nemo', '尼莫']]), mastered: new Set<string>() };
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(doc.querySelector('ruby.wl-gloss > rt')?.textContent).toBe('尼莫');
  });

  // The browser updates every live Range on each change to the document, and
  // a Range lives until it is collected: one per hint made drawing a section
  // quadratic, ~1 s for 2,000 hints (#8295).
  it('draws every hint with one Range', () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>The quick fox jumps over the lazy dog</p>';
    const createRange = vi.spyOn(doc, 'createRange');
    applyGlosses(doc, buildSectionTextModel(doc), [
      { start: 4, end: 9, word: 'quick', gloss: '敏捷' },
      { start: 10, end: 13, word: 'fox', gloss: '狐狸' },
      { start: 34, end: 37, word: 'dog', gloss: '狗' },
    ]);
    expect(hintsOf(doc)).toEqual(['quick:敏捷', 'fox:狐狸', 'dog:狗']);
    expect(createRange).toHaveBeenCalledTimes(1);
  });

  it('joins the text a hint split back into one node', () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>The quick fox</p>';
    const p = doc.querySelector('p')!;
    applyGlosses(doc, buildSectionTextModel(doc), [
      { start: 4, end: 9, word: 'quick', gloss: '敏捷' },
    ]);
    expect(p.childNodes.length).toBe(3);
    clearGlosses(doc);
    expect(p.childNodes.length).toBe(1);
    expect(p.textContent).toBe('The quick fox');
  });
});
