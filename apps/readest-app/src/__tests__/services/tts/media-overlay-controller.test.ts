import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getSentences } from 'foliate-js/tts.js';
import { textWalker } from 'foliate-js/text-walker.js';

import { TTSController } from '@/services/tts/TTSController';
import type { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import { MEDIA_OVERLAY_VOICE_ID } from '@/services/tts/mediaOverlay';
import { useABSServerStore } from '@/store/absServerStore';
import type {
  PairedAudiobook,
  PairedAudiobookAbsSource,
  PairedAudiobookBookOrbitSource,
} from '@/types/book';
import type { AppService } from '@/types/system';
import type { FoliateView } from '@/types/view';

// Synthesis clients replaced with fakes; the narration client is the real one,
// since its selection and its effect on the mark source are what's under test.
const makeMockClient = (name: string, mediaClock: boolean): TTSClient => ({
  name,
  initialized: true,
  init: vi.fn().mockResolvedValue(true),
  shutdown: vi.fn().mockResolvedValue(undefined),
  speak: vi.fn().mockImplementation(async function* (): AsyncIterable<TTSMessageEvent> {
    yield { code: 'end', message: 'done' };
  }),
  pause: vi.fn().mockResolvedValue(true),
  resume: vi.fn().mockResolvedValue(true),
  stop: vi.fn().mockResolvedValue(undefined),
  setPrimaryLang: vi.fn(),
  setRate: vi.fn().mockResolvedValue(undefined),
  setPitch: vi.fn().mockResolvedValue(undefined),
  setVoice: vi.fn().mockResolvedValue(undefined),
  getAllVoices: vi.fn().mockResolvedValue([]),
  getVoices: vi.fn().mockResolvedValue([{ id: name, name, voices: [] }]),
  getGranularities: vi.fn().mockReturnValue(['sentence']),
  getCapabilities: vi.fn().mockReturnValue({
    wordBoundaries: false,
    mediaClock,
    gapControl: false,
    liveRateChange: false,
  }),
  getVoiceId: vi.fn().mockReturnValue(name),
  getSpeakingLang: vi.fn().mockReturnValue('en'),
});

const mediaProxy = vi.hoisted(() => ({
  getMediaProxyBase: vi.fn(async (): Promise<string | null> => null),
  getLocalMediaUrl: vi.fn(async (): Promise<string | null> => null),
}));
vi.mock('@/services/audiobook/mediaProxy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/audiobook/mediaProxy')>();
  return {
    ...actual,
    getMediaProxyBase: mediaProxy.getMediaProxyBase,
    getLocalMediaUrl: mediaProxy.getLocalMediaUrl,
  };
});

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('web-speech', false));
  }),
}));
vi.mock('@/services/tts/EdgeTTSClient', () => ({
  DEFAULT_SENTENCE_GAP_SEC: 0.15,
  EdgeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('edge-tts', true));
  }),
}));
vi.mock('@/services/tts/NativeTTSClient', () => ({
  NativeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('native-tts', false));
  }),
}));
vi.mock('@/services/tts/TTSUtils', () => ({
  TTSUtils: {
    getPreferredClient: vi.fn().mockReturnValue('edge-tts'),
    setPreferredClient: vi.fn(),
    setPreferredVoice: vi.fn(),
    getPreferredVoice: vi.fn().mockReturnValue(null),
    sortVoicesPreferLocaleFunc: () => () => 0,
  },
}));
vi.mock('foliate-js/overlayer.js', () => ({ Overlayer: { highlight: 'highlightFn' } }));
vi.mock('foliate-js/text-walker.js', () => ({ textWalker: vi.fn() }));
vi.mock('foliate-js/tts.js', () => ({
  TTS: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, {
      start: vi.fn().mockReturnValue('<speak>text-source</speak>'),
      resume: vi.fn().mockReturnValue('<speak>text-source</speak>'),
      next: vi.fn().mockReturnValue(undefined),
      prev: vi.fn().mockReturnValue(undefined),
      from: vi.fn().mockReturnValue('<speak>text-source</speak>'),
      setMark: vi.fn(),
      getLastRange: vi.fn(),
      doc: null,
    });
  }),
  getSentences: vi.fn().mockImplementation(function* () {}),
}));

const par = (id: string, begin: number, end: number) =>
  `<par><text src="ch.xhtml#${id}"/><audio src="ch.mp3" clipBegin="${begin}s" clipEnd="${end}s"/></par>`;

const SMIL = `<smil xmlns="http://www.w3.org/ns/SMIL"><body>${par('s1', 0, 3) + par('s2', 3, 7)}</body></smil>`;
const HTML = '<p id="s1">First narrated sentence.</p><p id="s2">Second narrated sentence.</p>';

const makeDoc = (html = HTML) =>
  new DOMParser().parseFromString(
    `<!DOCTYPE html><html lang="en"><body>${html}</body></html>`,
    'text/html',
  );

// `overlays` marks which spine sections carry a Media Overlay.
const makeView = (overlays: boolean[], docs?: Document[]) => {
  const sectionDocs = docs ?? overlays.map(() => makeDoc());
  const sections = overlays.map((hasOverlay, index) => ({
    id: `s${index}`,
    createDocument: vi.fn().mockResolvedValue(sectionDocs[index]),
    mediaOverlay: hasOverlay ? { href: 'OEBPS/ch.smil', id: `smil${index}` } : null,
  }));
  return {
    book: {
      sections,
      media: { narrator: 'Jane Reader' },
      loadText: vi.fn(async () => SMIL),
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(4)])),
    },
    renderer: { getContents: () => [], primaryIndex: 0 },
    language: { isCJK: false, canonical: 'en' },
    getCFI: vi.fn().mockReturnValue('epubcfi(/6/2!/4/2)'),
    resolveCFI: vi.fn().mockReturnValue({ anchor: () => null }),
    tts: null,
  } as unknown as FoliateView;
};

// Books without loadText/loadBlob (i.e. non-EPUB) can never be narrated.
const makePlainView = () => {
  const view = makeView([false]);
  (view.book as { loadText?: unknown }).loadText = undefined;
  (view.book as { loadBlob?: unknown }).loadBlob = undefined;
  return view;
};

const PAIRED_AUDIOBOOK: PairedAudiobook = {
  version: 1,
  narrator: 'External Narrator',
  files: [{ id: 'audio-0', name: 'chapter.mp3', path: 'hash/audiobook/chapter.mp3', duration: 30 }],
  chapters: [{ id: 'audio-0:0', fileId: 'audio-0', label: 'Chapter 1', start: 0, end: 30 }],
  mappings: [{ ebookChapterId: 'chapter.xhtml', audioChapterId: 'audio-0:0' }],
  createdAt: 1,
};

// The same chapter, streamed from an Audiobookshelf item split across two files.
const ABS_PAIRED_AUDIOBOOK: PairedAudiobook = {
  version: 1,
  narrator: 'Server Narrator',
  files: [{ id: 'abs', name: 'Book', path: 'abs://srv1/item1', duration: 30 }],
  chapters: [{ id: 'abs:0', fileId: 'abs', label: 'Chapter 1', start: 0, end: 30 }],
  mappings: [{ ebookChapterId: 'chapter.xhtml', audioChapterId: 'abs:0' }],
  createdAt: 1,
  source: {
    kind: 'audiobookshelf',
    serverId: 'srv1',
    itemId: 'item1',
    tracks: [
      { index: 1, startOffset: 0, duration: 20, contentUrl: '/api/items/item1/file/1' },
      { index: 2, startOffset: 20, duration: 10, contentUrl: '/api/items/item1/file/2' },
    ],
  },
};

// An audiobook whose chapter list is finer than the EPUB's: "One.1" has no
// TOC entry to map to, so it plays as the tail of Chapter 1's recording.
const SUB_CHAPTER_AUDIOBOOK: PairedAudiobook = {
  version: 1,
  files: [{ id: 'audio-0', name: 'book.m4b', path: 'hash/audiobook/book.m4b', duration: 60 }],
  chapters: [
    { id: 'audio-0:0', fileId: 'audio-0', label: 'One', start: 0, end: 30 },
    { id: 'audio-0:1', fileId: 'audio-0', label: 'One.1', start: 30, end: 45 },
    { id: 'audio-0:2', fileId: 'audio-0', label: 'Two', start: 45, end: 60 },
  ],
  mappings: [
    { ebookChapterId: 'chapter.xhtml', audioChapterId: 'audio-0:0' },
    { ebookChapterId: 'last.xhtml', audioChapterId: 'audio-0:2' },
  ],
  createdAt: 1,
};

const makeSubChapterView = () => {
  const docs = [
    makeDoc('<p>Front matter.</p>'),
    makeDoc('<h1>Chapter 1</h1><p>First chapter text.</p>'),
    makeDoc('<h1>Chapter 2</h1><p>Second chapter text.</p>'),
  ];
  return {
    book: {
      toc: [
        { id: 0, label: 'Chapter 1', href: 'chapter.xhtml', index: 0 },
        { id: 1, label: 'Chapter 2', href: 'last.xhtml', index: 0 },
      ],
      sections: docs.map((doc, index) => ({
        id: ['front.xhtml', 'chapter.xhtml', 'last.xhtml'][index],
        createDocument: vi.fn().mockResolvedValue(doc),
      })),
      splitTOCHref: (href: string) => href.split('#'),
    },
    renderer: { getContents: () => [], primaryIndex: 0 },
    language: { isCJK: false, canonical: 'en' },
    getCFI: vi.fn().mockReturnValue('epubcfi(/6/2!/4/2)'),
    resolveCFI: vi.fn().mockReturnValue({ anchor: () => null }),
    tts: null,
  } as unknown as FoliateView;
};

const makePairedView = () => {
  const docs = [makeDoc('<p>Front matter.</p>'), makeDoc('<h1>Chapter 1</h1><p>Text.</p>')];
  return {
    book: {
      toc: [{ id: 0, label: 'Chapter 1', href: 'chapter.xhtml', index: 0 }],
      sections: [
        { id: 'front.xhtml', createDocument: vi.fn().mockResolvedValue(docs[0]) },
        { id: 'chapter.xhtml', createDocument: vi.fn().mockResolvedValue(docs[1]) },
      ],
      splitTOCHref: (href: string) => href.split('#'),
    },
    renderer: { getContents: () => [], primaryIndex: 0 },
    language: { isCJK: false, canonical: 'en' },
    getCFI: vi.fn().mockReturnValue('epubcfi(/6/2!/4/2)'),
    resolveCFI: vi.fn().mockReturnValue({ anchor: () => null }),
    tts: null,
  } as unknown as FoliateView;
};

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    value: { convertFileSrc: vi.fn((path: string) => `asset://${path}`) },
  });
  vi.stubGlobal(
    'Audio',
    class {
      addEventListener() {}
      removeEventListener() {}
      pause() {}
      async play() {}
    },
  );
  URL.createObjectURL = vi.fn(() => 'blob:audio') as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn();
});

describe('narration selection', () => {
  test('a book with recorded narration is read by its narrator, not synthesized', async () => {
    const controller = new TTSController(null, makeView([true]));
    await controller.init();

    expect(controller.narrationAvailable).toBe(true);
    expect(controller.narrationActive).toBe(true);
    expect(controller.ttsClient).toBe(controller.ttsMediaOverlayClient);
  });

  test('the per-book opt-out keeps synthesis even when narration exists', async () => {
    const controller = new TTSController(null, makeView([true]));
    controller.useNarration = false;
    await controller.init();

    expect(controller.narrationAvailable).toBe(true);
    expect(controller.narrationActive).toBe(false);
    expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
  });

  test('a book without overlays is unaffected and keeps the preferred client', async () => {
    const controller = new TTSController(null, makeView([false, false]));
    await controller.init();

    expect(controller.narrationAvailable).toBe(false);
    expect(controller.narrationActive).toBe(false);
    expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
  });

  test('a format that cannot read its own container offers no narration', async () => {
    const controller = new TTSController(null, makePlainView());
    await controller.init();

    expect(controller.narrationAvailable).toBe(false);
    expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
  });

  // Readers who keep the audiobook elsewhere strip the audio from a read-aloud
  // EPUB and leave its text and SMIL (#8598).
  test('a book whose narration audio was stripped is synthesized, and offers no narrator', async () => {
    const view = makeView([false, true, true]);
    const getSize = vi.fn(() => 0);
    Object.assign(view.book, { getSize });
    const controller = new TTSController(null, view);
    await controller.init();

    expect(controller.narrationAvailable).toBe(false);
    expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
    expect(getSize).toHaveBeenCalledWith('OEBPS/ch.mp3');
    const voices = await controller.getVoices('en');
    expect(voices.some((group) => group.engine === 'media-overlay')).toBe(false);
  });

  test('streams the audiobook in place of stripped audio, with the text highlighted', async () => {
    useABSServerStore.setState({
      servers: [{ id: 'srv1', name: 'Home', url: 'http://abs.local/', accessToken: 'tok-1' }],
    });
    const view = makeView([false, true]);
    Object.assign(view.book, { getSize: () => 0 });
    const controller = new TTSController(null, view);
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');
    const setSection = vi.spyOn(controller.ttsMediaOverlayClient, 'setSection');
    controller.loadOverlayRecording = async () => ({
      href: 'abs://srv1/item1',
      offsets: new Map([['OEBPS/ch.mp3', 20]]),
      narrator: 'Server Narrator',
      source: ABS_PAIRED_AUDIOBOOK.source as PairedAudiobookAbsSource,
    });
    await controller.init();
    await controller.initViewTTS(1);

    expect(controller.narrationActive).toBe(true);
    expect((await controller.getVoices('en'))[0]!.voices[0]!.name).toBe('Server Narrator');
    expect(controller.ttsClient.getCapabilities().textHighlight).toBe(true);
    await expect(
      attachSource.mock.calls.at(-1)![0]!.resolveTracks!('abs://srv1/item1'),
    ).resolves.toMatchObject([
      { url: 'http://abs.local/api/items/item1/file/1?token=tok-1', startOffset: 0 },
      { url: 'http://abs.local/api/items/item1/file/2?token=tok-1', startOffset: 20 },
    ]);
    // The clips, timed from the start of their own file, at their place in the audiobook.
    const pars = setSection.mock.calls.at(-1)![0]!.pars;
    expect(pars.map((p) => [p.audioHref, p.clipBegin, p.clipEnd])).toEqual([
      ['abs://srv1/item1', 20, 23],
      ['abs://srv1/item1', 23, 27],
    ]);
    useABSServerStore.setState({ servers: [] });
  });

  test('a server that never answers leaves the book to a synthesized voice', async () => {
    vi.useFakeTimers();
    try {
      const view = makeView([true]);
      Object.assign(view.book, { getSize: () => 0 });
      const controller = new TTSController(null, view);
      controller.loadOverlayRecording = () => new Promise(() => {});
      let ready = false;
      void controller.init().then(() => (ready = true));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(ready).toBe(true);
      expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
      expect(controller.narrationProblem).toBe('not-loaded');
    } finally {
      vi.useRealTimers();
    }
  });

  test('a book with its own audio never asks for another recording', async () => {
    const controller = new TTSController(null, makeView([true]));
    const load = vi.fn(async () => null);
    controller.loadOverlayRecording = load;
    await controller.init();

    expect(controller.narrationActive).toBe(true);
    expect(load).not.toHaveBeenCalled();
    expect(controller.narrationProblem).toBeNull();
  });

  test('a book that lost only some of its narration audio keeps its narrator', async () => {
    const view = makeView([true, true]);
    view.book.sections![1]!.mediaOverlay!.href = 'OEBPS/ch2.smil';
    Object.assign(view.book, {
      loadText: async (href: string) =>
        href === 'OEBPS/ch2.smil' ? SMIL.replaceAll('ch.mp3', 'ch2.mp3') : SMIL,
      getSize: (href: string) => (href === 'OEBPS/ch2.mp3' ? 4096 : 0),
    });
    const controller = new TTSController(null, view);
    await controller.init();

    expect(controller.narrationActive).toBe(true);
  });

  test('a book whose narration never finishes loading is synthesized', async () => {
    vi.useFakeTimers();
    try {
      const view = makeView([true]);
      Object.assign(view.book, { loadText: () => new Promise(() => {}) });
      const controller = new TTSController(null, view);
      controller.loadOverlayRecording = async () => null;
      let ready = false;
      void controller.init().then(() => (ready = true));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(ready).toBe(true);
      expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
      expect(controller.narrationProblem).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a paired audiobook is offered as narration without EPUB media overlays', async () => {
    const view = makePairedView();
    const appService = {
      openFile: vi.fn(async () => new File(['audio'], 'chapter.mp3')),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = PAIRED_AUDIOBOOK;

    await controller.init();
    await controller.initViewTTS(0);

    expect(controller.narrationAvailable).toBe(true);
    expect(controller.narrationActive).toBe(true);
    expect(view.book.sections[0]!.createDocument).not.toHaveBeenCalled();
    expect(view.book.sections[1]!.createDocument).toHaveBeenCalled();
    expect(view.tts!.start()).toContain('<mark name="0"/>');
    expect((await controller.getVoices('en'))[0]!.voices[0]!.name).toBe('External Narrator');
  });

  const pairedDesktopSource = async () => {
    const view = makePairedView();
    const appService = {
      appPlatform: 'tauri',
      isMobileApp: false,
      openFile: vi.fn(async () => new File(['audio'], 'chapter.mp3')),
      resolveFilePath: vi.fn(async () => '/books/hash/audiobook/chapter.mp3'),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = PAIRED_AUDIOBOOK;
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');
    await controller.init();
    return { appService, source: attachSource.mock.calls.at(-1)?.[0] };
  };

  test('streams a paired audiobook through the media proxy on desktop Tauri (#6848)', async () => {
    mediaProxy.getLocalMediaUrl.mockResolvedValueOnce('http://127.0.0.1:5/s/file/abc');
    const { appService, source } = await pairedDesktopSource();

    await expect(source?.resolveUrl?.(PAIRED_AUDIOBOOK.files[0]!.path)).resolves.toBe(
      'http://127.0.0.1:5/s/file/abc',
    );
    expect(appService.resolveFilePath).toHaveBeenCalledWith(
      PAIRED_AUDIOBOOK.files[0]!.path,
      'Books',
    );
    expect(mediaProxy.getLocalMediaUrl).toHaveBeenCalledWith(
      '/books/hash/audiobook/chapter.mp3',
      'audio/mpeg',
    );
    expect(appService.openFile).not.toHaveBeenCalled();
  });

  test('falls back to the asset URL when the media proxy cannot serve the paired file', async () => {
    const { appService, source } = await pairedDesktopSource();

    await expect(source?.resolveUrl?.(PAIRED_AUDIOBOOK.files[0]!.path)).resolves.toBe(
      'asset:///books/hash/audiobook/chapter.mp3',
    );
    expect(appService.openFile).not.toHaveBeenCalled();
  });

  test('streams an Audiobookshelf pairing as tokened track URLs on one timeline', async () => {
    useABSServerStore.setState({
      servers: [{ id: 'srv1', name: 'Home', url: 'http://abs.local/', accessToken: 'tok-1' }],
    });
    const view = makePairedView();
    const appService = {
      appPlatform: 'tauri',
      isMobileApp: true,
      openFile: vi.fn(),
      resolveFilePath: vi.fn(),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = ABS_PAIRED_AUDIOBOOK;
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');

    await controller.init();
    await controller.initViewTTS(0);

    expect(controller.narrationAvailable).toBe(true);
    expect((await controller.getVoices('en'))[0]!.voices[0]!.name).toBe('Server Narrator');
    const source = attachSource.mock.calls.at(-1)?.[0];
    expect(source?.textHighlight).toBe(false);
    expect(source?.streaming).toBe(true);
    await expect(source?.resolveTracks?.('abs://srv1/item1')).resolves.toEqual([
      { url: 'http://abs.local/api/items/item1/file/1?token=tok-1', startOffset: 0, duration: 20 },
      { url: 'http://abs.local/api/items/item1/file/2?token=tok-1', startOffset: 20, duration: 10 },
    ]);
    // The token is read per call, so a rotation is picked up by the next load.
    useABSServerStore.getState().updateServer('srv1', { accessToken: 'tok-2' });
    await expect(source?.resolveTracks?.('abs://srv1/item1')).resolves.toMatchObject([
      { url: 'http://abs.local/api/items/item1/file/1?token=tok-2' },
      { url: 'http://abs.local/api/items/item1/file/2?token=tok-2' },
    ]);
    // Nothing local exists to open or resolve for a streamed pairing.
    expect(appService.openFile).not.toHaveBeenCalled();
    expect(appService.resolveFilePath).not.toHaveBeenCalled();
    useABSServerStore.setState({ servers: [] });
  });

  // #6216: the WebView / ExoPlayer cannot trust a self-signed server that the
  // API client accepted, so on native the tracks stream through the loopback
  // media proxy, the live token still inside the wrapped URL.
  test('streams an Audiobookshelf pairing through the media proxy when one is available', async () => {
    useABSServerStore.setState({
      servers: [{ id: 'srv1', name: 'Home', url: 'http://abs.local/', accessToken: 'tok-1' }],
    });
    mediaProxy.getMediaProxyBase.mockResolvedValue('http://127.0.0.1:41234/s3cret');
    const controller = new TTSController(
      { appPlatform: 'tauri', isMobileApp: false } as unknown as AppService,
      makePairedView(),
    );
    controller.pairedAudiobook = ABS_PAIRED_AUDIOBOOK;
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');

    await controller.init();

    const source = attachSource.mock.calls.at(-1)?.[0];
    const proxied = (path: string) =>
      `http://127.0.0.1:41234/s3cret/media?u=${encodeURIComponent(`http://abs.local${path}?token=tok-1`)}`;
    await expect(source?.resolveTracks?.('abs://srv1/item1')).resolves.toMatchObject([
      { url: proxied('/api/items/item1/file/1') },
      { url: proxied('/api/items/item1/file/2') },
    ]);
    mediaProxy.getMediaProxyBase.mockResolvedValue(null);
    useABSServerStore.setState({ servers: [] });
  });

  test('a streamed pairing whose server was removed cannot load audio', async () => {
    useABSServerStore.setState({ servers: [] });
    const controller = new TTSController({} as AppService, makePairedView());
    controller.pairedAudiobook = ABS_PAIRED_AUDIOBOOK;
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');

    await controller.init();

    const source = attachSource.mock.calls.at(-1)?.[0];
    await expect(source?.resolveTracks?.('abs://srv1/item1')).resolves.toBeNull();
    await expect(source?.loadBlob('abs://srv1/item1')).rejects.toThrow(/server not found/i);
  });

  test('starts paired narration at the current text position without drawing a chapter highlight', async () => {
    const view = makePairedView();
    const appService = {
      openFile: vi.fn(async () => new File(['audio'], 'chapter.mp3')),
      resolveFilePath: vi.fn(async () => '/books/chapter.mp3'),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = PAIRED_AUDIOBOOK;
    await controller.init();
    await controller.initViewTTS(0);

    const doc = view.tts!.doc;
    const text = doc.querySelector('p')!.firstChild as Text;
    const page = doc.createRange();
    page.setStart(text, 2);
    page.setEnd(text, text.length);
    const setStart = vi.spyOn(controller.ttsMediaOverlayClient, 'setNextChunkPosition');
    const overlayer = { remove: vi.fn(), add: vi.fn() };
    (
      view.renderer as unknown as { getContents: () => unknown[]; primaryIndex: number }
    ).getContents = () => [{ doc, index: 1, overlayer }];
    (view.renderer as unknown as { primaryIndex: number }).primaryIndex = 1;
    view.getCFI = vi.fn((_index: number, range?: Range) => `cfi:${range?.toString() ?? ''}`);

    expect(controller.startFromRange(page)).toContain('<mark name="0"/>');
    expect(setStart).toHaveBeenCalledOnce();
    expect(setStart.mock.calls[0]![0]).toBeGreaterThan(0);

    const location = vi.fn();
    controller.addEventListener('tts-highlight-mark', location);
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Chapter', language: 'en' });

    expect(overlayer.add).not.toHaveBeenCalled();
    expect((location.mock.calls[0]![0] as CustomEvent).detail.cfi).not.toContain('Chapter 1Text.');
    vi.spyOn(controller.ttsMediaOverlayClient, 'getChunkProgress').mockReturnValue(0.75);
    expect(controller.getCurrentPlaybackCfi()).toMatch(/^cfi:.$/);
    expect(controller.isSoundingSentenceOnScreen()).toBe(false);
  });

  test('gives page-follow the whole chapter range, not the one-character reading position', async () => {
    const view = makePairedView();
    const appService = {
      openFile: vi.fn(async () => new File(['audio'], 'chapter.mp3')),
      resolveFilePath: vi.fn(async () => '/books/chapter.mp3'),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = PAIRED_AUDIOBOOK;
    await controller.init();
    await controller.initViewTTS(0);

    const doc = view.tts!.doc;
    (
      view.renderer as unknown as { getContents: () => unknown[]; primaryIndex: number }
    ).getContents = () => [{ doc, index: 1, overlayer: { remove: vi.fn(), add: vi.fn() } }];
    (view.renderer as unknown as { primaryIndex: number }).primaryIndex = 1;
    view.getCFI = vi.fn((_index: number, range?: Range) => `cfi:${range?.toString() ?? ''}`);

    const marks: CustomEvent[] = [];
    controller.addEventListener('tts-highlight-mark', (e) => marks.push(e as CustomEvent));
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Chapter', language: 'en' });

    const detail = marks[0]!.detail as { cfi: string; sentenceCfi?: string; range?: Range };
    // The reading dot is one character; a chapter-only pairing has no finer
    // text timing.
    expect(detail.cfi).toMatch(/^cfi:.$/);
    // Page-follow needs the whole chapter's extent to know where the page cuts
    // it off, so the mark carries that separately.
    expect(detail.sentenceCfi).toContain('Chapter 1Text.');
    expect(detail.sentenceCfi).not.toBe(detail.cfi);
    // Reading speed counts the words of the same extent.
    expect(detail.range?.toString()).toContain('Chapter 1Text.');
  });

  test('keeps paired-audiobook scrubber preview and seek aligned with the audio offset', async () => {
    const view = makePairedView();
    const appService = {
      openFile: vi.fn(async () => new File(['audio'], 'chapter.mp3')),
      resolveFilePath: vi.fn(async () => '/books/chapter.mp3'),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = PAIRED_AUDIOBOOK;
    view.getCFI = vi.fn((_index: number, range?: Range) => `cfi:${range?.toString() ?? ''}`);
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Chapter 1', language: 'en' });

    const locations: { cfi: string; preview?: boolean }[] = [];
    controller.addEventListener('tts-highlight-mark', (event) => {
      locations.push((event as CustomEvent<{ cfi: string; preview?: boolean }>).detail);
    });
    controller.previewSeekTime(15);

    const seekWithin = vi
      .spyOn(controller.ttsMediaOverlayClient, 'seekToChunkPosition')
      .mockResolvedValue(true);
    await controller.seekToTime(20);

    expect(locations).toHaveLength(2);
    expect(locations[0]!.preview).toBe(true);
    expect(locations[0]!.cfi).toMatch(/^cfi:.$/);
    expect(locations[1]!.preview).toBeUndefined();
    expect(locations[1]!.cfi).toMatch(/^cfi:.$/);
    expect(seekWithin).toHaveBeenCalledWith(20);
  });

  test('the narrator leads the voice list, and only for narrated books', async () => {
    const narrated = new TTSController(null, makeView([true]));
    await narrated.init();
    const groups = await narrated.getVoices('en');
    expect(groups[0]!.voices[0]).toMatchObject({ id: MEDIA_OVERLAY_VOICE_ID, name: 'Jane Reader' });

    const plain = new TTSController(null, makeView([false]));
    await plain.init();
    const plainGroups = await plain.getVoices('en');
    expect(plainGroups.some((g) => g.voices.some((v) => v.id === MEDIA_OVERLAY_VOICE_ID))).toBe(
      false,
    );
  });

  test('picking a synthetic voice leaves narration, and picking the narrator returns to it', async () => {
    const controller = new TTSController(null, makeView([true]));
    await controller.init();
    await controller.initViewTTS(0);
    expect(controller.narrationActive).toBe(true);

    const invalidate = vi.spyOn(controller.ttsMediaOverlayClient, 'invalidatePlayback');

    await controller.setVoice('edge-tts', 'en');
    expect(controller.narrationActive).toBe(false);
    expect(controller.useNarration).toBe(false);
    expect(invalidate).toHaveBeenCalled();

    invalidate.mockClear();
    await controller.setVoice(MEDIA_OVERLAY_VOICE_ID, 'en');
    expect(controller.narrationActive).toBe(true);
    expect(controller.useNarration).toBe(true);
    // Returning must invalidate again: Edge may have aborted the shared player.
    expect(invalidate).toHaveBeenCalled();
  });
});

describe('paired audiobook transport', () => {
  const appService = {
    openFile: vi.fn(async () => new File(['audio'], 'book.m4b')),
    resolveFilePath: vi.fn(async () => '/books/book.m4b'),
  } as unknown as AppService;

  const startPaired = async () => {
    const view = makeSubChapterView();
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = SUB_CHAPTER_AUDIOBOOK;
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'Chapter 1', language: 'en' });
    // Installed after setup so only the transport's own page turns count.
    controller.onSectionChange = vi.fn();
    const client = controller.ttsMediaOverlayClient;
    const position = vi.spyOn(client, 'getChunkPosition').mockReturnValue(0);
    const seekWithin = vi.spyOn(client, 'seekToChunkPosition').mockResolvedValue(true);
    const startAt = vi.spyOn(client, 'setNextChunkPosition');
    return { controller, position, seekWithin, startAt };
  };

  test('only a chapter-timed recording drives the transport by audio', async () => {
    const paired = new TTSController(appService, makeSubChapterView());
    paired.pairedAudiobook = SUB_CHAPTER_AUDIOBOOK;
    await paired.init();
    expect(paired.usesAudioTransport()).toBe(true);
    expect(paired.supportsNarrationTimeSkip()).toBe(false);

    const overlays = new TTSController(null, makeView([true]));
    await overlays.init();
    expect(overlays.usesAudioTransport()).toBe(false);
    expect(overlays.supportsNarrationTimeSkip()).toBe(true);

    const synthesized = new TTSController(null, makeView([false]));
    await synthesized.init();
    expect(synthesized.usesAudioTransport()).toBe(false);
    expect(synthesized.supportsNarrationTimeSkip()).toBe(false);
  });

  test('the small step skips 30s forward and 15s back through the recording, whatever the rate', async () => {
    const { controller, position, seekWithin } = await startPaired();

    await controller.forward(true);
    expect(seekWithin).toHaveBeenLastCalledWith(30);

    position.mockReturnValue(25);
    await controller.backward(true);
    expect(seekWithin).toHaveBeenLastCalledWith(10);

    // The timeline counts seconds at the rate; the skip is recording time.
    await controller.setRate(2);
    position.mockReturnValue(10);
    await controller.forward(true);
    expect(seekWithin).toHaveBeenLastCalledWith(40);

    position.mockReturnValue(4);
    await controller.backward(true);
    expect(seekWithin).toHaveBeenLastCalledWith(0);
    expect(controller.onSectionChange).not.toHaveBeenCalled();
  });

  test('the large step walks the audiobook chapters, turning the page only into a mapped one', async () => {
    const { controller, position, seekWithin, startAt } = await startPaired();
    const stop = vi.spyOn(controller.ttsMediaOverlayClient, 'stop');

    // Chapter 1 -> One.1: the same recording span, so no restart and no page turn.
    await controller.forward();
    expect(seekWithin).toHaveBeenLastCalledWith(30);
    expect(stop).not.toHaveBeenCalled();
    expect(controller.onSectionChange).not.toHaveBeenCalled();

    // One.1 -> Two: a mapped chapter in the next section.
    position.mockReturnValue(30);
    await controller.forward();
    expect(controller.onSectionChange).toHaveBeenLastCalledWith(2);
    expect(startAt).toHaveBeenLastCalledWith(0);

    // Two, five seconds in: backward restarts it.
    position.mockReturnValue(5);
    await controller.backward();
    expect(seekWithin).toHaveBeenLastCalledWith(0);

    // Two, at its start: backward returns to One.1, inside Chapter 1's section.
    position.mockReturnValue(0);
    await controller.backward();
    expect(controller.onSectionChange).toHaveBeenLastCalledWith(1);
    expect(startAt).toHaveBeenLastCalledWith(30);
  });

  test('auto-advance still moves by narration block', async () => {
    const { controller, seekWithin } = await startPaired();

    await controller.forward(false, true);

    expect(seekWithin).not.toHaveBeenCalled();
    expect(controller.onSectionChange).toHaveBeenLastCalledWith(2);
  });

  test('backward chapter skip within the first 3s of chapter 1 restarts at 0:00', async () => {
    const { controller, position, seekWithin } = await startPaired();

    position.mockReturnValue(2);
    await controller.backward();

    expect(seekWithin).toHaveBeenLastCalledWith(0);
    expect(controller.onSectionChange).not.toHaveBeenCalled();
  });

  test('time-based backward skip past section start steps into the previous narrated section', async () => {
    const { controller, position, startAt } = await startPaired();

    // Move to section 2 (Two), 5s in, then skip back 15s -> section 1 (duration 45s) at 45 - 10 = 35s.
    position.mockReturnValue(30);
    await controller.forward();
    expect(controller.getSectionIndex()).toBe(2);

    position.mockReturnValue(5);
    await controller.backward(true);

    expect(controller.getSectionIndex()).toBe(1);
    expect(controller.onSectionChange).toHaveBeenLastCalledWith(1);
    expect(startAt).toHaveBeenLastCalledWith(35);
  });

  test('suspend preserves the paused playback position instead of snapping back to 0:00', async () => {
    const { controller, position, startAt } = await startPaired();
    controller.state = 'playing';
    position.mockReturnValue(22);

    await controller.suspend();

    expect(controller.state).toBe('stop-paused');
    expect(startAt).toHaveBeenLastCalledWith(22);
    position.mockRestore();
    expect(controller.getPlaybackInfo()?.position).toBe(22);
    expect(controller.getPlaybackInfo()?.exact).toBe(true);
  });

  test.each([
    'start',
    'resume',
    'pause',
  ] as const)('is no longer suspended after %s', async (go) => {
    const { controller } = await startPaired();
    controller.state = 'playing';
    await controller.suspend();
    expect(controller.suspension).not.toBeNull();
    await controller[go]();
    expect(controller.suspension).toBeNull();
  });

  test('knows a later preview from the one that stopped it', async () => {
    const { controller } = await startPaired();
    controller.state = 'paused';
    await controller.suspend();
    expect(controller.suspension, 'paused by the reader').toBeNull();
    controller.state = 'playing';
    await controller.suspend();
    const first = controller.suspension;
    await controller.suspend();
    expect(controller.suspension).not.toBeNull();
    expect(controller.suspension).not.toBe(first);
  });

  test('clears Hide Text Ahead mask when text highlighting is inactive in paired audiobook mode', async () => {
    const view = makeSubChapterView();
    const remove = vi.fn();
    const doc = await view.book.sections[1]!.createDocument!();
    view.renderer.getContents = () =>
      [{ index: 1, doc, overlayer: { add: vi.fn(), remove } }] as never;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = SUB_CHAPTER_AUDIOBOOK;
    await controller.init();
    await controller.initViewTTS(1);

    remove.mockClear();
    controller.setHideTextAhead(true);
    expect(remove).toHaveBeenCalledWith('ahead-mask');
  });

  test('a paired audiobook does not hide the chapter it moves into', async () => {
    const view = makeSubChapterView();
    const docs = await Promise.all(view.book.sections.map((s) => s.createDocument!()));
    const add = vi.fn();
    view.renderer.getContents = () =>
      docs.map((doc, index) => ({ doc, index, overlayer: { add, remove: vi.fn() } })) as never;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = SUB_CHAPTER_AUDIOBOOK;
    await controller.init();
    await controller.initViewTTS(1);
    controller.setHideTextAhead(true);

    // The recording plays on into the next chapter by itself.
    await controller.forward(false, true);
    await controller.forward(false, true);

    expect(controller.getSectionIndex()).toBe(2);
    expect(add.mock.calls.map(([key]) => key)).not.toContain('ahead-mask');
  });
});

describe('Media Overlays edge cases (#9381)', () => {
  test('startFromRange re-anchors a range from another document copy of the same section', async () => {
    const view = makeView([true]);
    const liveDoc = await view.book.sections[0]!.createDocument!();
    view.renderer.getContents = () => [{ index: 0, doc: liveDoc }] as never;
    const controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);

    // Build a detached document copy of the same section and create a range at the second par (#s2).
    const detachedDoc = new DOMParser().parseFromString(
      '<p id="s1">First narrated sentence.</p><p id="s2">Second narrated sentence.</p>',
      'text/html',
    );
    const secondText = detachedDoc.getElementById('s2')!.firstChild!;
    const detachedRange = detachedDoc.createRange();
    detachedRange.setStart(secondText, 0);
    detachedRange.setEnd(secondText, 1);

    const liveSecondText = liveDoc.getElementById('s2')!.firstChild!;
    const liveSecondRange = liveDoc.createRange();
    liveSecondRange.setStart(liveSecondText, 0);
    liveSecondRange.setEnd(liveSecondText, 1);

    view.getCFI = vi.fn(() => 'epubcfi(/6/2!/4/2[s2]/1:0)');
    view.resolveCFI = vi.fn(() => ({
      index: 0,
      anchor: (d: Document) => (d === liveDoc ? liveSecondRange.cloneRange() : null),
    })) as never;

    const ssml = controller.startFromRange(detachedRange);
    expect(ssml).toContain('name="1"');
    expect(ssml).not.toContain('name="0"');
  });

  test.each([
    'Second narrated sentence.',
    '♪',
  ])('attachView keeps the active narration mark (%s) when CFI re-anchoring fails', async (text) => {
    const html = `<p id="s1">First narrated sentence.</p><p id="s2">${text}</p>`;
    const view1 = makeView([true], [makeDoc(html)]);
    const controller = new TTSController(null, view1);
    await controller.init();
    await controller.initViewTTS(0);
    controller.dispatchSpeakMark({
      offset: 0,
      name: '1',
      text,
      language: 'en',
    });
    controller.detachView();

    const view2 = makeView([true], [makeDoc(html)]);
    view2.resolveCFI = vi.fn(() => ({ index: 0, anchor: () => null })) as never;
    await controller.attachView(view2, { bookKey: 'b1' });

    const resumed = view2.tts?.resume();
    expect(resumed).toContain('name="1"');
    expect(resumed).not.toContain('name="0"');
  });

  test('attachView keeps the place of a paused voice change, not the mark of the voice before it', async () => {
    const doc = makeDoc();
    const controller = new TTSController(null, makeView([true], [doc]));
    controller.useNarration = false;
    await controller.init();
    await controller.initViewTTS(0);
    // The synthesized voice counts its marks within a paragraph: its second
    // sentence is here in the narrator's first.
    const reading = doc.createRange();
    reading.selectNodeContents(doc.querySelector('#s1')!);
    const synthesized = controller.view.tts!;
    vi.mocked(synthesized.setMark).mockReturnValue(reading);
    vi.mocked(synthesized.getLastRange).mockReturnValue(reading);
    controller.dispatchSpeakMark({ offset: 0, name: '1', text: 'narrated', language: 'en' });
    await controller.setVoice(MEDIA_OVERLAY_VOICE_ID, 'en');
    expect(controller.view.tts!.resume()).toContain('name="0"');
    controller.detachView();

    const reopened = makeView([true]);
    await controller.attachView(reopened, { bookKey: 'b1' });

    expect(reopened.tts!.resume()).toContain('name="0"');
  });

  test('clears Hide Text Ahead mask when transitioning across an unnarrated section', async () => {
    const view = makeView([true, false, true]);
    const remove = vi.fn();
    const doc0 = await view.book.sections[0]!.createDocument!();
    view.renderer.getContents = () =>
      [{ index: 0, doc: doc0, overlayer: { add: vi.fn(), remove } }] as never;

    const controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    controller.view.tts!.start();
    controller.setHideTextAhead(true);
    remove.mockClear();

    // Stepping past both blocks in section 0 skips unnarrated section 1 and enters section 2.
    await controller.forward();
    await controller.forward();

    expect(controller.getSectionIndex()).toBe(2);
    expect(remove).toHaveBeenCalledWith('ahead-mask');
  });

  test('attachView does not apply a previous section mark to an unmarked new section', async () => {
    const view1 = makeView([true, true]);
    const controller = new TTSController(null, view1);
    await controller.init();
    await controller.initViewTTS(0);
    controller.dispatchSpeakMark({
      offset: 0,
      name: '1',
      text: 'Second narrated sentence.',
      language: 'en',
    });
    // Simulate an unmarked section source (e.g. after End of Chapter initialized a fresh section)
    // while #lastSetMark still holds the previous section's mark name.
    vi.spyOn(view1.tts!, 'getLastRange').mockReturnValue(undefined);
    controller.detachView();

    const view2 = makeView([true, true]);
    view2.resolveCFI = vi.fn(() => ({ index: 0, anchor: () => null })) as never;
    await controller.attachView(view2, { bookKey: 'b1' });

    expect(view2.tts?.getLastRange()).toBeUndefined();
    expect(view2.tts?.start()).toContain('name="0"');
  });

  test.each([
    ['still on screen', 1],
    ['no longer on screen', 0],
  ])('starts at the top of the narrated section when asked to read from front matter %s', async (where, rangeSection) => {
    const front = makeDoc('<p>Title</p><p id="publisher">Publisher line.</p>');
    const view = makeView([false, true], [front, makeDoc()]);
    const controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    expect(controller.getSectionIndex()).toBe(1);

    // The range's path exists in the narrated section too.
    if (where === 'still on screen') {
      view.renderer.getContents = () => [{ index: 0, doc: front }] as never;
    }
    const range = front.createRange();
    range.selectNodeContents(front.getElementById('publisher')!);
    view.resolveCFI = vi.fn(() => ({
      index: 1,
      anchor: (doc: Document) => {
        const second = doc.createRange();
        second.selectNodeContents(doc.body.children[1]!);
        return second;
      },
    })) as never;

    expect(controller.startFromRange(range, rangeSection)).toContain('name="0"');
  });

  test('the next section stays hidden while it opens', async () => {
    const docs = [makeDoc(), makeDoc()];
    const removed: string[] = [];
    const contents = docs.map((doc, index) => ({
      doc,
      index,
      overlayer: { add: vi.fn(), remove: (key: string) => removed.push(`${index}:${key}`) },
    }));
    const view = makeView([true, true], docs);
    view.renderer.getContents = () => contents as never;
    const controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    controller.setHideTextAhead(true);
    controller.dispatchSpeakMark({ offset: 0, name: '1', text: 'Second', language: 'en' });

    removed.length = 0;
    let removedOnEntry: string[] = [];
    controller.onSectionChange = async () => {
      removedOnEntry = [...removed];
    };
    await controller.forward();
    await controller.forward();

    expect(controller.getSectionIndex()).toBe(1);
    expect(removedOnEntry).toContain('0:ahead-mask');
    expect(removedOnEntry).not.toContain('1:ahead-mask');
  });

  describe('controls used while a backward skip loads the previous section', () => {
    // Playing 1 s into section 1, then back 5 s: section 0 lasts 7 s, so the
    // skip lands on its 3 s mark once its document has loaded.
    const skipBack = async () => {
      const starts: number[] = [];
      const audio = Object.assign(new EventTarget(), {
        currentTime: 0,
        paused: true,
        play: async () => {
          starts.push(audio.currentTime);
          audio.paused = false;
        },
        pause: () => {
          audio.paused = true;
        },
      });
      vi.stubGlobal('Audio', function () {
        return audio;
      });
      const view = makeView([true, true]);
      const createDocument = view.book.sections[0]!.createDocument!;
      let load!: () => void;
      const loaded = new Promise<void>((resolve) => (load = resolve));
      view.book.sections[0]!.createDocument = async () => {
        await loaded;
        return createDocument();
      };
      const controller = new TTSController(null, view);
      await controller.init();
      await controller.initViewTTS(1);
      await controller.start();
      await vi.waitFor(() => expect(starts).toEqual([0]));
      audio.currentTime = 1;
      const skip = controller.seekBy(-5);
      await vi.waitFor(() => expect(controller.getSectionIndex()).toBe(0));
      const finish = async () => {
        load();
        await skip;
        await new Promise((resolve) => setTimeout(resolve, 20));
      };
      return { controller, audio, starts, finish };
    };

    test('none: plays on from the landing point', async () => {
      const { controller, starts, finish } = await skipBack();
      await finish();
      expect(starts).toEqual([0, 3]);
      expect(controller.state).toBe('playing');
      await controller.shutdown();
    });

    test('Pause: holds at the landing point, and Play reads on from there', async () => {
      const { controller, audio, starts, finish } = await skipBack();
      await controller.pause();
      await finish();
      expect(controller.state).toBe('backward-paused');
      expect(audio.paused).toBe(true);
      expect(controller.getPlaybackInfo()?.position).toBe(3);

      await controller.start();
      await vi.waitFor(() => expect(starts).toEqual([0, 3]));
      await controller.shutdown();
    });

    test.each(['stop', 'shutdown'] as const)('%s: stays silent', async (end) => {
      const { controller, audio, starts, finish } = await skipBack();
      await controller[end]();
      await finish();
      expect(starts).toEqual([0]);
      expect(audio.paused).toBe(true);
      expect(controller.state).toBe('stopped');
    });
  });

  test('pausing after a sentence keeps the time the recording stopped at', async () => {
    const audio = Object.assign(new EventTarget(), {
      currentTime: 0,
      paused: true,
      play: async () => {
        audio.paused = false;
      },
      pause: () => {
        audio.paused = true;
      },
    });
    vi.stubGlobal('Audio', function () {
      return audio;
    });
    const controller = new TTSController(null, makeView([true]));
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();
    await controller.start();
    await vi.waitFor(() => expect(audio.paused).toBe(false));

    controller.pauseAfterSentence = true;
    audio.currentTime = 3.4;
    audio.dispatchEvent(new Event('timeupdate'));
    await vi.waitFor(() => expect(controller.state).toBe('forward-paused'));

    expect(controller.getPlaybackInfo()?.position).toBeCloseTo(3.4, 5);
    await controller.shutdown();
  });

  test('a backward skip with a synthesized voice does not end on a cover without text', async () => {
    vi.mocked(getSentences).mockImplementation(function* (doc: Document) {
      for (const [index, p] of [...doc.querySelectorAll('p')].entries()) {
        const range = doc.createRange();
        range.selectNodeContents(p);
        yield { index, blockIndex: index, range } as never;
      }
    } as never);
    const view = makeView([false, true, true]);
    view.book.sections[0]!.createDocument = async () =>
      new DOMParser().parseFromString('<img src="cover.jpg"/>', 'text/html');
    const controller = new TTSController(null, view);
    await controller.init();
    controller.ttsClient = controller.ttsEdgeClient;
    await controller.initViewTTS(2);
    await controller.ensureTimeline();
    expect(controller.narrationActive).toBe(false);
    vi.spyOn(controller, 'getPlaybackInfo').mockReturnValueOnce({
      position: 1,
      duration: 7,
      measuredFraction: 1,
    });

    await controller.seekBy(-600);

    expect(controller.getSectionIndex()).toBe(1);
    expect(controller.getPlaybackInfo()?.position).toBe(0);
    await controller.shutdown();
    vi.mocked(getSentences).mockImplementation(function* () {});
  });

  test('seekBy restores the last usable section when a later backward hop fails', async () => {
    const view = makeView([true, true, true]);
    // Make section 0 advertise a media overlay whose document fails to resolve any pars.
    view.book.sections[0]!.createDocument = async () =>
      new DOMParser().parseFromString('<p id="other">No matching overlay ids.</p>', 'text/html');
    const controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(2);
    await controller.ensureTimeline();
    controller.dispatchSpeakMark({ offset: 0, name: '1', text: 'Second', language: 'en' });
    vi.spyOn(controller, 'getPlaybackInfo').mockReturnValueOnce({
      position: 5,
      duration: 7,
      measuredFraction: 1,
    });

    // Skip back 15s from section 2 (5s): hop 1 lands in section 1 (duration 7s -> remaining -3s),
    // hop 2 tries section 0 and fails. Controller must restore section 1 (not leave index at 0).
    await controller.seekBy(-15);

    expect(controller.getSectionIndex()).toBe(1);
    expect(controller.getPlaybackInfo()?.position).toBe(0);
  });
});

describe('narration mark source and timeline', () => {
  test('the section is driven by SMIL pars, with the recording as the clock', async () => {
    const controller = new TTSController(null, makeView([true]));
    await controller.init();
    await controller.initViewTTS(0);

    // Marks are par ordinals, so the SSML comes from the overlay, not foliate.
    expect(controller.view.tts!.start()).toContain('<mark name="0"/>');
    expect(controller.supportsPlaybackInfo()).toBe(true);
  });

  test('the timeline uses the recording exact durations, needing no estimates', async () => {
    const controller = new TTSController(null, makeView([true]));
    await controller.init();
    await controller.initViewTTS(0);

    const timeline = await controller.ensureTimeline();
    expect(timeline).not.toBeNull();
    expect(timeline!.length).toBe(2);
    // 3s + 4s of narration, reported as fully measured.
    expect(timeline!.getDuration()).toBeCloseTo(7, 5);
    expect(timeline!.getMeasuredFraction()).toBeCloseTo(1, 5);
  });

  test('seeks inside the active narration clip instead of restarting it', async () => {
    const controller = new TTSController(null, makeView([true]));
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'First', language: 'en' });
    const seekWithin = vi
      .spyOn(controller.ttsMediaOverlayClient, 'seekToChunkPosition')
      .mockResolvedValue(true);
    const stop = vi.spyOn(controller.ttsMediaOverlayClient, 'stop');

    await controller.seekToTime(2);

    expect(seekWithin).toHaveBeenCalledWith(2);
    expect(stop).not.toHaveBeenCalled();
  });

  test('relative one-second jumps seek within the active EPUB narration clip', async () => {
    const controller = new TTSController(null, makeView([true]));
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'First', language: 'en' });
    vi.spyOn(controller, 'getPlaybackInfo').mockReturnValue({
      position: 1.5,
      duration: 7,
      measuredFraction: 1,
    });
    const seekWithin = vi
      .spyOn(controller.ttsMediaOverlayClient, 'seekToChunkPosition')
      .mockResolvedValue(true);

    await controller.seekBy(1);
    await controller.seekBy(-1);
    expect(seekWithin.mock.calls).toEqual([[2.5], [0.5]]);
  });

  test('a relative skip across EPUB narration clips keeps the offset in the next clip', async () => {
    const controller = new TTSController(null, makeView([true]));
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();
    controller.dispatchSpeakMark({ offset: 0, name: '0', text: 'First', language: 'en' });
    const client = controller.ttsMediaOverlayClient;
    vi.spyOn(client, 'getChunkPosition').mockReturnValueOnce(1.5);
    const setStart = vi.spyOn(client, 'setNextChunkPosition');

    await controller.seekBy(2);
    expect(setStart).toHaveBeenCalledExactlyOnceWith(0.5);
    expect(controller.getPlaybackInfo()?.position).toBe(3.5);

    await controller.seekBy(1);
    expect(setStart).toHaveBeenLastCalledWith(1.5);
    expect(controller.getPlaybackInfo()?.position).toBe(4.5);
  });

  test.each([
    'playing',
    'paused',
    'paused then speed changed',
    'paused then reader reopened',
  ])('starts the audio clock at the exact skip offset (%s)', async (scenario) => {
    const paused = scenario !== 'playing';
    const starts: number[] = [];
    const audio = Object.assign(new EventTarget(), {
      currentTime: 0,
      paused: true,
      play: async () => {
        starts.push(audio.currentTime);
        audio.paused = false;
      },
      pause: () => {
        audio.paused = true;
      },
    });
    vi.stubGlobal('Audio', function () {
      return audio;
    });
    const previousCreateObjectURL = URL.createObjectURL;
    const previousRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:narration';
    URL.revokeObjectURL = () => {};
    const controller = new TTSController(null, makeView([true]));
    try {
      await controller.init();
      await controller.initViewTTS(0);
      await controller.start();
      await vi.waitFor(() => expect(starts).toEqual([0]));
      audio.currentTime = 1.5;
      if (paused) await controller.pause();

      await controller.seekBy(2);
      if (paused) {
        expect(starts).toEqual([0]);
        if (scenario === 'paused then speed changed') await controller.setRate(2);
        if (scenario === 'paused then reader reopened') {
          controller.detachView();
          const doc = makeDoc();
          const nextView = makeView([true], [doc]);
          vi.mocked(nextView.resolveCFI).mockReturnValue({
            index: 0,
            anchor: () => {
              const second = doc.createRange();
              second.selectNodeContents(doc.querySelector('#s2')!);
              return second;
            },
          });
          await controller.attachView(nextView, { bookKey: 'reopened' });
        }
        await controller.start();
      }
      await vi.waitFor(() => expect(starts).toEqual([0, 3.5]));

      await controller.seekBy(-2);
      await vi.waitFor(() => expect(starts).toEqual([0, 3.5, 1.5]));
    } finally {
      await controller.stop();
      await controller.ttsMediaOverlayClient.shutdown();
      vi.unstubAllGlobals();
      URL.createObjectURL = previousCreateObjectURL;
      URL.revokeObjectURL = previousRevokeObjectURL;
    }
  });

  test('quick repeated skips each move the narration by their interval', async () => {
    const starts: number[] = [];
    const audio = Object.assign(new EventTarget(), {
      currentTime: 0,
      paused: true,
      play: async () => {
        starts.push(audio.currentTime);
        audio.paused = false;
      },
      pause: () => {
        audio.paused = true;
      },
    });
    vi.stubGlobal('Audio', function () {
      return audio;
    });
    const previousCreateObjectURL = URL.createObjectURL;
    const previousRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:narration';
    URL.revokeObjectURL = () => {};
    const controller = new TTSController(null, makeView([true]));
    try {
      await controller.init();
      await controller.initViewTTS(0);
      await controller.start();
      await vi.waitFor(() => expect(starts).toEqual([0]));
      audio.currentTime = 0.5;

      // Two taps before the first seek has landed: the second starts from
      // where the first one went, not from the old position.
      await Promise.all([controller.seekBy(2), controller.seekBy(2)]);
      await vi.waitFor(() => expect(starts.at(-1)).toBe(4.5));
      expect(controller.getPlaybackInfo()?.position).toBe(4.5);
    } finally {
      await controller.stop();
      await controller.ttsMediaOverlayClient.shutdown();
      vi.unstubAllGlobals();
      URL.createObjectURL = previousCreateObjectURL;
      URL.revokeObjectURL = previousRevokeObjectURL;
    }
  });

  test('offers the next section to the client on every preload, loading it once', async () => {
    // The client takes it only once this section's last audio file plays, so
    // an offer made earlier in the section must be repeated (#7193).
    const controller = new TTSController(null, makeView([true, true]));
    await controller.init();
    await controller.initViewTTS(0);
    const client = controller.ttsMediaOverlayClient;
    const capabilities = client.getCapabilities();
    vi.spyOn(client, 'getCapabilities').mockReturnValue({ ...capabilities, preloadsAudio: true });
    const preloadSection = vi.spyOn(client, 'preloadSection').mockResolvedValue();

    await controller.preloadNextSSML();
    await controller.preloadNextSSML();

    expect(preloadSection).toHaveBeenCalledTimes(2);
    expect(preloadSection.mock.calls[1]![0]).toBe(preloadSection.mock.calls[0]![0]);
  });

  test('does not offer the next section when reading stops at the end of the chapter', async () => {
    const controller = new TTSController(null, makeView([true, true]));
    await controller.init();
    await controller.initViewTTS(0);
    const client = controller.ttsMediaOverlayClient;
    const capabilities = client.getCapabilities();
    vi.spyOn(client, 'getCapabilities').mockReturnValue({ ...capabilities, preloadsAudio: true });
    const preloadSection = vi.spyOn(client, 'preloadSection').mockResolvedValue();
    controller.stopAtChapterEnd = true;

    await controller.preloadNextSSML();

    expect(preloadSection).not.toHaveBeenCalled();
  });

  test('takes the next section back when told to stop at the end of the chapter', async () => {
    const controller = new TTSController(null, makeView([true, true]));
    await controller.init();
    await controller.initViewTTS(0);
    const client = controller.ttsMediaOverlayClient;
    const capabilities = client.getCapabilities();
    vi.spyOn(client, 'getCapabilities').mockReturnValue({ ...capabilities, preloadsAudio: true });
    const withdrawSection = vi.spyOn(client, 'withdrawSection').mockResolvedValue();
    let queued!: () => void;
    vi.spyOn(client, 'preloadSection').mockReturnValue(new Promise((res) => (queued = res)));

    const preload = controller.preloadNextSSML();
    await vi.waitFor(() => expect(client.preloadSection).toHaveBeenCalledOnce());
    controller.stopAtChapterEnd = true;
    expect(withdrawSection).toHaveBeenCalledTimes(1);
    // The offer was still on its way: the file is queued only now.
    queued();
    await preload;
    expect(withdrawSection).toHaveBeenCalledTimes(2);
  });

  test('offers the next section again when no longer told to stop at the end of the chapter', async () => {
    const controller = new TTSController(null, makeView([true, true]));
    await controller.init();
    await controller.initViewTTS(0);
    const client = controller.ttsMediaOverlayClient;
    const capabilities = client.getCapabilities();
    vi.spyOn(client, 'getCapabilities').mockReturnValue({ ...capabilities, preloadsAudio: true });
    vi.spyOn(client, 'withdrawSection').mockResolvedValue();
    const preloadSection = vi.spyOn(client, 'preloadSection').mockResolvedValue();
    // The chapter's last paragraph: no other preload comes before its end.
    await controller.preloadNextSSML();
    controller.stopAtChapterEnd = true;
    preloadSection.mockClear();

    controller.stopAtChapterEnd = false;
    await new Promise((resolve) => setTimeout(resolve));

    expect(preloadSection).toHaveBeenCalledOnce();
  });

  test.each([
    ['still offers the next section', '', 1],
    ['does not offer the next section over a chunk to come', '<p data-foliate-chunk="1"></p>', 0],
  ])('%s after the reader is reopened on the same one', async (_, laterChunk, offers) => {
    const text = '<p id="s1">First narrated sentence.</p><p id="s2">Second narrated sentence.</p>';
    const controller = new TTSController(null, makeView([true, true]));
    await controller.init();
    await controller.initViewTTS(0);
    const client = controller.ttsMediaOverlayClient;
    const capabilities = client.getCapabilities();
    vi.spyOn(client, 'getCapabilities').mockReturnValue({ ...capabilities, preloadsAudio: true });
    const preloadSection = vi.spyOn(client, 'preloadSection').mockResolvedValue();
    await controller.preloadNextSSML();
    controller.detachView();
    const reopened = makeView([true, true], [makeDoc(text + laterChunk), makeDoc()]);
    await controller.attachView(reopened, { bookKey: 'reopened' });
    preloadSection.mockClear();

    controller.stopAtChapterEnd = false;
    await new Promise((resolve) => setTimeout(resolve));

    expect(preloadSection).toHaveBeenCalledTimes(offers);
  });

  test('does not offer a section already being read', async () => {
    const docs = [makeDoc(), makeDoc(), makeDoc()];
    const view = makeView([true, true, true], docs);
    const controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    const client = controller.ttsMediaOverlayClient;
    const capabilities = client.getCapabilities();
    vi.spyOn(client, 'getCapabilities').mockReturnValue({ ...capabilities, preloadsAudio: true });
    const preloadSection = vi.spyOn(client, 'preloadSection').mockResolvedValue();
    await controller.preloadNextSSML();
    expect(preloadSection).toHaveBeenCalledOnce();
    for (let i = 0; i < 5 && view.tts?.doc !== docs[1]; i++) await controller.forward();
    expect(view.tts?.doc).toBe(docs[1]);
    preloadSection.mockClear();

    controller.stopAtChapterEnd = false;
    await new Promise((resolve) => setTimeout(resolve));

    expect(preloadSection).not.toHaveBeenCalled();
  });

  test('offers the next narrated section, stepping over one without a recording', async () => {
    const view = makeView([true, false, true]);
    const controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    const client = controller.ttsMediaOverlayClient;
    const capabilities = client.getCapabilities();
    vi.spyOn(client, 'getCapabilities').mockReturnValue({ ...capabilities, preloadsAudio: true });
    const preloadSection = vi.spyOn(client, 'preloadSection').mockResolvedValue();

    await controller.preloadNextSSML();

    expect(preloadSection).toHaveBeenCalledOnce();
    expect(view.book.sections![2]!.createDocument).toHaveBeenCalled();
  });

  test('synthesis still uses foliate segmentation for the same book', async () => {
    const controller = new TTSController(null, makeView([true]));
    controller.useNarration = false;
    await controller.init();
    await controller.initViewTTS(0);

    expect(controller.view.tts!.start()).toBe('<speak>text-source</speak>');
  });
});

// A recording can be timed word by word. Its clips still drive playback and the
// page highlight, but the transcript and Highlight Current Sentence are about
// sentences (#8589).
describe('word-timed narration', () => {
  const WORDS = 'The fox ran home. Mr. Hale saw it.'.split(' ');

  beforeEach(async () => {
    const tts = await vi.importActual<typeof import('foliate-js/tts.js')>('foliate-js/tts.js');
    const walker = await vi.importActual<typeof import('foliate-js/text-walker.js')>(
      'foliate-js/text-walker.js',
    );
    vi.mocked(getSentences).mockImplementation(tts.getSentences);
    vi.mocked(textWalker).mockImplementation(walker.textWalker);
  });

  afterEach(() => {
    vi.mocked(getSentences).mockImplementation(function* () {});
    vi.mocked(textWalker).mockReset();
  });

  const spans = WORDS.map((word, i) => `<span id="w${i}">${word}</span>`);
  const makeController = async (html = `<p>${spans.join(' ')}</p>`, hideTranslation = false) => {
    const view = makeView([true], [makeDoc(html)]);
    view.book.loadText = vi.fn(
      async () =>
        `<smil xmlns="http://www.w3.org/ns/SMIL"><body>${WORDS.map((_, i) => par(`w${i}`, i, i + 1)).join('')}</body></smil>`,
    );
    const controller = new TTSController(null, view);
    controller.setSkipEmbeddedTranslation(hideTranslation);
    await controller.init();
    await controller.initViewTTS(0);
    return controller;
  };
  const speakWord = (controller: TTSController, index: number) =>
    controller.dispatchSpeakMark({
      offset: 0,
      name: String(index),
      text: WORDS[index]!,
      language: 'en',
    });

  test('the transcript lists sentences and follows the one being read', async () => {
    const controller = await makeController();
    // A recording has its own voices: nobody's part is read here.
    const fox = { id: 'f', name: 'fox', aliases: [], voices: {} };
    controller.getRoles = () => ({ enabled: true, characters: [fox] });

    const { lines, speakers } = (await controller.getLyrics())!;
    expect(lines).toEqual(['The fox ran home.', 'Mr. Hale saw it.']);
    expect(speakers).toBeUndefined();
    const active = WORDS.map((_, i) => {
      speakWord(controller, i);
      return controller.getCurrentLyricIndex();
    });
    expect(active).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
  });

  // The media notification's title. The controller announces a paragraph's first
  // mark, and a paused step, itself; those flashed the bare word.
  test('every announced mark carries its sentence', async () => {
    const controller = await makeController();
    const titles: string[] = [];
    controller.addEventListener('tts-speak-mark', (e) => {
      titles.push((e as CustomEvent<{ text: string }>).detail.text);
    });

    speakWord(controller, 0);
    speakWord(controller, 5);
    expect(titles).toEqual(['The fox ran home.', 'Mr. Hale saw it.']);

    titles.length = 0;
    controller.state = 'paused';
    await controller.backward(true);
    expect(titles.filter(Boolean)).toEqual(['Mr. Hale saw it.']);
  });

  test('a transcript line plays from its first word', async () => {
    const controller = await makeController();
    const from = vi.spyOn(controller.view.tts!, 'from');

    await controller.seekToLyric(1);

    expect((from.mock.calls[0]![0] as Range).toString()).toBe('Mr.');
  });

  test('Highlight Current Sentence saves the sentence, not the word', async () => {
    const controller = await makeController();
    speakWord(controller, 5);

    expect(controller.getSpokenSentence()?.text).toBe('Mr. Hale saw it.');
    const range = vi.mocked(controller.view.getCFI).mock.calls.at(-1)![1] as Range;
    expect(range.toString().trim()).toBe('Mr. Hale saw it.');
  });

  test('Highlight Current Sentence leaves a footnote number out', async () => {
    const controller = await makeController(
      `<p>${spans.slice(0, 4).join(' ')}<sup><a href="#n">1</a></sup> ${spans.slice(4).join(' ')}</p>`,
    );
    speakWord(controller, 1);

    expect(controller.getSpokenSentence()?.text).toBe('The fox ran home.');
  });

  test('a translation hidden in the book is not part of the sentence', async () => {
    const controller = await makeController(
      `<h1>${spans.slice(0, 3).join(' ')}<span class="immersive-translate-target-wrapper"> El zorro</span></h1><p>${spans.slice(3).join(' ')}</p>`,
      true,
    );

    expect((await controller.getLyrics())!.lines[0]).toBe('The fox ran');
  });

  test('the A-B span marks the transcript lines its clips are in', async () => {
    const controller = await makeController();
    await controller.ensureTimeline();
    // A CFI per word, so that A and B sort and resolve.
    vi.mocked(controller.view.getCFI).mockImplementation(
      (_index, range) => `epubcfi(/6/2!/4/${2 * WORDS.indexOf(range!.toString()) + 2})`,
    );
    vi.mocked(controller.view.resolveCFI).mockImplementation((cfi) => ({
      index: 0,
      anchor: (doc: Document) => {
        const range = doc.createRange();
        range.selectNodeContents(
          doc.getElementById(`w${Number(cfi.match(/(\d+)\)$/)![1]) / 2 - 1}`)!,
        );
        return range;
      },
    }));

    speakWord(controller, 5);
    controller.toggleLoopPoint();
    expect(controller.getLyricLoopRange()).toEqual({ start: 1, end: 1 });

    speakWord(controller, 2);
    controller.toggleLoopPoint();
    expect(controller.getLyricLoopRange()).toEqual({ start: 0, end: 1 });
  });

  test('the page highlight and the scrubber stay on the word', async () => {
    const controller = await makeController();
    const timeline = await controller.ensureTimeline();
    speakWord(controller, 5);

    expect(timeline!.length).toBe(WORDS.length);
    expect(controller.view.tts!.getLastRange()!.toString()).toBe('Hale');
    expect(controller.getPlaybackInfo()?.position).toBe(5);
  });
});

describe('unnarrated sections', () => {
  test('playback starts at the first narrated section, skipping front matter', async () => {
    const controller = new TTSController(null, makeView([false, false, true]));
    await controller.init();
    await controller.initViewTTS(0);

    expect(controller.view.tts!.start()).toContain('<mark name="0"/>');
    expect(controller.view.book.sections[2]!.createDocument).toHaveBeenCalled();
    expect(controller.view.book.sections[0]!.createDocument).not.toHaveBeenCalled();
  });

  test('a book with overlays everywhere but the target still finds nothing after it', async () => {
    const controller = new TTSController(null, makeView([true, false]));
    await controller.init();
    await controller.initViewTTS(1);

    // Nothing narrated at or after section 1: no source is built.
    expect(controller.view.tts).toBeNull();
  });

  test('a section whose SMIL yields nothing usable is treated as unnarrated', async () => {
    // Section 0 advertises an overlay but its pars point at absent ids.
    const docs = [makeDoc('<p id="other">Nothing the SMIL references.</p>'), makeDoc()];
    const view = makeView([true, true], docs);
    const controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);

    expect(controller.view.tts!.start()).toContain('<mark name="0"/>');
    expect(view.book.sections[1]!.createDocument).toHaveBeenCalled();
  });
});

describe('audio-stripped SMIL with BookOrbit and local paired audiobooks (#8658)', () => {
  const BOOKORBIT_SOURCE: PairedAudiobookBookOrbitSource = {
    kind: 'bookorbit',
    bookId: 8,
    tracks: [
      { index: 1, startOffset: 0, duration: 20, contentUrl: '/api/books/8/assets/1.m4b' },
      { index: 2, startOffset: 20, duration: 10, contentUrl: '/api/books/8/assets/2.m4b' },
    ],
  };

  const BOOKORBIT_PAIRED_AUDIOBOOK: PairedAudiobook = {
    version: 1,
    narrator: 'BookOrbit Narrator',
    files: [{ id: 'bookorbit', name: 'Book', path: 'bookorbit://8', duration: 30 }],
    chapters: [{ id: 'bookorbit:0', fileId: 'bookorbit', label: 'Chapter 1', start: 0, end: 30 }],
    mappings: [{ ebookChapterId: 'chapter.xhtml', audioChapterId: 'bookorbit:0' }],
    createdAt: 1,
    source: BOOKORBIT_SOURCE,
  };

  const makeStrippedPairedView = () => {
    const view = makePairedView();
    const smilDoc = makeDoc();
    view.book.sections[1]!.createDocument = vi.fn().mockResolvedValue(smilDoc);
    view.book.sections[1]!.mediaOverlay = { href: 'OEBPS/ch.smil', id: 'smil1' };
    Object.assign(view.book, {
      loadText: vi.fn(async () => SMIL),
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(4)])),
      getSize: vi.fn(() => 0),
    });
    return view;
  };

  test('prefers SMIL overlay recording over chapter-level BookOrbit pairedAudiobook with text highlighting', async () => {
    const view = makeStrippedPairedView();
    const appService = {
      openFile: vi.fn(),
      resolveFilePath: vi.fn(),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = BOOKORBIT_PAIRED_AUDIOBOOK;
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');
    const setSection = vi.spyOn(controller.ttsMediaOverlayClient, 'setSection');
    controller.loadOverlayRecording = async () => ({
      href: 'bookorbit://8',
      offsets: new Map([['OEBPS/ch.mp3', 20]]),
      narrator: 'BookOrbit Narrator',
      source: BOOKORBIT_SOURCE,
    });

    await controller.init();
    await controller.initViewTTS(1);

    expect(controller.narrationActive).toBe(true);
    expect(controller.ttsClient.getCapabilities().textHighlight).toBe(true);
    expect(controller.usesAudioTransport()).toBe(false);
    expect(controller.supportsLyrics()).toBe(true);
    expect((await controller.getVoices('en'))[0]!.voices[0]!.name).toBe('BookOrbit Narrator');

    const attached = attachSource.mock.calls.at(-1)?.[0];
    expect(attached?.textHighlight).toBeUndefined();
    expect(attached?.streaming).toBe(true);
    expect(typeof attached?.resolveTracks).toBe('function');
    expect(typeof attached?.loadTrack).toBe('function');
    expect(controller.streamsBookOrbit).toBe(true);

    const pars = setSection.mock.calls.at(-1)![0]!.pars;
    expect(pars.map((p) => [p.audioHref, p.clipBegin, p.clipEnd])).toEqual([
      ['bookorbit://8', 20, 23],
      ['bookorbit://8', 23, 27],
    ]);
  });

  // Disconnecting the server stops what it streams, and nothing else (#10135).
  test('tells a chapter streamed from BookOrbit from any other voice', async () => {
    const play = async (pairedAudiobook: PairedAudiobook | null, useNarration = true) => {
      const appService = {
        openFile: vi.fn(async () => new File(['audio'], 'book.m4b')),
        resolveFilePath: vi.fn(async () => '/books/hash/audiobook/book.m4b'),
      } as unknown as AppService;
      const controller = new TTSController(appService, makePairedView());
      controller.pairedAudiobook = pairedAudiobook;
      controller.useNarration = useNarration;
      await controller.init();
      await controller.initViewTTS(1);
      return [controller.narrationActive, controller.streamsBookOrbit];
    };
    expect(await play(BOOKORBIT_PAIRED_AUDIOBOOK)).toEqual([true, true]);
    expect(await play(PAIRED_AUDIOBOOK)).toEqual([true, false]);
    expect(await play(BOOKORBIT_PAIRED_AUDIOBOOK, false)).toEqual([false, false]);
  });

  test('does not count a pairing the book is not read with', async () => {
    const controller = new TTSController({} as AppService, makeView([true]));
    controller.pairedAudiobook = { ...BOOKORBIT_PAIRED_AUDIOBOOK, mappings: [] };
    await controller.init();
    await controller.initViewTTS(0);
    expect([controller.narrationActive, controller.streamsBookOrbit]).toEqual([true, false]);
  });

  test('prefers SMIL overlay recording over chapter-level local pairedAudiobook with text highlighting', async () => {
    mediaProxy.getLocalMediaUrl.mockResolvedValueOnce('http://127.0.0.1:5/s/file/local-m4b');
    const view = makeStrippedPairedView();
    const appService = {
      appPlatform: 'tauri',
      isMobileApp: false,
      openFile: vi.fn(async () => new File(['audio'], 'book.m4b')),
      resolveFilePath: vi.fn(async () => '/books/hash/audiobook/book.m4b'),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = PAIRED_AUDIOBOOK;
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');
    const setSection = vi.spyOn(controller.ttsMediaOverlayClient, 'setSection');
    controller.loadOverlayRecording = async () => ({
      href: 'hash/audiobook/book.m4b',
      offsets: new Map([['OEBPS/ch.mp3', 10]]),
      narrator: 'Local M4B Narrator',
    });

    await controller.init();
    await controller.initViewTTS(1);

    expect(controller.narrationActive).toBe(true);
    expect(controller.ttsClient.getCapabilities().textHighlight).toBe(true);
    expect(controller.usesAudioTransport()).toBe(false);
    expect((await controller.getVoices('en'))[0]!.voices[0]!.name).toBe('Local M4B Narrator');

    const attached = attachSource.mock.calls.at(-1)?.[0];
    expect(attached?.textHighlight).toBeUndefined();
    await expect(attached?.resolveUrl?.('hash/audiobook/book.m4b')).resolves.toBe(
      'http://127.0.0.1:5/s/file/local-m4b',
    );
    const pars = setSection.mock.calls.at(-1)![0]!.pars;
    expect(pars.map((p) => [p.audioHref, p.clipBegin, p.clipEnd])).toEqual([
      ['hash/audiobook/book.m4b', 10, 13],
      ['hash/audiobook/book.m4b', 13, 17],
    ]);
  });

  test('streams multi-file local overlay recording through resolveTracks and loadTrack', async () => {
    const view = makeStrippedPairedView();
    const appService = {
      appPlatform: 'web',
      isMobileApp: false,
      openFile: vi.fn(async (path: string) => new File(['audio'], path)),
      resolveFilePath: vi.fn(async (path: string) => `/books/${path}`),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');
    controller.loadOverlayRecording = async () => ({
      href: 'hash/audiobook/01.mp3',
      offsets: new Map([['OEBPS/ch.mp3', 10]]),
      localTracks: [
        { path: 'hash/audiobook/01.mp3', startOffset: 0, duration: 10 },
        { path: 'hash/audiobook/02.mp3', startOffset: 10, duration: 20 },
      ],
      narrator: 'Multi Narrator',
    });

    await controller.init();
    await controller.initViewTTS(1);

    expect(controller.narrationActive).toBe(true);
    expect(controller.ttsClient.getCapabilities().textHighlight).toBe(true);
    const attached = attachSource.mock.calls.at(-1)?.[0];
    await expect(attached?.resolveTracks?.('hash/audiobook/01.mp3')).resolves.toEqual([
      { url: 'hash/audiobook/01.mp3', startOffset: 0, duration: 10 },
      { url: 'hash/audiobook/02.mp3', startOffset: 10, duration: 20 },
    ]);
    const loaded = await attached?.loadTrack?.('hash/audiobook/02.mp3');
    expect(loaded?.type).toBe('audio/mpeg');
  });

  test('falls back to chapter-level paired audiobook when SMIL overlay timelines do not match', async () => {
    const view = makeStrippedPairedView();
    const appService = {
      openFile: vi.fn(async () => new File(['audio'], 'chapter.mp3')),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = PAIRED_AUDIOBOOK;
    controller.loadOverlayRecording = async () => 'other-length';

    await controller.init();
    await controller.initViewTTS(1);

    expect(controller.narrationActive).toBe(true);
    expect(controller.ttsClient.getCapabilities().textHighlight).toBe(false);
    expect(controller.usesAudioTransport()).toBe(true);
    expect(controller.narrationProblem).toBe('other-length');
  });

  test('falls back to synthetic voice when SMIL timelines do not match and paired audiobook has no chapter mappings', async () => {
    const view = makeStrippedPairedView();
    const appService = {
      openFile: vi.fn(),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.pairedAudiobook = { ...BOOKORBIT_PAIRED_AUDIOBOOK, mappings: [] };
    controller.loadOverlayRecording = async () => 'other-length';

    await controller.init();

    expect(controller.narrationAvailable).toBe(false);
    expect(controller.narrationActive).toBe(false);
    expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
    expect(controller.narrationProblem).toBe('other-length');
  });

  // The chapters stream from the same server, so they can't play either. They
  // were tried, and Read Aloud stopped without reading anything (#9711).
  test.each([
    'bookorbit-sign-in',
    'bookorbit-unreachable',
    'abs-sign-in',
    'abs-removed',
    'abs-unreachable',
    'not-loaded',
  ] as const)('a synthetic voice reads, not the mapped chapters, on %s', async (problem) => {
    const appService = { openFile: vi.fn() } as unknown as AppService;
    const controller = new TTSController(appService, makeStrippedPairedView());
    controller.pairedAudiobook = BOOKORBIT_PAIRED_AUDIOBOOK;
    controller.loadOverlayRecording = async () => problem;

    await controller.init();

    expect(controller.narrationAvailable).toBe(false);
    expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
    expect(controller.narrationProblem).toBe(problem);
  });

  test('the mapped chapters of files on the device play when the recording fails to load', async () => {
    const appService = { openFile: vi.fn() } as unknown as AppService;
    const controller = new TTSController(appService, makeStrippedPairedView());
    controller.pairedAudiobook = PAIRED_AUDIOBOOK;
    controller.loadOverlayRecording = async () => 'not-loaded';

    await controller.init();

    expect(controller.narrationActive).toBe(true);
    expect(controller.narrationProblem).toBe('not-loaded');
  });

  test('asks the server for the recording only when the narrator is to read, or on a retry', async () => {
    const appService = { openFile: vi.fn() } as unknown as AppService;
    const controller = new TTSController(appService, makeStrippedPairedView());
    const load = vi.fn(async (_askServer: boolean) => null);
    controller.loadOverlayRecording = load;

    controller.useNarration = false;
    await controller.init();
    controller.useNarration = true;
    await controller.init();
    controller.useNarration = false;
    await controller.retryNarration();

    expect(load.mock.calls).toEqual([[false], [true], [true]]);
  });

  test('a recording that fails to load is a problem, but not for a reader who chose another voice', async () => {
    const controller = new TTSController(null, makeStrippedPairedView());
    controller.loadOverlayRecording = async () => {
      throw new Error('unreadable');
    };
    await controller.init();
    expect(controller.narrationProblem).toBe('not-loaded');

    controller.useNarration = false;
    expect(controller.narrationProblem).toBeNull();
  });

  test('a retry finds the recording, and picking the narrator then plays it with the text highlighted', async () => {
    const controller = new TTSController(null, makeStrippedPairedView());
    const setSection = vi.spyOn(controller.ttsMediaOverlayClient, 'setSection');
    controller.loadOverlayRecording = async () => 'abs-unreachable';
    await controller.init();
    await controller.initViewTTS(1);
    expect(await controller.retryNarration()).toBe(false);
    expect(controller.narrationProblem).toBe('abs-unreachable');

    controller.loadOverlayRecording = async () => ({
      href: 'bookorbit://8',
      offsets: new Map([['OEBPS/ch.mp3', 20]]),
      narrator: 'BookOrbit Narrator',
      source: BOOKORBIT_SOURCE,
    });
    expect(await controller.retryNarration()).toBe(true);
    expect(controller.narrationProblem).toBeNull();
    expect(controller.ttsClient).toBe(controller.ttsEdgeClient);

    await controller.setVoice(MEDIA_OVERLAY_VOICE_ID, 'en');
    expect(controller.narrationActive).toBe(true);
    expect(controller.ttsClient.getCapabilities().textHighlight).toBe(true);
    expect((await controller.getVoices('en'))[0]!.voices[0]!.name).toBe('BookOrbit Narrator');
    expect(setSection.mock.calls.at(-1)![0]!.pars.map((p) => p.clipBegin)).toEqual([20, 23]);
  });

  test('a retry plays the mapped chapters when the audiobook has another length', async () => {
    const appService = { openFile: vi.fn() } as unknown as AppService;
    const controller = new TTSController(appService, makeStrippedPairedView());
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');
    controller.pairedAudiobook = BOOKORBIT_PAIRED_AUDIOBOOK;
    controller.loadOverlayRecording = async () => 'bookorbit-unreachable';
    await controller.init();
    await controller.initViewTTS(1);
    expect(attachSource).not.toHaveBeenCalled();

    controller.loadOverlayRecording = async () => 'other-length';
    expect(await controller.retryNarration()).toBe(true);
    expect(attachSource).toHaveBeenCalledWith(expect.objectContaining({ textHighlight: false }));

    await controller.setVoice(MEDIA_OVERLAY_VOICE_ID, 'en');
    expect(controller.narrationActive).toBe(true);
    expect(controller.narrationProblem).toBe('other-length');
  });

  test('uses loopback media proxy for multi-file local tracks on desktop Tauri only when all tracks resolve', async () => {
    const view = makeStrippedPairedView();
    const appService = {
      appPlatform: 'tauri',
      isMobileApp: false,
      openFile: vi.fn(async (path: string) => new File(['audio'], path)),
      resolveFilePath: vi.fn(async (path: string) => `/books/${path}`),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');
    controller.loadOverlayRecording = async () => ({
      href: 'hash/audiobook/01.mp3',
      offsets: new Map([['OEBPS/ch.mp3', 0]]),
      localTracks: [
        { path: 'hash/audiobook/01.mp3', startOffset: 0, duration: 10 },
        { path: 'hash/audiobook/02.mp3', startOffset: 10, duration: 20 },
      ],
    });
    await controller.init();

    const attached = attachSource.mock.calls.at(-1)?.[0];
    expect(attached?.resolveUrl).toBeUndefined();
    expect(attached?.resolvePath).toBeUndefined();
    await expect(attached?.loadBlob('hash/audiobook/01.mp3')).rejects.toThrow(
      /tracks unavailable/i,
    );

    // All tracks resolve through proxy -> all use proxy URLs.
    mediaProxy.getLocalMediaUrl
      .mockResolvedValueOnce('http://127.0.0.1:5/s/file/t1')
      .mockResolvedValueOnce('http://127.0.0.1:5/s/file/t2');
    await expect(attached?.resolveTracks?.('hash/audiobook/01.mp3')).resolves.toEqual([
      { url: 'http://127.0.0.1:5/s/file/t1', startOffset: 0, duration: 10 },
      { url: 'http://127.0.0.1:5/s/file/t2', startOffset: 10, duration: 20 },
    ]);

    // One track fails proxy -> all fall back to track.path (no mixed URLs/paths).
    mediaProxy.getLocalMediaUrl
      .mockResolvedValueOnce('http://127.0.0.1:5/s/file/t1')
      .mockResolvedValueOnce(null);
    await expect(attached?.resolveTracks?.('hash/audiobook/01.mp3')).resolves.toEqual([
      { url: 'hash/audiobook/01.mp3', startOffset: 0, duration: 10 },
      { url: 'hash/audiobook/02.mp3', startOffset: 10, duration: 20 },
    ]);
  });

  test('resolves multi-file local tracks to filesystem paths on mobile Tauri without loadTrack', async () => {
    const view = makeStrippedPairedView();
    const appService = {
      appPlatform: 'tauri',
      isMobileApp: true,
      openFile: vi.fn(),
      resolveFilePath: vi.fn(async (path: string) => `/mobile/books/${path}`),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    const attachSource = vi.spyOn(controller.ttsMediaOverlayClient, 'attachSource');
    controller.loadOverlayRecording = async () => ({
      href: 'hash/audiobook/01.mp3',
      offsets: new Map([['OEBPS/ch.mp3', 0]]),
      localTracks: [
        { path: 'hash/audiobook/01.mp3', startOffset: 0, duration: 10 },
        { path: 'hash/audiobook/02.mp3', startOffset: 10, duration: 20 },
      ],
    });
    await controller.init();

    const attached = attachSource.mock.calls.at(-1)?.[0];
    expect(attached?.loadTrack).toBeUndefined();
    await expect(attached?.resolveTracks?.('hash/audiobook/01.mp3')).resolves.toEqual([
      { url: '/mobile/books/hash/audiobook/01.mp3', startOffset: 0, duration: 10 },
      { url: '/mobile/books/hash/audiobook/02.mp3', startOffset: 10, duration: 20 },
    ]);
  });

  // A voice switch drops the clock: a local track's blob must go with it.
  test('releases a local track blob when another voice takes over', async () => {
    const view = makeStrippedPairedView();
    const appService = {
      appPlatform: 'web',
      isMobileApp: false,
      openFile: vi.fn(async () => new File(['audio'], '01.mp3', { type: 'audio/mpeg' })),
      resolveFilePath: vi.fn(),
    } as unknown as AppService;
    const controller = new TTSController(appService, view);
    controller.loadOverlayRecording = async () => ({
      href: 'hash/audiobook/01.mp3',
      offsets: new Map([['OEBPS/ch.mp3', 0]]),
      localTracks: [{ path: 'hash/audiobook/01.mp3', startOffset: 0, duration: 10 }],
    });
    await controller.init();
    await controller.initViewTTS(1);

    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:track-1');
    const removeAttribute = vi.fn();
    const OriginalAudio = globalThis.Audio;
    class StubAudio extends EventTarget {
      src = '';
      currentTime = 0;
      playbackRate = 1;
      preservesPitch = true;
      paused = true;
      readyState = 2;
      play = vi.fn(async () => {
        this.paused = false;
      });
      pause = vi.fn(() => {
        this.paused = true;
      });
      load = vi.fn();
      removeAttribute = removeAttribute;
    }
    vi.stubGlobal('Audio', StubAudio);
    try {
      const iter = controller.ttsMediaOverlayClient.speak(
        '<speak><mark name="0"/>First</speak>',
        new AbortController().signal,
      );
      const nextPromise = iter.next();
      await vi.waitFor(() => expect(createSpy).toHaveBeenCalled());
      controller.ttsMediaOverlayClient.invalidatePlayback();
      await nextPromise.catch(() => {});
      expect(removeAttribute).toHaveBeenCalledWith('src');
      expect(revokeSpy).toHaveBeenCalledWith('blob:track-1');
    } finally {
      vi.stubGlobal('Audio', OriginalAudio);
      revokeSpy.mockRestore();
      createSpy.mockRestore();
    }
  });
});
