import { afterEach, describe, expect, it, vi } from 'vitest';
import * as CFI from 'foliate-js/epubcfi.js';
import type { BookDoc } from '@/libs/document';
import { createCfiLocationMatcher, isCfiInLocation } from '@/utils/cfi';
import { getRenderedTextFromRange, getTextFromRange } from '@/utils/sel';
import { parseSSMLMarks } from '@/utils/ssml';
import { getCFIFromXPointerRange, XCFI } from '@/utils/xcfi';
import {
  loadMediaOverlaySection,
  MediaOverlaySection,
  type NarrationPar,
} from '@/services/tts/mediaOverlay/MediaOverlaySection';
import { MediaOverlayClient } from '@/services/tts/mediaOverlay/MediaOverlayClient';
import { TTSController } from '@/services/tts/TTSController';
import type { FoliateView } from '@/types/view';

const parseHtml = (body: string) =>
  new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${body}</body></html>`, 'text/html');

const cfiToDomRange = (doc: Document, cfi: string): Range | null => {
  const parts = CFI.parse(cfi);
  if (parts.parent) {
    parts.parent.shift();
  } else {
    parts.shift();
  }
  return CFI.toRange(doc, parts);
};

describe('Japanese EPUB3 ruby text extraction (sel.ts)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('excludes <rt>, <rp>, <rtc>, and nested elements inside them in getTextFromRange', () => {
    const doc = parseHtml(
      '<p id="p"><ruby>漢字<rp>（</rp><rt><span>かん</span>じ</rt><rp>）</rp><rtc><rt>カンジ</rt></rtc></ruby>と本文</p>',
    );
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById('p')!);

    expect(getTextFromRange(range, ['rt', 'rp', 'rtc'])).toBe('漢字と本文');

    // A selection wholly inside <rt> is the reading the reader picked: keep it.
    const rt = doc.querySelector('rt')!;
    const rtRange = doc.createRange();
    rtRange.selectNodeContents(rt);
    expect(getTextFromRange(rtRange, ['rt', 'rp', 'rtc'])).toBe('かんじ');

    const rtTextRange = doc.createRange();
    rtTextRange.setStart(rt.firstChild!.firstChild!, 0);
    rtTextRange.setEnd(rt.firstChild!.firstChild!, 2);
    expect(getTextFromRange(rtTextRange, ['rt', 'rp', 'rtc'])).toBe('かん');
  });

  it('excludes <rt>, <rp>, and <rtc> in getRenderedTextFromRange on the live-window path', () => {
    // Mount into the live document.body so doc.defaultView is non-null
    document.body.innerHTML =
      '<p id="p"><ruby>東京<rp>（</rp><rt><span>とう</span>きょう</rt><rp>）</rp><rtc>Tokyo</rtc></ruby>駅</p>';
    const p = document.getElementById('p')!;
    const range = document.createRange();
    range.selectNodeContents(p);

    expect(getRenderedTextFromRange(range).trim()).toBe('東京駅');

    // A selection wholly inside <rt> on the live-window path keeps its reading.
    const rt = p.querySelector('rt')!;
    const rtRange = document.createRange();
    rtRange.selectNodeContents(rt);
    expect(getRenderedTextFromRange(rtRange)).toBe('とうきょう');

    const rtTextRange = document.createRange();
    rtTextRange.setStart(rt.firstChild!.firstChild!, 0);
    rtTextRange.setEnd(rt.firstChild!.firstChild!, 2);
    expect(getRenderedTextFromRange(rtTextRange)).toBe('とう');
  });
});

describe('CFI prefix boundary matching (cfi.ts)', () => {
  it('does not falsely match /6/2 against /6/20 in isCfiInLocation or createCfiLocationMatcher', () => {
    const location = 'epubcfi(/6/2)';
    const matcher = createCfiLocationMatcher(location);

    expect(isCfiInLocation('epubcfi(/6/20!/4/2/1:0)', location)).toBe(false);
    expect(matcher('epubcfi(/6/20!/4/2/1:0)')).toBe(false);
    expect(isCfiInLocation('epubcfi(/6/20)', location)).toBe(false);
    expect(matcher('epubcfi(/6/20)')).toBe(false);

    expect(isCfiInLocation('epubcfi(/6/2!/4/2/1:0)', location)).toBe(true);
    expect(matcher('epubcfi(/6/2!/4/2/1:0)')).toBe(true);
    expect(isCfiInLocation('epubcfi(/6/2)', location)).toBe(true);
    expect(matcher('epubcfi(/6/2)')).toBe(true);
  });
});

describe('SSML punctuation-only marks (ssml.ts)', () => {
  const ssml =
    '<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ja">' +
    '<mark name="0"/>……<mark name="1"/>」<mark name="2"/>本文</speak>';

  it('drops punctuation-only marks by default for synthesized TTS', () => {
    const { marks } = parseSSMLMarks(ssml, 'ja');
    expect(marks.map((m) => m.name)).toEqual(['2']);
  });

  it('keeps punctuation-only marks when keepPunctuationMarks is true', () => {
    const { marks } = parseSSMLMarks(ssml, 'ja', { keepPunctuationMarks: true });
    expect(marks.map((m) => ({ name: m.name, text: m.text }))).toEqual([
      { name: '0', text: '……' },
      { name: '1', text: '」' },
      { name: '2', text: '本文' },
    ]);
  });
});

describe('MediaOverlaySection ruby exclusion & punctuation-only pars', () => {
  const makeSmil = (ids: string[]) =>
    `<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body>${ids
      .map(
        (id, i) =>
          `<par><text src="ch1.xhtml#${id}"/><audio src="a.mp3" clipBegin="${i}s" clipEnd="${i + 1}s"/></par>`,
      )
      .join('')}</body></smil>`;

  it('excludes <rt>, <rp>, and <rtc> from par.text and sentence.text and preserves punctuation-only pars', async () => {
    const doc = parseHtml(
      '<p lang="ja">' +
        '<span id="p0"><ruby>漢字<rp>（</rp><rt>かんじ</rt><rp>）</rp><rtc>kanji</rtc></ruby></span>' +
        '<span id="p1">……</span>' +
        '<span id="p2">」</span>' +
        '</p>',
    );
    const book = {
      sections: [{ mediaOverlay: { href: 'OEBPS/ch1.smil' } }],
      loadText: vi.fn(async () => makeSmil(['p0', 'p1', 'p2'])),
    } as unknown as BookDoc;

    const section = await loadMediaOverlaySection(book, 0, doc, 'ja');
    expect(section).not.toBeNull();
    expect(section!.pars.map((p) => p.text)).toEqual(['漢字', '……', '」']);
    expect(section!.sentences.map((s) => s.text)).toEqual(['漢字……」']);

    const ssml = section!.ssmlForBlock(0)!;
    const { marks } = parseSSMLMarks(ssml, 'ja', { keepPunctuationMarks: true });
    expect(marks.map((m) => m.name)).toEqual(['0', '1', '2']);
  });

  it('computes accurate sentence.text when sentences start or end on direct-child kana <ruby>', async () => {
    const doc = parseHtml(
      '<p lang="ja">' +
        '<span id="c0">寒い朝。</span>' +
        '<ruby id="c1">雨<rt>あめ</rt></ruby>' +
        '<span id="c2">と</span>' +
        '<ruby id="c3">風<rt>かぜ</rt></ruby>' +
        '</p>',
    );
    const book = {
      sections: [{ mediaOverlay: { href: 'OEBPS/ch1.smil' } }],
      loadText: vi.fn(async () => makeSmil(['c0', 'c1', 'c2', 'c3'])),
    } as unknown as BookDoc;

    const section = await loadMediaOverlaySection(book, 0, doc, 'ja');
    expect(section).not.toBeNull();
    expect(section!.sentences.map((s) => s.text)).toEqual(['寒い朝。', '雨と風']);
  });

  it('keeps the clip of a par that targets a reading itself', async () => {
    // One reading, and a container of several.
    const doc = parseHtml(
      '<p lang="ja"><ruby><span id="b0">漢字</span><rt id="r0">かんじ</rt></ruby>' +
        '<ruby>東京<rtc id="r1"><rt>とう</rt><rt>きょう</rt></rtc></ruby></p>',
    );
    const book = {
      sections: [{ mediaOverlay: { href: 'OEBPS/ch1.smil' } }],
      loadText: vi.fn(async () => makeSmil(['b0', 'r0', 'r1'])),
    } as unknown as BookDoc;

    const section = await loadMediaOverlaySection(book, 0, doc, 'ja');
    expect(section!.pars.map((p) => p.text)).toEqual(['漢字', 'かんじ', 'とうきょう']);
  });

  it('reads each sentence from where it starts in a chapter with no paragraphs', async () => {
    // Every clip directly in one <div>, two clips per sentence: walking each
    // sentence from the top of the chapter made loading quadratic.
    const n = 400;
    const ids = Array.from({ length: n }, (_, i) => `c${i}`);
    const doc = parseHtml(
      `<div lang="ja">${ids.map((id, i) => `<span id="${id}">${i % 2 ? '降る。' : '雨が'}</span>`).join('')}</div>`,
    );
    const book = {
      sections: [{ mediaOverlay: { href: 'OEBPS/ch1.smil' } }],
      loadText: vi.fn(async () => makeSmil(ids)),
    } as unknown as BookDoc;
    const comparePoint = vi.spyOn(Range.prototype, 'comparePoint');

    const section = await loadMediaOverlaySection(book, 0, doc, 'ja');
    expect(section!.sentences).toHaveLength(n / 2);
    expect(section!.sentences[0]!.text).toBe('雨が降る。');
    expect(comparePoint.mock.calls.length).toBeLessThan(20 * n);
    comparePoint.mockRestore();
  });
});

describe('MediaOverlayClient & TTSController punctuation-only playback and cleanup', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('plays punctuation-only pars and calls destroy() on the active audio clock in invalidatePlayback()', async () => {
    const destroySpy = vi.fn();
    const pauseSpy = vi.fn();
    class FakeDestroyableAudio extends EventTarget {
      src = '';
      paused = true;
      ended = false;
      currentTime = 0;
      playbackRate = 1;
      preservesPitch = true;
      readyState = 4;
      play = vi.fn(async () => {
        this.paused = false;
      });
      pause = vi.fn(() => {
        this.paused = true;
        pauseSpy();
      });
      destroy = destroySpy;
    }

    vi.stubGlobal('Audio', FakeDestroyableAudio);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake-audio');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const client = new MediaOverlayClient();
    await client.init();
    client.attachSource({
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(4)])),
    });

    const doc = parseHtml('<p id="p0">……</p>');
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById('p0')!);
    const par: NarrationPar = {
      markName: '0',
      blockIndex: 0,
      range,
      text: '……',
      audioHref: 'a.mp3',
      clipBegin: 0,
      clipEnd: 2,
    };
    const section = new MediaOverlaySection([par], 'ja');
    client.setSection(section);

    const controller = new AbortController();
    const iter = client.speak(section.ssmlForBlock(0)!, controller.signal);
    const first = await iter.next();
    expect(first.done).toBe(false);
    expect(first.value?.mark).toBe('0');

    client.invalidatePlayback();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(destroySpy).toHaveBeenCalledTimes(1);
    controller.abort();
  });

  it('does not skip punctuation-only EPUB3 Media Overlay blocks in TTSController', async () => {
    const spokenSsmls: string[] = [];
    const doc = parseHtml('<p id="p0">……</p>');
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById('p0')!);
    const par: NarrationPar = {
      markName: '0',
      blockIndex: 0,
      range,
      text: '……',
      audioHref: 'a.mp3',
      clipBegin: 0,
      clipEnd: 2,
    };
    const section = new MediaOverlaySection([par], 'ja');
    const ssml = section.ssmlForBlock(0)!;

    const fakeView = {
      book: {
        sections: [{ mediaOverlay: { href: 'OEBPS/ch1.smil' } }],
        loadBlob: vi.fn(async () => new Blob([new Uint8Array(4)])),
      },
      tts: {
        start: () => ssml,
        next: () => null,
        prev: () => null,
        setMark: vi.fn(),
        highlight: vi.fn(),
        getLastRange: () => range,
      },
      initTTS: vi.fn(async () => {}),
      renderer: {
        getContents: () => [{ doc, index: 0 }],
      },
    } as unknown as FoliateView;

    const controller = new TTSController({ getConfig: () => ({}) } as never, fakeView);
    const moClient = controller.ttsMediaOverlayClient;
    moClient.setSection(section);
    // Preloading runs the client too: count only the call that plays.
    vi.spyOn(moClient, 'speak').mockImplementation(async function* (inputSsml, _signal, preload) {
      if (!preload) spokenSsmls.push(inputSsml);
      yield { code: 'boundary', mark: '0', message: 'mark' };
      yield { code: 'end', message: 'done' };
    });
    vi.spyOn(controller, 'initViewTTS').mockResolvedValue();

    // Activate Media Overlay narration (textHighlight: true => usesAudioTransport() is false)
    controller.ttsClient = moClient;
    controller.state = 'playing';
    expect(controller.narrationActive).toBe(true);
    expect(controller.usesAudioTransport()).toBe(false);

    await controller.speak(ssml);
    await vi.waitFor(() => expect(spokenSsmls).toEqual([ssml]));
    await controller.shutdown();
  });
});

describe('XCFI Japanese/CJK, cfi-skip/inert, cross-chapter, and ruby boundary fixes', () => {
  it('converts a point CFI ending in a Text node without throwing and clamps out-of-bounds offsets', () => {
    const doc = parseHtml('<p>日本語のテスト</p>');
    const xcfi = new XCFI(doc, 0);
    const p = doc.querySelector('p')!;
    const range = doc.createRange();
    range.setStart(p.firstChild!, 3);
    range.setEnd(p.firstChild!, 3);
    const pointCfi = `epubcfi(/6/2!${CFI.fromRange(range).slice('epubcfi('.length, -1)})`;

    expect(xcfi.cfiToXPointer(pointCfi).xpointer).toBe('/body/DocFragment[1]/body/p/text().3');

    // Out-of-bounds text offset clamps to text length instead of overflowing
    expect(xcfi.cfiToXPointer('epubcfi(/6/2!/4/2/1:99)').xpointer).toBe(
      '/body/DocFragment[1]/body/p/text().7',
    );
  });

  it('handles point CFI landing on a Comment node without crashing', () => {
    const doc = parseHtml('<p><!-- comment --><span>Hello</span></p>');
    const xcfi = new XCFI(doc, 0);
    expect(xcfi.cfiToXPointer('epubcfi(/6/2!/4/2/1)').xpointer).toBe('/body/DocFragment[1]/body/p');
  });

  it('preserves U+3000 ideographic space and U+00A0 NBSP as non-blank text children', () => {
    const doc = parseHtml('<p>\u3000<span>本文</span></p><p>\u00a0<span>次</span></p>');
    const xcfi = new XCFI(doc, 0);

    const p1 = doc.querySelectorAll('p')[0]!;
    const r1 = doc.createRange();
    r1.setStart(p1.firstChild!, 0);
    r1.setEnd(p1.firstChild!, 1);
    const cfi1 = `epubcfi(/6/2!${CFI.fromRange(r1).slice('epubcfi('.length, -1)})`;
    const xp1 = xcfi.cfiToXPointer(cfi1);
    expect(xp1.pos0).toBe('/body/DocFragment[1]/body/p[1]/text().0');
    expect(xp1.pos1).toBe('/body/DocFragment[1]/body/p[1]/text().1');

    const roundTrip1 = xcfi.xPointerToCFI(xp1.pos0!, xp1.pos1!);
    expect(roundTrip1).toBe(cfi1);

    const p2 = doc.querySelectorAll('p')[1]!;
    const r2 = doc.createRange();
    r2.setStart(p2.firstChild!, 0);
    r2.setEnd(p2.firstChild!, 1);
    const cfi2 = `epubcfi(/6/2!${CFI.fromRange(r2).slice('epubcfi('.length, -1)})`;
    const xp2 = xcfi.cfiToXPointer(cfi2);
    expect(xp2.pos0).toBe('/body/DocFragment[1]/body/p[2]/text().0');
    expect(xp2.pos1).toBe('/body/DocFragment[1]/body/p[2]/text().1');
  });

  it('uses Unicode code-point offsets for surrogate pairs (CJK Extension B) in normal, pre, and element-offset text', () => {
    // 𠀋 (U+2000B) is 2 UTF-16 code units, 1 Unicode code point
    const doc = parseHtml('<p>𠀋あいう</p><pre>𠀋  えお</pre><p>𠀋   あいう</p>');
    const xcfi = new XCFI(doc, 0);

    const pText = doc.querySelectorAll('p')[0]!.firstChild as Text;
    const range = doc.createRange();
    // "あい" starts at UTF-16 offset 2 (code point 1) and ends at UTF-16 offset 4 (code point 3)
    range.setStart(pText, 2);
    range.setEnd(pText, 4);
    const cfi = `epubcfi(/6/2!${CFI.fromRange(range).slice('epubcfi('.length, -1)})`;
    const xp = xcfi.cfiToXPointer(cfi);
    expect(xp.pos0).toBe('/body/DocFragment[1]/body/p[1]/text().1');
    expect(xp.pos1).toBe('/body/DocFragment[1]/body/p[1]/text().3');

    const backCfi = xcfi.xPointerToCFI(xp.pos0!, xp.pos1!);
    expect(backCfi).toBe(cfi);

    // Also verify <pre> preserves whitespace while still using code points
    const preText = doc.querySelector('pre')!.firstChild as Text;
    const preRange = doc.createRange();
    // "え" is at UTF-16 offset 4 (𠀋=2 + "  "=2), code point 3
    preRange.setStart(preText, 4);
    preRange.setEnd(preText, 5);
    const preCfi = `epubcfi(/6/2!${CFI.fromRange(preRange).slice('epubcfi('.length, -1)})`;
    const preXp = xcfi.cfiToXPointer(preCfi);
    expect(preXp.pos0).toBe('/body/DocFragment[1]/body/pre/text().3');
    expect(preXp.pos1).toBe('/body/DocFragment[1]/body/pre/text().4');
    expect(xcfi.xPointerToCFI(preXp.pos0!, preXp.pos1!)).toBe(preCfi);

    // Element-level offset /p[2].2 collapses the 3 spaces to 1, landing on 'あ' (UTF-16 offset 5)
    const elemCfi = xcfi.xPointerToCFI('/body/DocFragment[1]/body/p[2].2');
    const elemRange = cfiToDomRange(doc, elemCfi);
    expect(elemRange?.startOffset).toBe(5);
  });

  it('merges text runs across cfi-skip wrappers and skips cfi-inert subtrees at element boundaries', () => {
    const doc = parseHtml(
      '<p>Hello <span cfi-skip="">world</span>!<span cfi-inert="">skip</span></p>' +
        '<p>前<span cfi-inert="">注</span>後</p>',
    );
    const xcfi = new XCFI(doc, 0);
    const spanText = doc.querySelector('span[cfi-skip]')!.firstChild as Text;
    const range = doc.createRange();
    range.setStart(spanText, 0);
    range.setEnd(spanText, 5);
    const cfi = `epubcfi(/6/2!${CFI.fromRange(range).slice('epubcfi('.length, -1)})`;

    const xp = xcfi.cfiToXPointer(cfi);
    expect(xp.pos0).toBe('/body/DocFragment[1]/body/p[1]/text().6');
    expect(xp.pos1).toBe('/body/DocFragment[1]/body/p[1]/text().11');

    // Round-trip back from KOReader XPointer
    const backCfi = xcfi.xPointerToCFI(xp.pos0!, xp.pos1!);
    const backRange = cfiToDomRange(doc, backCfi);
    expect(backRange?.toString()).toBe('world');

    // Range ending right after trailing cfi-inert element still produces a valid XPointer
    const p1 = doc.querySelectorAll('p')[0]!;
    const trailingInertRange = doc.createRange();
    trailingInertRange.setStart(p1.firstChild!, 0);
    trailingInertRange.setEnd(p1, p1.childNodes.length);
    const trailingCfi = `epubcfi(/6/2!${CFI.fromRange(trailingInertRange).slice('epubcfi('.length, -1)})`;
    const trailingXp = xcfi.cfiToXPointer(trailingCfi);
    expect(trailingXp.pos1).toBe('/body/DocFragment[1]/body/p[1]/text().12');
    expect(xcfi.xPointerToCFI(trailingXp.pos0!, trailingXp.pos1!)).toBeTruthy();

    // Range starting at a cfi-inert sibling advances to the next visible sibling instead of parent start
    const p2 = doc.querySelectorAll('p')[1]!;
    const startAtInert = doc.createRange();
    startAtInert.setStart(p2, 1);
    startAtInert.setEnd(p2.lastChild!, 1);
    const startInertCfi = `epubcfi(/6/2!${CFI.fromRange(startAtInert).slice('epubcfi('.length, -1)})`;
    const startInertXp = xcfi.cfiToXPointer(startInertCfi);
    expect(startInertXp.pos0).toBe('/body/DocFragment[1]/body/p[2]/text().1');
    expect(startInertXp.pos1).toBe('/body/DocFragment[1]/body/p[2]/text().2');
  });

  it('handles <ruby> element boundaries and multi-pair <ruby> <rt> boundaries without inverting or overshooting', () => {
    const doc = parseHtml(
      '<p>前の文<ruby>漢字<rp>（</rp><rt>かんじ</rt><rp>）</rp></ruby>後の文</p>' +
        '<p><ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby></p>',
    );
    const xcfi = new XCFI(doc, 0);
    const [p1, p2] = Array.from(doc.querySelectorAll('p'));

    // End right after <ruby> (element boundary: container = <p>, offset = 2)
    const range = doc.createRange();
    range.setStart(p1!.firstChild!, 0);
    range.setEnd(p1!, 2);

    const cfi = `epubcfi(/6/2!${CFI.fromRange(range).slice('epubcfi('.length, -1)})`;
    const xp = xcfi.cfiToXPointer(cfi);
    expect(xp.pos0).toBe('/body/DocFragment[1]/body/p[1]/text()[1].0');
    // The CFI resolves to the end of the closing <rp>, which crengine keeps in
    // its DOM (hidden): the end of the ruby, after its reading.
    expect(xp.pos1).toBe('/body/DocFragment[1]/body/p[1]/ruby/rp[2]/text().1');

    const backCfi = xcfi.xPointerToCFI(xp.pos0!, xp.pos1!);
    const backRange = cfiToDomRange(doc, backCfi);
    expect(getTextFromRange(backRange!, ['rt', 'rp', 'rtc'])).toBe('前の文漢字');

    // Multi-pair <ruby>: crengine keeps <rt> in its DOM and points into it
    // (fixtures/crengine/sample-ja-ruby.json), so a range ending inside the
    // first reading ends there, not on a base.
    const ruby2 = p2!.querySelector('ruby')!;
    const firstRt = ruby2.querySelectorAll('rt')[0]!;
    const multiRange = doc.createRange();
    multiRange.setStart(ruby2.firstChild!, 0);
    multiRange.setEnd(firstRt.firstChild!, 2);
    const multiCfi = `epubcfi(/6/2!${CFI.fromRange(multiRange).slice('epubcfi('.length, -1)})`;
    const multiXp = xcfi.cfiToXPointer(multiCfi);
    expect(multiXp.pos0).toBe('/body/DocFragment[1]/body/p[2]/ruby/text()[1].0');
    expect(multiXp.pos1).toBe('/body/DocFragment[1]/body/p[2]/ruby/rt[1]/text().2');

    // A range inside a reading stays on that reading.
    const insideRt = doc.createRange();
    insideRt.setStart(firstRt.firstChild!, 0);
    insideRt.setEnd(firstRt.firstChild!, 2);
    const insideRtCfi = `epubcfi(/6/2!${CFI.fromRange(insideRt).slice('epubcfi('.length, -1)})`;
    const insideRtXp = xcfi.cfiToXPointer(insideRtCfi);
    expect(insideRtXp.pos0).toBe('/body/DocFragment[1]/body/p[2]/ruby/rt[1]/text().0');
    expect(insideRtXp.pos1).toBe('/body/DocFragment[1]/body/p[2]/ruby/rt[1]/text().2');
  });

  it('rejects cross-chapter range XPointers in both getCFIFromXPointerRange and direct XCFI.xPointerToCFI', async () => {
    const doc1 = parseHtml('<p>Chapter 1</p>');
    const doc2 = parseHtml('<p>Chapter 2</p>');
    const bookDoc = {
      sections: [{ createDocument: async () => doc1 }, { createDocument: async () => doc2 }],
    } as unknown as BookDoc;

    await expect(
      getCFIFromXPointerRange(
        '/body/DocFragment[1]/body/p/text().0',
        '/body/DocFragment[2]/body/p/text().5',
        bookDoc,
      ),
    ).rejects.toThrow(/Cross-chapter/i);

    const xcfi = new XCFI(doc1, 0);
    expect(() =>
      xcfi.xPointerToCFI(
        '/body/DocFragment[1]/body/p/text().0',
        '/body/DocFragment[2]/body/p/text().5',
      ),
    ).toThrow(/spine index/i);
  });

  it('preserves text-run boundaries across source comment nodes for CREngine parity', () => {
    const doc = new DOMParser().parseFromString(
      '<html><body><p>A<!--c-->B</p></body></html>',
      'text/html',
    );
    const xcfi = new XCFI(doc, 0);
    const cfi = xcfi.xPointerToCFI(
      '/body/DocFragment[1]/body/p/text()[2].0',
      '/body/DocFragment[1]/body/p/text()[2].1',
    );
    expect(cfi).toBeTruthy();
    const xp = xcfi.cfiToXPointer(cfi!);
    // EPUB CFI ignores comment nodes so offset 1 lands on the A|B boundary,
    // while end resolves cleanly onto text()[2].1 ("B").
    expect(xp?.pos1).toBe('/body/DocFragment[1]/body/p/text()[2].1');
  });
});
