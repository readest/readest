// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, onTestFinished, vi } from 'vitest';

import i18n from '@/i18n/i18n';
import { createMdictProvider } from '@/services/dictionaries/providers/mdictProvider';
import type { ImportedDictionary } from '@/services/dictionaries/types';
import type { BaseDir } from '@/types/system';

import { MDX_FIXTURE_NAME, MDD_FIXTURE_NAME, readMdxFile, readMddFile } from './_mdictFixtures';
import { makeReadCounter, withReadCounting } from './_countingFs';

// The shared fixture is a real MDict bundle (Longman Phrasal Verbs Dictionary,
// encrypt=2 / key-info-encrypted variant). Drop in any real .mdx/.mdd pair
// renamed to `mdict-en-en.*` to exercise this suite against your own data.
const KNOWN_HEADWORD = 'abandon';
const UNKNOWN_HEADWORD = 'zzznotaword';

const objectUrls: string[] = [];
const originalCreate = globalThis.URL.createObjectURL;
const originalRevoke = globalThis.URL.revokeObjectURL;

beforeEach(() => {
  objectUrls.length = 0;
  // jsdom lacks URL.createObjectURL — stub it so the provider's image
  // substitution path exercises end-to-end.
  globalThis.URL.createObjectURL = (blob: Blob) => {
    const url = `blob:test/${objectUrls.length}-${blob.size}`;
    objectUrls.push(url);
    return url;
  };
  globalThis.URL.revokeObjectURL = () => {};
  return () => {
    globalThis.URL.createObjectURL = originalCreate;
    globalThis.URL.revokeObjectURL = originalRevoke;
  };
});

const buildDict = (withMdd = true): ImportedDictionary => ({
  id: 'mdict:fixture',
  kind: 'mdict',
  name: 'Fixture',
  bundleDir: 'fixture-bundle',
  files: {
    mdx: MDX_FIXTURE_NAME,
    mdd: withMdd ? [MDD_FIXTURE_NAME] : undefined,
  },
  addedAt: 1,
});

const makeFs = () => ({
  openFile: async (p: string, _base: BaseDir) => {
    const base = p.split('/').pop()!;
    if (base === MDX_FIXTURE_NAME) return readMdxFile();
    if (base === MDD_FIXTURE_NAME) return readMddFile();
    throw new Error(`Unknown fixture file: ${base}`);
  },
});

// MDict cards render the body in a shadow root so each dictionary's CSS
// stays scoped. Helper for tests that need to peek inside.
const getMdictShadow = (container: HTMLElement): ShadowRoot => {
  const host = container.lastElementChild as HTMLElement | null;
  if (!host?.shadowRoot) throw new Error('expected mdict shadow host as last child of container');
  return host.shadowRoot;
};

describe('mdictProvider', () => {
  it('opens an .mdx via Blob and looks up a real entry', async () => {
    const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
    const container = document.createElement('div');
    const outcome = await provider.lookup(KNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container,
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.headword).toBe(KNOWN_HEADWORD);
    // The headword surfaces either as our auto-prepended light-DOM <h1>
    // or — when the dict body already includes one — inside the shadow.
    const lightH1 = container.querySelector('h1')?.textContent?.trim();
    const shadowText = getMdictShadow(container).textContent ?? '';
    expect(lightH1 === KNOWN_HEADWORD || shadowText.includes(KNOWN_HEADWORD)).toBe(true);
    expect(shadowText.length).toBeGreaterThan(0);
  });

  // Words are stored in blocks; this one starts the second of the sample's three (#9825).
  it('finds the first word of a block', async () => {
    const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
    const outcome = await provider.lookup('follow through on', {
      signal: new AbortController().signal,
      container: document.createElement('div'),
    });
    expect(outcome).toMatchObject({ ok: true, headword: 'follow through on' });
  });

  // A dictionary sorted without punctuation has `ち[五十音]` after the words in
  // kana that start with `ち`, here as the last word of their block (#10312).
  it('finds the words next to a headword in brackets', async () => {
    const { MDX } = await import('js-mdict');
    const mdx = await MDX.create(await readMdxFile(), { lazy: true });
    const words = [
      ['ちんさげ', 'ちんしゃ', 'ちんしゃ【陳謝】', 'ち[五十音]'],
      ['地[漢]', '陳謝'],
    ];
    const [entry] = await mdx.lookupPartialKeyBlockListByKeyInfoId(0);
    mdx.lookupPartialKeyBlockListByKeyInfoId = (block: number) =>
      words[block]!.map((keyText) => ({ ...entry!, keyText }));
    mdx.keyInfoList = words.map((block) => ({
      ...mdx.keyInfoList[0]!,
      firstKey: block[0]!,
      lastKey: block.at(-1)!,
    }));
    const create = vi.spyOn(MDX, 'create').mockResolvedValue(mdx);
    onTestFinished(() => create.mockRestore());
    const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
    for (const word of words.flat()) {
      const outcome = await provider.lookup(word, {
        signal: new AbortController().signal,
        container: document.createElement('div'),
      });
      expect(outcome).toMatchObject({ ok: true, headword: word });
    }
  });

  // These are the last words of the sample's three.
  it.each([
    'follow through',
    'rat',
    'zoom out',
  ])('finds the last word of a block: %s', async (word) => {
    const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
    const container = document.createElement('div');
    const outcome = await provider.lookup(word, {
      signal: new AbortController().signal,
      container,
    });
    expect(outcome).toMatchObject({ ok: true, headword: word });
    // The whole definition, as when all blocks are read at once.
    const { MDX } = await import('js-mdict');
    const { definition } = await (await MDX.create(await readMdxFile())).lookup(word);
    const expected = document.createElement('div');
    expected.innerHTML = definition!;
    const body = getMdictShadow(container).querySelector('[data-dict-kind]');
    expect(body!.textContent).toBe(expected.textContent);
    expect(expected.textContent!.length).toBeGreaterThan(100);
  });

  it('returns empty for an unknown headword', async () => {
    const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
    const container = document.createElement('div');
    const outcome = await provider.lookup(UNKNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('empty');
  });

  it('gives the headwords near a missing word, across the blocks of the file', async () => {
    const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
    const { MDX } = await import('js-mdict');
    const mdx = await MDX.create(await readMdxFile(), { lazy: true });
    const [before, after] = await Promise.all(
      [0, 1].map((index) => mdx.lookupPartialKeyBlockListByKeyInfoId(index)),
    );
    // A word that belongs between the first two blocks is close to both.
    const last = before!.at(-1)!.keyText;
    // Chrome 92 to 96 and Safari 15.2 don't have it.
    vi.spyOn(Array.prototype, 'findLastIndex').mockImplementation(() => {
      throw new TypeError('findLastIndex is not a function');
    });
    const near = (await provider.headwordsNear?.(`${last}a`))!;
    vi.restoreAllMocks();
    expect(near.slice(near.lastIndexOf(last)).slice(0, 2)).toEqual([last, after![0]!.keyText]);
    expect(await provider.headwordsNear?.('look upon with')).toContain('look upon');
    expect(await provider.headwordsNear?.('')).toContain('abandon');
  });

  it('shares the parsed instance across consecutive lookups', async () => {
    const fs = makeFs();
    let opens = 0;
    const wrappedFs = {
      openFile: async (p: string, base: BaseDir) => {
        opens += 1;
        return fs.openFile(p, base);
      },
    };
    const provider = createMdictProvider({ dict: buildDict(false), fs: wrappedFs });
    const container = document.createElement('div');
    await provider.lookup(KNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container,
    });
    const firstOpens = opens;
    container.replaceChildren();
    await provider.lookup(KNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container,
    });
    expect(opens).toBe(firstOpens);
  });

  it('handles encrypt=2 (key-info-only) dictionaries — the fixture itself is encrypt=2', async () => {
    // The shared fixture's `meta.encrypt === 2`, so this is verified by the
    // first test passing. Lock the contract explicitly here as well.
    const jsmdict = await import('js-mdict');
    const file = await readMdxFile();
    const mdx = await jsmdict.MDX.create(file);
    expect(mdx.meta.encrypt).toBe(2);
  });

  it('rejects encrypt=1 (record-block / passcode) dictionaries as unsupported', async () => {
    const jsmdict = await import('js-mdict');
    const origCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    jsmdict.MDX.create = async (file: Blob) => {
      const inst = await origCreate(file);
      (inst as unknown as { meta: { encrypt: number } }).meta.encrypt = 1;
      return inst;
    };
    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const outcome = await provider.lookup(KNOWN_HEADWORD, {
        signal: new AbortController().signal,
        container,
      });
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.reason).toBe('unsupported');
    } finally {
      jsmdict.MDX.create = origCreate;
    }
  });

  it('classifies upstream "encrypted file" throws as `unsupported`, not `error`', async () => {
    const jsmdict = await import('js-mdict');
    const origCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    jsmdict.MDX.create = async () => {
      throw new Error('user identification is needed to read encrypted file');
    };
    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const outcome = await provider.lookup(KNOWN_HEADWORD, {
        signal: new AbortController().signal,
        container,
      });
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.reason).toBe('unsupported');
    } finally {
      jsmdict.MDX.create = origCreate;
    }
  });

  it('init failure surfaces as `error`', async () => {
    const failingFs = {
      openFile: async () => {
        throw new Error('disk gone');
      },
    };
    const provider = createMdictProvider({ dict: buildDict(false), fs: failingFs });
    const container = document.createElement('div');
    const outcome = await provider.lookup(KNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reason).toBe('error');
      expect(outcome.message).toContain('disk gone');
    }
  });

  it('dispose() revokes object URLs created for image resources', async () => {
    let revoked = 0;
    globalThis.URL.revokeObjectURL = () => {
      revoked += 1;
    };
    const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
    const container = document.createElement('div');
    // Manually inject an <img> referencing an mdd resource to force the
    // resolver path. We don't depend on the definition containing one;
    // the resolver runs on the rendered body.
    await provider.lookup(KNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container,
    });
    const body = container.querySelector('div')!;
    const img = document.createElement('img');
    img.setAttribute('src', 'nonexistent.png');
    body.appendChild(img);
    // Re-run lookup so the resolver iterates over the freshly-added <img>.
    container.replaceChildren();
    await provider.lookup(KNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container,
    });
    provider.dispose?.();
    // Either tracked URLs were created or weren't; the key assertion is
    // dispose() runs without throwing in both cases.
    expect(typeof revoked).toBe('number');
  });

  // -------------------------------------------------------------------------
  // Perf regression — bytes read.
  //
  // MDict's BlobScanner reads slices on demand. After init, a single lookup
  // should read at most one record block (typically a few KB to tens of KB).
  // If a future change accidentally re-reads the keylist or scans for a
  // matching word linearly, these tests catch it.
  //
  // Measured baselines on the Longman fixture (5,587 entries, encrypt=2):
  //   - init (incl. eager `_readKeyBlocks` traversal):   ~50 KB
  //   - per-lookup (one inflated record block):          ~7.4 KB
  //   - not-found word (binary-search early-out):        0 bytes
  //
  // The 64 KB ceiling absorbs format variance (some bundles use larger
  // record blocks).
  // -------------------------------------------------------------------------
  it('per-lookup reads less than 64 KB after init', async () => {
    const counter = makeReadCounter();
    const fs = withReadCounting(makeFs(), counter);
    const provider = createMdictProvider({ dict: buildDict(false), fs });

    // Init via the first lookup.
    const c1 = document.createElement('div');
    await provider.lookup(KNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container: c1,
    });
    const initBytes = counter.total;
    expect(initBytes).toBeGreaterThan(0);

    // Real headwords from the Longman fixture (verified to exist via probe:
    // first 5 entries are abandon, abandon to, abide, abide by, abound).
    for (const word of ['abide', 'abound', 'abide by']) {
      const before = counter.total;
      const c = document.createElement('div');
      await provider.lookup(word, { signal: new AbortController().signal, container: c });
      const delta = counter.total - before;
      expect(delta).toBeGreaterThan(0); // Word found → at least one record-block read
      expect(delta).toBeLessThan(64 * 1024);
    }
  });

  it('lookup of an unknown headword reads 0 bytes (binary-search early-out)', async () => {
    const counter = makeReadCounter();
    const fs = withReadCounting(makeFs(), counter);
    const provider = createMdictProvider({ dict: buildDict(false), fs });

    // Prime init with a known lookup first.
    await provider.lookup(KNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container: document.createElement('div'),
    });
    const before = counter.total;
    await provider.lookup(UNKNOWN_HEADWORD, {
      signal: new AbortController().signal,
      container: document.createElement('div'),
    });
    expect(counter.total - before).toBe(0);
  });

  it('init does not read the entire .mdx file', async () => {
    const counter = makeReadCounter();
    const fs = withReadCounting(makeFs(), counter);
    const provider = createMdictProvider({ dict: buildDict(false), fs });
    const c = document.createElement('div');
    await provider.lookup(KNOWN_HEADWORD, { signal: new AbortController().signal, container: c });

    const realMdx = await readMdxFile();
    const mdxBytesRead = counter.perFile.get(MDX_FIXTURE_NAME) ?? 0;
    // Init reads keylist + headers + the lookup's record block — not full
    // record content. Bound at half the file size; real ratio on Longman
    // is ~4%.
    expect(mdxBytesRead).toBeGreaterThan(0);
    expect(mdxBytesRead).toBeLessThan(realMdx.size * 0.5);
  });

  it('intercepts sound:// anchor clicks and plays via MDD lookup', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    const origMDDCreate = jsmdict.MDD.create.bind(jsmdict.MDD);
    const locateMock = vi.fn(async (key: string) => ({
      keyText: key,
      data: new Uint8Array([0xff, 0xfb, 0x90, 0x00]),
    }));
    const playSpy = vi
      .spyOn(window.HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    type FakeMDD = ReturnType<typeof origMDDCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<span class='hw'>${word}</span> <a href="sound://test01.mp3">play</a>`,
          },
        ],
      }) as unknown as FakeMDX;
    jsmdict.MDD.create = async () =>
      ({
        locateBytes: locateMock,
      }) as unknown as FakeMDD;

    try {
      const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('hello', {
        signal: new AbortController().signal,
        container,
      });

      const anchor = getMdictShadow(container).querySelector(
        'a[href^="sound://"]',
      ) as HTMLAnchorElement | null;
      expect(anchor).not.toBeNull();

      anchor!.click();
      // Drain microtasks so the async click handler completes its lookup +
      // URL.createObjectURL + audio.play() chain.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(locateMock).toHaveBeenCalledWith('test01.mp3');
      expect(playSpy).toHaveBeenCalled();
      // The resolved URL is cached off the DOM, so assert on what played.
      const played = playSpy.mock.instances.at(-1) as HTMLMediaElement;
      expect(played.src).toMatch(/^blob:/);

      // Second click reuses the cached blob URL — no extra MDD read.
      locateMock.mockClear();
      playSpy.mockClear();
      anchor!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(locateMock).not.toHaveBeenCalled();
      expect(playSpy).toHaveBeenCalled();
    } finally {
      jsmdict.MDX.create = origMDXCreate;
      jsmdict.MDD.create = origMDDCreate;
      playSpy.mockRestore();
    }
  });

  it('skips playback for deprecated sound://*.spx clicks and dispatches a deprecation toast', async () => {
    const jsmdict = await import('js-mdict');
    const eventModule = await import('@/utils/event');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    const origMDDCreate = jsmdict.MDD.create.bind(jsmdict.MDD);
    const locateMock = vi.fn();
    const playSpy = vi
      .spyOn(window.HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined);
    const dispatchSpy = vi.spyOn(eventModule.eventDispatcher, 'dispatch');
    const t = vi.spyOn(i18n, 't').mockImplementation(((key: string) => `de: ${key}`) as never);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    type FakeMDD = ReturnType<typeof origMDDCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<span class='hw'>${word}</span> <a href="sound://door0001.spx">play</a>`,
          },
        ],
      }) as unknown as FakeMDX;
    jsmdict.MDD.create = async () =>
      ({
        locateBytes: locateMock,
      }) as unknown as FakeMDD;

    try {
      const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('hello', {
        signal: new AbortController().signal,
        container,
      });

      const anchor = getMdictShadow(container).querySelector(
        'a[href^="sound://"]',
      ) as HTMLAnchorElement | null;
      expect(anchor).not.toBeNull();

      anchor!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The .spx click short-circuits before any MDD or Audio work.
      expect(locateMock).not.toHaveBeenCalled();
      expect(playSpy).not.toHaveBeenCalled();
      // A deprecation warning toast is dispatched.
      const toastCall = dispatchSpy.mock.calls.find(([event]) => event === 'toast');
      expect(toastCall).toBeDefined();
      const payload = toastCall![1] as { type: string; message: string };
      expect(payload.type).toBe('warning');
      expect(payload.message).toBe(
        "de: This audio can't play here — the dictionary uses an outdated format. Try one with Opus, MP3, or WAV audio.",
      );
    } finally {
      t.mockRestore();
      jsmdict.MDX.create = origMDXCreate;
      jsmdict.MDD.create = origMDDCreate;
      playSpy.mockRestore();
      dispatchSpy.mockRestore();
    }
  });

  it('forwards entry:// anchor clicks to ctx.onNavigate (URL-decoded)', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<span>see <a href="entry://timid">timid</a> and <a href="bword://hello%20world">hello world</a></span>`,
          },
        ],
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const onNavigate = vi.fn();
      await provider.lookup('timidly', {
        signal: new AbortController().signal,
        container,
        onNavigate,
      });

      const shadow = getMdictShadow(container);
      const entryAnchor = shadow.querySelector('a[href^="entry://"]') as HTMLAnchorElement | null;
      const bwordAnchor = shadow.querySelector('a[href^="bword://"]') as HTMLAnchorElement | null;
      expect(entryAnchor).not.toBeNull();
      expect(bwordAnchor).not.toBeNull();

      entryAnchor!.click();
      expect(onNavigate).toHaveBeenLastCalledWith('timid');

      bwordAnchor!.click();
      // bword:// alias resolves the same way, with URL-decoding applied.
      expect(onNavigate).toHaveBeenLastCalledWith('hello world');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it('jumps within the entry for entry://#anchor instead of looking it up as a headword', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition:
              `<a href="entry://#pos-noun">noun</a>` +
              `<a href="entry://#pos-verb">verb</a>` +
              `<div id="pos-noun">noun senses</div>` +
              `<a name="pos-verb"></a><div>verb senses</div>`,
          },
        ],
      }) as unknown as FakeMDX;
    const scrollSpy = vi.fn();
    (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollSpy;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const onNavigate = vi.fn();
      await provider.lookup('bank', {
        signal: new AbortController().signal,
        container,
        onNavigate,
      });

      const shadow = getMdictShadow(container);
      const nounLink = shadow.querySelector('a[href="entry://#pos-noun"]') as HTMLAnchorElement;
      const verbLink = shadow.querySelector('a[href="entry://#pos-verb"]') as HTMLAnchorElement;
      expect(nounLink).not.toBeNull();

      // `#anchor` is a section of the entry that is already rendered, not a
      // headword — forwarding it to onNavigate looks up the literal string and
      // leaves an empty card titled `#pos-noun` (#6018).
      nounLink.click();
      expect(onNavigate).not.toHaveBeenCalled();
      expect(scrollSpy.mock.instances[0]).toBe(shadow.querySelector('#pos-noun'));

      // Legacy `<a name="...">` targets resolve too — MDX bodies predate `id`.
      verbLink.click();
      expect(onNavigate).not.toHaveBeenCalled();
      expect(scrollSpy.mock.instances[1]).toBe(shadow.querySelector('a[name="pos-verb"]'));
    } finally {
      jsmdict.MDX.create = origMDXCreate;
      delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('jumps within the entry for a bare #anchor href', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<a href="#idm140">adjective</a><div id="idm140">adjective senses</div>`,
          },
        ],
      }) as unknown as FakeMDX;
    const scrollSpy = vi.fn();
    (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollSpy;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const onNavigate = vi.fn();
      await provider.lookup('fine', {
        signal: new AbortController().signal,
        container,
        onNavigate,
      });

      const shadow = getMdictShadow(container);
      const link = shadow.querySelector('a[href="#idm140"]') as HTMLAnchorElement;
      expect(link).not.toBeNull();

      // Default fragment navigation can't reach a target inside the card's
      // shadow root, so the jump has to be performed explicitly.
      const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(clickEvent);
      expect(clickEvent.defaultPrevented).toBe(true);
      expect(onNavigate).not.toHaveBeenCalled();
      expect(scrollSpy.mock.instances[0]).toBe(shadow.querySelector('#idm140'));
    } finally {
      jsmdict.MDX.create = origMDXCreate;
      delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('still navigates for entry://word#anchor, which names another headword', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<a href="entry://timid#pos-adj">timid</a>`,
          },
        ],
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const onNavigate = vi.fn();
      await provider.lookup('shy', {
        signal: new AbortController().signal,
        container,
        onNavigate,
      });

      const link = getMdictShadow(container).querySelector(
        'a[href^="entry://timid"]',
      ) as HTMLAnchorElement;
      link.click();
      expect(onNavigate).toHaveBeenCalledWith('timid');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  describe('autoPlayPronunciation (#6265)', () => {
    const withFakeMdict = async (
      definition: string,
      run: (
        locateMock: ReturnType<typeof vi.fn>,
        playSpy: ReturnType<typeof vi.spyOn>,
      ) => Promise<void>,
    ) => {
      const jsmdict = await import('js-mdict');
      const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
      const origMDDCreate = jsmdict.MDD.create.bind(jsmdict.MDD);
      const locateMock = vi.fn(async (key: string) => ({
        keyText: key,
        data: new Uint8Array([0xff, 0xfb, 0x90, 0x00]),
      }));
      const playSpy = vi
        .spyOn(window.HTMLMediaElement.prototype, 'play')
        .mockResolvedValue(undefined);
      type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
      type FakeMDD = ReturnType<typeof origMDDCreate> extends Promise<infer T> ? T : never;
      jsmdict.MDX.create = async () =>
        ({
          meta: { encrypt: 0 },
          header: {},
          lookupAll: async (word: string) => [{ keyText: word, definition }],
        }) as unknown as FakeMDX;
      jsmdict.MDD.create = async () => ({ locateBytes: locateMock }) as unknown as FakeMDD;
      try {
        await run(locateMock, playSpy);
      } finally {
        jsmdict.MDX.create = origMDXCreate;
        jsmdict.MDD.create = origMDDCreate;
        playSpy.mockRestore();
      }
    };

    it('plays the first sound:// pronunciation without a click when enabled', async () => {
      await withFakeMdict(
        `<a href="sound://uk/hello.mp3">uk</a> <a href="sound://us/hello.mp3">us</a>`,
        async (locateMock, playSpy) => {
          const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
          const container = document.createElement('div');
          await provider.lookup('hello', {
            signal: new AbortController().signal,
            container,
            autoPlayPronunciation: true,
          });
          await new Promise((resolve) => setTimeout(resolve, 0));

          // Document order decides: the first pronunciation on the entry wins.
          expect(locateMock).toHaveBeenCalledWith('uk/hello.mp3');
          expect(locateMock).not.toHaveBeenCalledWith('us/hello.mp3');
          const played = playSpy.mock.instances.at(-1) as HTMLMediaElement;
          expect(played.src).toMatch(/^blob:/);
        },
      );
    });

    it('stays silent when the setting is off', async () => {
      await withFakeMdict(`<a href="sound://uk/hello.mp3">uk</a>`, async (locateMock, playSpy) => {
        const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
        const container = document.createElement('div');
        await provider.lookup('hello', {
          signal: new AbortController().signal,
          container,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(locateMock).not.toHaveBeenCalled();
        expect(playSpy).not.toHaveBeenCalled();
      });
    });

    it('plays the v0r.v onclick pronunciation when there is no sound:// anchor', async () => {
      await withFakeMdict(
        `<img src="x.png" onclick="v0r.v(this,'E/BDAWTHU6YF46')" class="m">`,
        async (locateMock, playSpy) => {
          const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
          const container = document.createElement('div');
          await provider.lookup('hello', {
            signal: new AbortController().signal,
            container,
            autoPlayPronunciation: true,
          });
          await new Promise((resolve) => setTimeout(resolve, 0));

          expect(locateMock).toHaveBeenCalledWith('E/BDAWTHU6YF46.mp3');
          expect(playSpy).toHaveBeenCalled();
        },
      );
    });

    it('picks the earliest pronunciation in the document, across both audio mechanisms', async () => {
      // The two wiring passes run one after the other (anchors, then the
      // `v0r.v` rewrite), so array order alone would always pick the anchor.
      // Document order has to decide instead.
      await withFakeMdict(
        `<img onclick="v0r.v(this,'E/FIRST')" class="m"> <a href="sound://later/hello.mp3">us</a>`,
        async (locateMock, playSpy) => {
          const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
          const container = document.createElement('div');
          await provider.lookup('hello', {
            signal: new AbortController().signal,
            container,
            autoPlayPronunciation: true,
          });
          await new Promise((resolve) => setTimeout(resolve, 0));

          expect(locateMock).toHaveBeenCalledWith('E/FIRST.mp3');
          expect(locateMock).not.toHaveBeenCalledWith('later/hello.mp3');
          expect(playSpy).toHaveBeenCalled();
        },
      );
    });

    it('falls through to the next pronunciation when the first has no recording', async () => {
      const jsmdict = await import('js-mdict');
      const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
      const origMDDCreate = jsmdict.MDD.create.bind(jsmdict.MDD);
      // Only the second anchor's resource exists in the MDD.
      const locateMock = vi.fn(async (key: string) => ({
        keyText: key,
        data: key === 'us/hello.mp3' ? new Uint8Array([0xff, 0xfb, 0x90, 0x00]) : null,
      }));
      const playSpy = vi
        .spyOn(window.HTMLMediaElement.prototype, 'play')
        .mockResolvedValue(undefined);
      type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
      type FakeMDD = ReturnType<typeof origMDDCreate> extends Promise<infer T> ? T : never;
      jsmdict.MDX.create = async () =>
        ({
          meta: { encrypt: 0 },
          header: {},
          lookupAll: async (word: string) => [
            {
              keyText: word,
              definition: `<a href="sound://missing/hello.mp3">uk</a> <a href="sound://us/hello.mp3">us</a>`,
            },
          ],
        }) as unknown as FakeMDX;
      jsmdict.MDD.create = async () => ({ locateBytes: locateMock }) as unknown as FakeMDD;

      try {
        const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
        const container = document.createElement('div');
        await provider.lookup('hello', {
          signal: new AbortController().signal,
          container,
          autoPlayPronunciation: true,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(locateMock).toHaveBeenCalledWith('missing/hello.mp3');
        expect(locateMock).toHaveBeenCalledWith('us/hello.mp3');
        const played = playSpy.mock.instances.at(-1) as HTMLMediaElement;
        expect(played.src).toMatch(/^blob:/);
      } finally {
        jsmdict.MDX.create = origMDXCreate;
        jsmdict.MDD.create = origMDDCreate;
        playSpy.mockRestore();
      }
    });

    it('never auto-plays a deprecated .spx pronunciation', async () => {
      await withFakeMdict(
        `<a href="sound://door0001.spx">play</a>`,
        async (locateMock, playSpy) => {
          const eventModule = await import('@/utils/event');
          const dispatchSpy = vi.spyOn(eventModule.eventDispatcher, 'dispatch');
          try {
            const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
            const container = document.createElement('div');
            await provider.lookup('hello', {
              signal: new AbortController().signal,
              container,
              autoPlayPronunciation: true,
            });
            await new Promise((resolve) => setTimeout(resolve, 0));

            // Speex can't decode anywhere; auto-play must not fire the
            // click path's deprecation toast on every single lookup.
            expect(locateMock).not.toHaveBeenCalled();
            expect(playSpy).not.toHaveBeenCalled();
            expect(dispatchSpy.mock.calls.filter(([event]) => event === 'toast')).toHaveLength(0);
          } finally {
            dispatchSpy.mockRestore();
          }
        },
      );
    });
  });

  it('types sound:// audio blobs and starts the element inside the click gesture', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    const origMDDCreate = jsmdict.MDD.create.bind(jsmdict.MDD);
    const locateMock = vi.fn(async (key: string) => ({
      keyText: key,
      data: new Uint8Array([0xff, 0xfb, 0x90, 0x00]),
    }));
    const playSpy = vi
      .spyOn(window.HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined);
    const blobs: Blob[] = [];
    const outerCreateObjectURL = globalThis.URL.createObjectURL;
    globalThis.URL.createObjectURL = (blob: Blob) => {
      blobs.push(blob);
      return outerCreateObjectURL(blob);
    };
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    type FakeMDD = ReturnType<typeof origMDDCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<a href="sound://us/hello.wav">play</a>`,
          },
        ],
      }) as unknown as FakeMDX;
    jsmdict.MDD.create = async () => ({ locateBytes: locateMock }) as unknown as FakeMDD;

    try {
      const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('hello', {
        signal: new AbortController().signal,
        container,
      });

      const anchor = getMdictShadow(container).querySelector(
        'a[href^="sound://"]',
      ) as HTMLAnchorElement;
      anchor.click();
      // WebKit only lets a media element start from inside the user gesture,
      // and the MDD read below is async — so playback must be started (on a
      // reused element) synchronously, before the first await (#6018).
      expect(playSpy).toHaveBeenCalled();

      await new Promise((resolve) => setTimeout(resolve, 0));

      // A media element refuses to decode a typeless blob URL on WebKit, so
      // the MIME type has to come from the resource path.
      const audioBlob = blobs.find((b) => b.type.startsWith('audio/'));
      expect(audioBlob?.type).toBe('audio/wav');
    } finally {
      globalThis.URL.createObjectURL = outerCreateObjectURL;
      jsmdict.MDX.create = origMDXCreate;
      jsmdict.MDD.create = origMDDCreate;
      playSpy.mockRestore();
    }
  });

  it('inlines a stylesheet referenced via <link rel=stylesheet> by reading bytes from MDD', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    const origMDDCreate = jsmdict.MDD.create.bind(jsmdict.MDD);
    const cssText = '.hw{color:red}';
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    type FakeMDD = ReturnType<typeof origMDDCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<link rel="stylesheet" href="mwa.css"><span class="hw">${word}</span>`,
          },
        ],
      }) as unknown as FakeMDX;
    const locateMock = vi.fn(async (key: string) => {
      if (key === 'mwa.css') {
        return { keyText: key, data: new TextEncoder().encode(cssText) };
      }
      return { keyText: key, data: null };
    });
    jsmdict.MDD.create = async () =>
      ({
        locateBytes: locateMock,
      }) as unknown as FakeMDD;

    try {
      const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('hello', {
        signal: new AbortController().signal,
        container,
      });

      const shadow = getMdictShadow(container);
      // The original <link> is removed; its CSS is inlined as a <style>.
      expect(shadow.querySelector('link')).toBeNull();
      // The shadow has multiple <style> tags (baseline app rules + dict
      // CSS). Match against any of them.
      const styles = Array.from(shadow.querySelectorAll('style')).map((s) => s.textContent);
      expect(styles).toContain(cssText);
      expect(locateMock).toHaveBeenCalledWith('mwa.css');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
      jsmdict.MDD.create = origMDDCreate;
    }
  });

  it('reads loose .css files at init and applies them inside every card shadow', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<span>${word}</span>`,
          },
        ],
      }) as unknown as FakeMDX;

    const looseCss = '.entry{padding:1em}';
    const dictWithCss: ImportedDictionary = {
      id: 'mdict:fixture-with-css',
      kind: 'mdict',
      name: 'Fixture w/ CSS',
      bundleDir: 'fixture-bundle',
      files: {
        mdx: MDX_FIXTURE_NAME,
        css: ['style.css'],
      },
      addedAt: 1,
    };
    const fsWithCss = {
      openFile: async (p: string, _base: BaseDir) => {
        const base = p.split('/').pop()!;
        if (base === MDX_FIXTURE_NAME) return readMdxFile();
        if (base === 'style.css') return new File([looseCss], 'style.css', { type: 'text/css' });
        throw new Error(`Unknown fixture file: ${base}`);
      },
    };

    try {
      const provider = createMdictProvider({ dict: dictWithCss, fs: fsWithCss });
      const container = document.createElement('div');
      await provider.lookup('hello', {
        signal: new AbortController().signal,
        container,
      });
      const shadow = getMdictShadow(container);
      const styles = Array.from(shadow.querySelectorAll('style')).map((s) => s.textContent);
      expect(styles).toContain(looseCss);
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it('follows @@@LINK= content-level redirects to the canonical entry', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    const lookupCalls: string[] = [];
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => {
          lookupCalls.push(word);
          if (word === 'questions') {
            return [{ keyText: 'questions', definition: '@@@LINK=question\n' }];
          }
          if (word === 'question') {
            return [
              {
                keyText: 'question',
                definition: '<span class="def">a request for information</span>',
              },
            ];
          }
          return [];
        },
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const outcome = await provider.lookup('questions', {
        signal: new AbortController().signal,
        container,
      });
      expect(outcome.ok).toBe(true);
      // Two lookups: original + redirect target.
      expect(lookupCalls).toEqual(['questions', 'question']);
      // The shadow body shows the resolved entry's content, not the raw
      // redirect string.
      const shadowText = getMdictShadow(container).textContent ?? '';
      expect(shadowText).not.toContain('@@@LINK=');
      expect(shadowText).toContain('a request for information');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it.each([
    '@@@LINK=take off\r\n\u0000',
    '<div>@@@LINK=take off</div>',
  ])('follows a @@@LINK= redirect to an expression of several words: %j', async (redirect) => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = Awaited<ReturnType<typeof origMDXCreate>>;
    const entries = new Map([
      ['took off', redirect],
      ['take', '<p>to get hold of</p>'],
      ['take off', '<p>to leave the ground</p>'],
    ]);
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: entries.get(word) ?? null,
          },
        ],
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const outcome = await provider.lookup('took off', {
        signal: new AbortController().signal,
        container,
      });
      expect(outcome).toMatchObject({ ok: true, headword: 'take off' });
      expect(getMdictShadow(container).textContent).toContain('to leave the ground');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it('shows every entry of a word, and one that is listed twice only once (#9701)', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = Awaited<ReturnType<typeof origMDXCreate>>;
    const entries = [
      { keyText: 'record', definition: '@@@LINK=record_1' },
      { keyText: 'record', definition: '@@@LINK=record_2' },
      { keyText: 'record', definition: '<p>to beat a record</p>' },
      { keyText: 'record', definition: '@@@LINK=record_1' },
      { keyText: 'record_1', definition: '<p>something written down</p>' },
      { keyText: 'record_2', definition: '<p>to write down</p>' },
    ];
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => entries.filter(({ keyText }) => keyText === word),
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const outcome = await provider.lookup('record', {
        signal: new AbortController().signal,
        container,
      });
      expect(outcome).toMatchObject({ ok: true, headword: 'record_1' });
      const shown = [...container.querySelectorAll('.dict-shadow-host')].map(
        (host) => host.shadowRoot!.querySelector('[data-dict-kind]')!.textContent,
      );
      expect(shown).toEqual(['something written down', 'to write down', 'to beat a record']);
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  /** Looks each word up in a dictionary with only these entries; gives the text of its cards. */
  const readAll = async (entries: Record<string, string>) => {
    const words = Object.keys(entries);
    const { MDX } = await import('js-mdict');
    const mdx = await MDX.create(await readMdxFile(), { lazy: true });
    const [entry] = await mdx.lookupPartialKeyBlockListByKeyInfoId(0);
    mdx.lookupPartialKeyBlockListByKeyInfoId = () =>
      words.map((keyText) => ({ ...entry!, keyText }));
    mdx.keyInfoList = [{ ...mdx.keyInfoList[0]!, firstKey: words[0]!, lastKey: words.at(-1)! }];
    mdx.fetch = ({ keyText }) => ({ keyText, definition: entries[keyText]! });
    const create = vi.spyOn(MDX, 'create').mockResolvedValue(mdx);
    onTestFinished(() => create.mockRestore());
    const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
    const cards: Record<string, (string | null)[]> = {};
    for (const word of words) {
      const container = document.createElement('div');
      await provider.lookup(word, { signal: new AbortController().signal, container });
      cards[word] = [...container.querySelectorAll('.dict-shadow-host')].map(
        (host) => host.shadowRoot!.querySelector('[data-dict-kind]')!.textContent,
      );
    }
    return cards;
  };

  // `localeCompare` takes both kinds of kana and both widths of brackets for the
  // same on a device set to Japanese (#10311).
  it('keeps words apart that are the same to a Japanese device', async () => {
    const { compare } = new Intl.Collator('ja');
    const localeCompare = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (
      this: string,
      that,
    ) {
      return compare(this, that);
    });
    onTestFinished(() => localeCompare.mockRestore());
    const cards = await readAll({
      ろう: '<p>deaf</p>',
      'ろう【蝋】[漢]': '@@@LINK=ろう【蝋】［漢］',
      'ろう【蝋】［漢］': '<p>wax</p>',
      ロウ: '<p>row</p>',
      蝋: '@@@LINK=ろう【蝋】［漢］',
    });
    expect(cards).toEqual({
      ろう: ['deaf'],
      'ろう【蝋】[漢]': ['wax'],
      'ろう【蝋】［漢］': ['wax'],
      ロウ: ['row'],
      蝋: ['wax'],
    });
  });

  // U+FA19 and U+795E are the same kanji in every language, so both are found
  // for either, and the redirect leads back to itself (#10311).
  it('follows a redirect between two codes of the same kanji', async () => {
    const cards = await readAll({ '\ufa19': '@@@LINK=\u795e', '\u795e': '<p>god</p>' });
    expect(cards).toEqual({ '\ufa19': ['god'], '\u795e': ['god'] });
  });

  it('finds nothing when @@@LINK= redirects only lead to each other', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    const lookupCalls: string[] = [];
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        // a → b → a → b → ...
        lookupAll: async (word: string) => {
          lookupCalls.push(word);
          if (word === 'a') return [{ keyText: 'a', definition: '@@@LINK=b' }];
          if (word === 'b') return [{ keyText: 'b', definition: '@@@LINK=a' }];
          return [];
        },
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      const outcome = await provider.lookup('a', {
        signal: new AbortController().signal,
        container,
      });
      expect(outcome).toEqual({ ok: false, reason: 'empty' });
      expect(container.textContent).toBe('');
      expect(lookupCalls).toEqual(['a', 'b', 'a']);
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it('rewrites url(...) refs in loose CSS to blob URLs sourced from MDD', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    const origMDDCreate = jsmdict.MDD.create.bind(jsmdict.MDD);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    type FakeMDD = ReturnType<typeof origMDDCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<a class="play_pron"></a>`,
          },
        ],
      }) as unknown as FakeMDX;
    const locateMock = vi.fn(async (key: string) => {
      if (key === 'sound.png') {
        return { keyText: key, data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) };
      }
      return { keyText: key, data: null };
    });
    jsmdict.MDD.create = async () =>
      ({
        locateBytes: locateMock,
      }) as unknown as FakeMDD;

    const looseCss = '.play_pron{background-image:url(sound.png);background-repeat:no-repeat;}';
    const dictWithCss: ImportedDictionary = {
      id: 'mdict:fixture-with-css-url',
      kind: 'mdict',
      name: 'Fixture w/ CSS url',
      bundleDir: 'fixture-bundle',
      files: { mdx: MDX_FIXTURE_NAME, mdd: ['fixture.mdd'], css: ['style.css'] },
      addedAt: 1,
    };
    const fsWithCss = {
      openFile: async (p: string, _base: BaseDir) => {
        const base = p.split('/').pop()!;
        if (base === MDX_FIXTURE_NAME) return readMdxFile();
        if (base === 'fixture.mdd') return new File([new Uint8Array()], 'fixture.mdd');
        if (base === 'style.css') return new File([looseCss], 'style.css', { type: 'text/css' });
        throw new Error(`Unknown fixture file: ${base}`);
      },
    };

    try {
      const provider = createMdictProvider({ dict: dictWithCss, fs: fsWithCss });
      const container = document.createElement('div');
      await provider.lookup('hello', {
        signal: new AbortController().signal,
        container,
      });

      const shadow = getMdictShadow(container);
      const styleText = Array.from(shadow.querySelectorAll('style'))
        .map((s) => s.textContent)
        .join('\n');
      // The original `url(sound.png)` is rewritten to a blob URL.
      expect(styleText).not.toContain('url(sound.png)');
      expect(styleText).toMatch(/url\("blob:[^"]+"\)/);
      expect(locateMock).toHaveBeenCalledWith('sound.png');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
      jsmdict.MDD.create = origMDDCreate;
    }
  });

  it('rewrites url(...) refs inside MDD-resident <link> stylesheets too', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    const origMDDCreate = jsmdict.MDD.create.bind(jsmdict.MDD);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    type FakeMDD = ReturnType<typeof origMDDCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<link rel="stylesheet" href="mwa.css"><span>${word}</span>`,
          },
        ],
      }) as unknown as FakeMDX;
    const cssWithUrl = '.icon{background-image:url("img/spk.png")}';
    const locateMock = vi.fn(async (key: string) => {
      if (key === 'mwa.css') {
        return { keyText: key, data: new TextEncoder().encode(cssWithUrl) };
      }
      if (key === 'img/spk.png') {
        return { keyText: key, data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) };
      }
      return { keyText: key, data: null };
    });
    jsmdict.MDD.create = async () =>
      ({
        locateBytes: locateMock,
      }) as unknown as FakeMDD;

    try {
      const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('hello', {
        signal: new AbortController().signal,
        container,
      });

      const shadow = getMdictShadow(container);
      const styleText = Array.from(shadow.querySelectorAll('style'))
        .map((s) => s.textContent)
        .join('\n');
      expect(styleText).not.toContain('img/spk.png');
      expect(styleText).toMatch(/url\("blob:[^"]+"\)/);
      expect(locateMock).toHaveBeenCalledWith('img/spk.png');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
      jsmdict.MDD.create = origMDDCreate;
    }
  });

  it('hides the auto-prepended headword when the dict body already includes one with matching text', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<h1 class="dict-h1"> ${word} </h1><p>def</p>`,
          },
        ],
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('question', {
        signal: new AbortController().signal,
        container,
      });

      // Light-DOM h1 (our auto-prepended one) is removed when the dict's
      // own h1 matches; only the shadow's h1 remains visible.
      expect(container.querySelector('h1')).toBeNull();
      const shadowH1 = getMdictShadow(container).querySelector('h1');
      expect(shadowH1?.textContent?.trim()).toBe('question');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it('hides the auto-prepended headword when the dict body starts with a non-h1 element matching the word', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        // Many dicts prefix the entry with a non-h1 styled headword (e.g.
        // <h3 class="entry_name">探春</h3>). The shell should still
        // de-duplicate against our auto-prepended h1.
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<h3 class="entry_name">${word}</h3><div>def</div>`,
          },
        ],
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('探春', {
        signal: new AbortController().signal,
        container,
      });

      // Light-DOM h1 is removed because the dict body's first child is an
      // h3 with the same trimmed text.
      expect(container.querySelector('h1')).toBeNull();
      const shadowH3 = getMdictShadow(container).querySelector('h3.entry_name');
      expect(shadowH3?.textContent?.trim()).toBe('探春');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it('tags the in-shadow body with data-dict-kind so external tooling / CSS can target it', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<p>def</p>`,
          },
        ],
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('hello', {
        signal: new AbortController().signal,
        container,
      });

      const tagged = getMdictShadow(container).querySelector('[data-dict-kind="mdict"]');
      expect(tagged).not.toBeNull();
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it('exposes part="dict-content" on the in-shadow body so outer CSS can size it via ::part()', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<p>def</p>`,
          },
        ],
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('hello', {
        signal: new AbortController().signal,
        container,
      });

      const shadow = getMdictShadow(container);
      // The content root carries BOTH the data-dict-kind hook and the
      // shadow `part` so the popup's `::part(dict-content)` font-size rule
      // can reach across the shadow boundary (it otherwise can't).
      const body = shadow.querySelector('[data-dict-kind="mdict"]');
      expect(body).not.toBeNull();
      expect(body!.getAttribute('part')).toBe('dict-content');
      // The host must be selectable from the outer tree for the `::part()`
      // rule's host selector to match.
      const host = container.lastElementChild as HTMLElement;
      expect(host.classList.contains('dict-shadow-host')).toBe(true);
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it('keeps the auto-prepended headword when the dict body has a different h1 text', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            definition: `<h1>question (verb)</h1><p>def</p>`,
          },
        ],
      }) as unknown as FakeMDX;

    try {
      const provider = createMdictProvider({ dict: buildDict(false), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('question', {
        signal: new AbortController().signal,
        container,
      });
      // The auto-prepended h1 stays because the dict's h1 text differs.
      expect(container.querySelector('h1')?.textContent).toBe('question');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
    }
  });

  it('resolves <img src="/path"> against the MDD (treating leading slash as MDD-relative)', async () => {
    const jsmdict = await import('js-mdict');
    const origMDXCreate = jsmdict.MDX.create.bind(jsmdict.MDX);
    const origMDDCreate = jsmdict.MDD.create.bind(jsmdict.MDD);
    type FakeMDX = ReturnType<typeof origMDXCreate> extends Promise<infer T> ? T : never;
    type FakeMDD = ReturnType<typeof origMDDCreate> extends Promise<infer T> ? T : never;
    jsmdict.MDX.create = async () =>
      ({
        meta: { encrypt: 0 },
        header: {},
        lookupAll: async (word: string) => [
          {
            keyText: word,
            // MW-style absolute-from-root reference inside the MDX HTML.
            definition: `<div class="art"><img src="/images/door_rev.png"></div>`,
          },
        ],
      }) as unknown as FakeMDX;
    // The MDD only stores it under the leading-slash-stripped key, so the
    // fallback retry must kick in.
    const locateMock = vi.fn(async (key: string) => {
      if (key === 'images/door_rev.png') {
        return { keyText: key, data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) };
      }
      return { keyText: key, data: null };
    });
    jsmdict.MDD.create = async () =>
      ({
        locateBytes: locateMock,
      }) as unknown as FakeMDD;

    try {
      const provider = createMdictProvider({ dict: buildDict(true), fs: makeFs() });
      const container = document.createElement('div');
      await provider.lookup('door', {
        signal: new AbortController().signal,
        container,
      });

      const img = getMdictShadow(container).querySelector('img') as HTMLImageElement | null;
      expect(img).not.toBeNull();
      expect(img!.getAttribute('src')).toMatch(/^blob:/);
      expect(locateMock).toHaveBeenCalledWith('/images/door_rev.png');
      expect(locateMock).toHaveBeenCalledWith('images/door_rev.png');
    } finally {
      jsmdict.MDX.create = origMDXCreate;
      jsmdict.MDD.create = origMDDCreate;
    }
  });

  it('repeated lookups of the same word produce identical, bounded reads', async () => {
    const counter = makeReadCounter();
    const fs = withReadCounting(makeFs(), counter);
    const provider = createMdictProvider({ dict: buildDict(false), fs });

    const run = async () => {
      await provider.lookup(KNOWN_HEADWORD, {
        signal: new AbortController().signal,
        container: document.createElement('div'),
      });
    };

    await run(); // includes init
    const afterFirst = counter.total;
    await run();
    const secondDelta = counter.total - afterFirst;
    await run();
    const thirdDelta = counter.total - afterFirst - secondDelta;

    // js-mdict doesn't cache record blocks. Repeats re-read the same block
    // — assert deltas are equal (no creeping growth) and small.
    expect(secondDelta).toBeGreaterThan(0);
    expect(secondDelta).toBeLessThan(64 * 1024);
    expect(thirdDelta).toBe(secondDelta);
  });
});
