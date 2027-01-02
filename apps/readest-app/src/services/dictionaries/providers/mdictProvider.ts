/**
 * MDict provider.
 *
 * Wraps the forked `js-mdict` `MDX` / `MDD` classes via `MDX.create(blob)` /
 * `MDD.create(blob)`. Both factories accept any `Blob` whose `slice(start,
 * end).arrayBuffer()` resolves the bytes — Readest's `NativeFile` (Tauri) and
 * `RemoteFile` (web) qualify, so initialization reads only header + key index
 * and lookups read exactly the slice they need.
 *
 * Resource resolution: when the rendered MDX HTML references images via
 * `<img src="...">`, the provider iterates the rendered DOM after insertion,
 * calls `mdd.locateBytes(key)` for each path, wraps the bytes in a Blob, and
 * replaces the `src` with `URL.createObjectURL(blob)`. The provider tracks
 * every URL it creates and revokes them in `dispose()`.
 *
 * Encrypted MDX is detected at `init()` (the constructor sets
 * `meta.encrypt`) and surfaces as `unsupported`.
 */
import { eventDispatcher } from '@/utils/event';
import { SILENCE_DATA } from '@/services/tts/TTSData';
import i18n from '@/i18n/i18n';
import { getDictStyles, liftDarkTextColors } from '@/utils/style';
import type { DictionaryProvider, ImportedDictionary } from '../types';
import type { DictionaryFileOpener } from './starDictProvider';

const _ = (key: string) => i18n.t(key, { defaultValue: key });

interface MDXLookupResult {
  keyText: string;
  definition: string | null;
}

interface MDXMeta {
  encrypt?: number;
}

interface MDXHeader {
  [key: string]: unknown;
}

interface MDXInstance {
  meta: MDXMeta;
  header: MDXHeader;
  lookupAll(word: string): MDXLookupResult[] | Promise<MDXLookupResult[]>;
  /** The blocks the sorted headwords are stored in, over a thousand in each. */
  keyInfoList: { firstKey: string; keyBlockInfoIndex: number }[];
  lookupPartialKeyBlockListByKeyInfoId(
    index: number,
  ): { keyText: string }[] | Promise<{ keyText: string }[]>;
  /** A headword as the file sorts it: without case, spaces and punctuation. */
  strip(key: string): string;
}

interface MDDInstance {
  locateBytes(
    key: string,
  ):
    | { keyText: string; data: Uint8Array | null }
    | Promise<{ keyText: string; data: Uint8Array | null }>;
}

export interface CreateMdictProviderArgs {
  dict: ImportedDictionary;
  fs: DictionaryFileOpener;
  /** Localized label override; defaults to the bundle name. */
  label?: string;
}

// Match real URL schemes (`http:`, `data:`, `blob:`, `file:`, …) and the
// protocol-relative `//host/...` form. A bare leading `/` is NOT skipped:
// MDX entries often reference resources via paths like `/images/foo.png`,
// which are intra-MDD relative paths (not document-absolute), so the
// resolver should still try them via `mdd.locateBytes`.
const IMG_SRC_PROTOCOL_RX = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const SOUND_HREF_RX = /^sound:\/\//i;
// `entry://word` is the canonical MDict cross-reference. `bword://word` is an
// alias used by some Babylon-derived dictionaries; both should re-look-up the
// target headword in the popup.
const ENTRY_HREF_RX = /^(?:entry|bword):\/\//i;

/**
 * Resolve `<img src="path">` references in the rendered HTML by reading bytes
 * from the companion `.mdd` file(s) and substituting object URLs. Returns the
 * URLs that were created so the caller can revoke them in `dispose()`.
 */
async function resolveImageResources(
  container: HTMLElement,
  mdds: MDDInstance[],
  signal: AbortSignal,
  trackedUrls: string[],
): Promise<void> {
  if (!mdds.length) return;
  const imgs = Array.from(container.querySelectorAll<HTMLImageElement>('img[src]'));
  if (!imgs.length) return;

  await Promise.all(
    imgs.map(async (img) => {
      if (signal.aborted) return;
      const src = img.getAttribute('src');
      if (!src || IMG_SRC_PROTOCOL_RX.test(src)) return;
      // Try the path as-is first; if the MDD doesn't have it, retry with
      // a single leading `/` stripped (some MDX bundles emit
      // `/images/foo.png` while the MDD stores `images/foo.png`).
      const candidates = src.startsWith('/') ? [src, src.slice(1)] : [src];
      for (const mdd of mdds) {
        for (const key of candidates) {
          try {
            const located = await mdd.locateBytes(key);
            if (signal.aborted) return;
            if (located.data) {
              const blob = new Blob([new Uint8Array(located.data)]);
              const url = URL.createObjectURL(blob);
              trackedUrls.push(url);
              img.setAttribute('src', url);
              return;
            }
          } catch (err) {
            console.warn('mdd.locateBytes failed for', key, err);
          }
        }
      }
    }),
  );
}

/**
 * Wire MDict-specific URL schemes inside the rendered HTML:
 *
 * - `sound://path.ext`  — audio resource in the companion `.mdd`. Click looks
 *   up the bytes via `MDD.locateBytes` (auto-normalized; raw path works) and
 *   plays them through an `Audio` element. The first successful lookup caches
 *   the blob URL on the anchor for subsequent clicks; URLs are tracked for
 *   revocation in `dispose()`. `.spx` (Speex) is short-circuited with a toast
 *   since no major browser decodes it.
 * - `entry://word` / `bword://word`  — cross-reference to another headword in
 *   the same dictionary. Click forwards to `ctx.onNavigate(word)`, which the
 *   shell turns into a re-lookup. URL-encoded targets (e.g. `entry://word%20here`)
 *   are decoded before forwarding.
 * - `entry://#anchor` (and a bare `#anchor`)  — jump to a section of the entry
 *   that is already rendered, which is how the part-of-speech switcher of
 *   Oxford-style dictionaries is built. Click scrolls to the target inside the
 *   card's shadow root; see {@link scrollToEntryFragment}.
 *
 * Other schemes (`http(s)://`, `file://`, etc.) bubble up and are handled by
 * the surrounding shell's container click delegation.
 */
/**
 * Resolve any `<link rel="stylesheet" href="X.css">` references in the
 * rendered MDX body against the companion `.mdd` bundle(s). Returns the CSS
 * text for each successfully-located stylesheet (ready to be injected as an
 * inline `<style>` inside the card's shadow root). The original `<link>`
 * elements are removed from the body so the browser doesn't try to fetch
 * them via the network.
 */
async function resolveMddStylesheets(
  body: HTMLElement,
  mdds: MDDInstance[],
  signal: AbortSignal,
): Promise<string[]> {
  const links = Array.from(body.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]'));
  const out: string[] = [];
  for (const link of links) {
    const href = link.getAttribute('href');
    link.remove();
    if (!href || !mdds.length) continue;
    for (const mdd of mdds) {
      try {
        const located = await mdd.locateBytes(href);
        if (signal.aborted) return out;
        if (located.data) {
          out.push(new TextDecoder('utf-8').decode(located.data));
          break;
        }
      } catch (err) {
        console.warn('mdd.locateBytes failed for stylesheet', href, err);
      }
    }
  }
  return out;
}

/**
 * Rewrite `url(path)` references in a stylesheet's text against the
 * companion `.mdd` bundle(s). Each non-protocol path is resolved to bytes
 * via `MDD.locateBytes` and replaced with a blob URL. Absolute URLs
 * (`http(s)://`, `data:`, `blob:`, leading `/`) are left untouched.
 *
 * Without this rewrite, relative urls inside an inlined `<style>` resolve
 * against the document base — which has no idea how to fetch the dict's
 * sound icon / background image / `@font-face` source from the MDD.
 */
const CSS_URL_RX = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]+?))\s*\)/g;
async function resolveCssUrls(
  cssText: string,
  mdds: MDDInstance[],
  signal: AbortSignal,
  trackedUrls: string[],
): Promise<string> {
  if (!mdds.length || !cssText.includes('url(')) return cssText;

  const paths = new Set<string>();
  for (const m of cssText.matchAll(CSS_URL_RX)) {
    const path = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!path) continue;
    if (IMG_SRC_PROTOCOL_RX.test(path)) continue;
    paths.add(path);
  }
  if (paths.size === 0) return cssText;

  const resolved = new Map<string, string>();
  await Promise.all(
    Array.from(paths).map(async (path) => {
      for (const mdd of mdds) {
        if (signal.aborted) return;
        try {
          const located = await mdd.locateBytes(path);
          if (signal.aborted) return;
          if (located.data) {
            const blob = new Blob([new Uint8Array(located.data)]);
            const url = URL.createObjectURL(blob);
            trackedUrls.push(url);
            resolved.set(path, url);
            return;
          }
        } catch (err) {
          console.warn('mdd.locateBytes failed for css url', path, err);
        }
      }
    }),
  );

  return cssText.replace(CSS_URL_RX, (match, dq, sq, unq) => {
    const path = ((dq ?? sq ?? unq ?? '') as string).trim();
    const url = resolved.get(path);
    return url ? `url("${url}")` : match;
  });
}

// Pattern for the audio-play handler used by Vocabulary.com-derived MDicts:
//
//   <img src="..." onclick="v0r.v(this,'E/BDAWTHU6YF46')" class="m">
//
// The first argument is the element itself; the second is the key into the
// companion MDD's audio store. The bundled `j.js` script (which we ignore for
// XSS reasons — never execute MDX-supplied JavaScript inside the shadow root)
// resolves that key to a path like `E/BDAWTHU6YF46.mp3` and plays it. We do
// the same lookup ourselves from a CSP-safe click handler.
const V0R_PLAY_RX = /v0r\.v\s*\(\s*this\s*,\s*['"]([^'"]+)['"]\s*\)/i;
const AUDIO_EXTS = ['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav'] as const;

// Audio bytes come out of the MDD with no MIME type, and a media element given
// a typeless blob URL refuses to decode it ("Format error") on WebKit, so the
// type has to be recovered from the resource path — the same constraint EPUB
// Media Overlays audio hits (see MediaOverlayClient).
const AUDIO_MIME_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  mp4: 'audio/mp4',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  webm: 'audio/webm',
};

const audioBlobFor = (path: string, data: Uint8Array<ArrayBuffer>): Blob =>
  new Blob([data], {
    type: AUDIO_MIME_TYPES[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'audio/mpeg',
  });

// One element for every dictionary pronunciation, module-scoped so the unlock
// outlives the card that triggered it. WebKit only lets a media element start
// from inside a user gesture, and reading the bytes out of the MDD is async: by
// the time they arrive the gesture window has closed and a freshly constructed
// `Audio` is rejected by the autoplay policy (#6018). Starting this element on
// a silent source *synchronously* in the click handler unlocks it; swapping
// `src` afterwards keeps playing on the already-unlocked element.
let dictAudio: HTMLAudioElement | null = null;

// Resolved audio blob URLs, keyed by the element that plays them. The MDX body
// is untrusted markup, so a URL parked in one of its attributes and read back
// out is attacker-supplied text by the time it reaches a media element; keeping
// the cache off the DOM keeps the value ours.
const resolvedAudioUrls = new WeakMap<Element, string>();

const primeDictAudio = (): HTMLAudioElement => {
  if (!dictAudio) {
    dictAudio = document.createElement('audio');
    dictAudio.preload = 'auto';
  }
  dictAudio.src = SILENCE_DATA;
  // jsdom's play() returns undefined; in browsers the promise rejects when the
  // src swap below aborts this load, which must not surface as an unhandled
  // rejection.
  (dictAudio.play() as Promise<void> | undefined)?.catch(() => {});
  return dictAudio;
};

const playDictAudio = (audio: HTMLAudioElement, url: string, label: string): void => {
  audio.src = url;
  (audio.play() as Promise<void> | undefined)?.catch((err) => {
    console.warn('Dictionary audio playback failed', label, err);
  });
};

/**
 * A pronunciation the rendered entry can play. The click handlers call these;
 * with "auto-play pronunciation" on (#6265) the entry's first one is also
 * fired as soon as it finishes rendering.
 *
 * Each trigger primes the shared element synchronously before its first
 * `await`, so calling it straight out of a click handler keeps the WebKit
 * user-gesture unlock (#6018) intact. It resolves `true` only once playback
 * has actually started, so auto-play can move on to the next candidate when a
 * control's recording turns out to be missing from the MDD.
 */
interface AudioCandidate {
  /** The control that plays it — the sort key for document order. */
  el: Element;
  play: () => Promise<boolean>;
}

/**
 * The two wiring passes each sweep the whole entry, so their candidates
 * interleave in the markup even though the arrays don't. Sorting by DOM
 * position is what makes "the entry's first pronunciation" mean the first one
 * a reader sees, whichever mechanism the dictionary used for it.
 */
const inDocumentOrder = (candidates: AudioCandidate[]): AudioCandidate[] =>
  [...candidates].sort((a, b) =>
    a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );

async function wireMdictAudioOnclick(
  container: HTMLElement,
  mdds: MDDInstance[],
  trackedUrls: string[],
  audioCandidates: AudioCandidate[],
): Promise<void> {
  // Note: we deliberately leave `<script>` tags and other inline `onclick`
  // attributes in place. innerHTML parsing does NOT execute scripts, and
  // inline handlers attached via attributes only fire when the element is
  // actually clicked — most dictionaries' MDX layouts include them only to
  // power their own helper JS (which we never load) and leaving them alone
  // avoids touching CSS rules that depend on attribute presence
  // (`[onclick]`, `:empty` interactions, etc.). Only the audio-play
  // pattern below gets rewritten so the icon actually does something.
  const elements = Array.from(container.querySelectorAll<HTMLElement>('[onclick]'));
  for (const el of elements) {
    const onclick = el.getAttribute('onclick') ?? '';
    const playMatch = onclick.match(V0R_PLAY_RX);
    if (!playMatch || !mdds.length) continue;
    const key = playMatch[1]!.trim();
    if (!key) continue;

    // Drop the inline handler ONLY for the v0r.v audio call we're about to
    // replace. The dict's `j.js` isn't loaded inside the shadow root, so the
    // original handler would throw `ReferenceError: v0r is not defined` on
    // every click; our listener handles the playback instead.
    el.removeAttribute('onclick');

    el.style.cursor ||= 'pointer';
    const play = async (): Promise<boolean> => {
      const audio = primeDictAudio();

      let url = resolvedAudioUrls.get(el);
      if (!url) {
        // Candidate paths: vocabulary.com's MDD stores audio as
        // `<KEY>.mp3` (with `/` -> `\` normalisation handled inside
        // js-mdict's `locate` step). Other Vocabulary-derived packs use a
        // leading `audio/` directory. Try each in order; first hit wins.
        const candidates: string[] = [];
        for (const ext of AUDIO_EXTS) candidates.push(`${key}${ext}`, `audio/${key}${ext}`);
        console.log(
          `[MDD-AUDIO] probe key=${key} candidates=${candidates.length} mdds=${mdds.length}`,
        );
        outer: for (const path of candidates) {
          for (let i = 0; i < mdds.length; i++) {
            const mdd = mdds[i]!;
            try {
              const t = performance.now();
              const located = await mdd.locateBytes(path);
              const dt = (performance.now() - t).toFixed(0);
              if (located.data) {
                console.log(
                  `[MDD-AUDIO] HIT path="${path}" mdd[${i}] ${dt}ms bytes=${located.data.byteLength}`,
                );
                url = URL.createObjectURL(audioBlobFor(path, new Uint8Array(located.data)));
                trackedUrls.push(url);
                resolvedAudioUrls.set(el, url);
                break outer;
              } else {
                console.log(`[MDD-AUDIO] miss path="${path}" mdd[${i}] ${dt}ms`);
              }
            } catch (err) {
              console.warn(
                `[MDD-AUDIO] error path="${path}" mdd[${i}]:`,
                (err as Error).message ?? err,
              );
            }
          }
        }
        if (!url) {
          console.warn(`[MDD-AUDIO] not found for key=${key} after ${candidates.length} probes`);
        }
      } else {
        console.log(`[MDD-AUDIO] cache hit key=${key}`);
      }
      if (!url) return false;
      playDictAudio(audio, url, key);
      return true;
    };
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void play();
    });
    audioCandidates.push({ el, play });
  }
}

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * Jump to a fragment target inside the entry that is already rendered. MDict
 * writes in-entry links as `entry://#anchor` (or a bare `#anchor`), which the
 * part-of-speech switcher of Oxford-style dictionaries uses (#6018). The browser
 * can't perform this jump itself: the body lives in a shadow root, which
 * document fragment navigation never enters.
 */
const scrollToEntryFragment = (root: ParentNode, frag: string): void => {
  let target: Element | null = null;
  try {
    target = root.querySelector(`#${CSS.escape(frag)}`);
  } catch {
    target = null;
  }
  // MDX bodies predate `id` and commonly mark sections with `<a name="...">`.
  target ??=
    Array.from(root.querySelectorAll('a[name]')).find((a) => a.getAttribute('name') === frag) ??
    null;
  target?.scrollIntoView({ block: 'start' });
};

function wireMdxAnchors(
  container: HTMLElement,
  mdds: MDDInstance[],
  trackedUrls: string[],
  onNavigate: ((word: string) => void) | undefined,
  audioCandidates: AudioCandidate[],
): void {
  const anchors = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href]'));
  for (const anchor of anchors) {
    const raw = anchor.getAttribute('href') ?? '';

    if (SOUND_HREF_RX.test(raw)) {
      if (!mdds.length) continue;
      const path = raw.replace(SOUND_HREF_RX, '').trim();
      if (!path) continue;
      // Speex (`.spx`) was deprecated by Xiph in 2012 in favor of Opus and is
      // no longer decoded by any major browser. A click says so with a toast;
      // auto-play stays silent rather than nagging on every lookup.
      const isSpeex = /\.spx$/i.test(path);
      const play = async (): Promise<boolean> => {
        const audio = primeDictAudio();
        let url = resolvedAudioUrls.get(anchor);
        if (!url) {
          for (const mdd of mdds) {
            try {
              const located = await mdd.locateBytes(path);
              if (located.data) {
                url = URL.createObjectURL(audioBlobFor(path, new Uint8Array(located.data)));
                trackedUrls.push(url);
                resolvedAudioUrls.set(anchor, url);
                break;
              }
            } catch (err) {
              console.warn('mdd.locateBytes failed for sound', path, err);
            }
          }
        }
        if (!url) return false;
        playDictAudio(audio, url, path);
        return true;
      };
      anchor.addEventListener('click', (e) => {
        e.preventDefault();
        // Stop bubbling so the parent card's tap-to-expand handler doesn't fire.
        e.stopPropagation();
        if (isSpeex) {
          eventDispatcher.dispatch('toast', {
            type: 'warning',
            timeout: 4000,
            message: _(
              "This audio can't play here — the dictionary uses an outdated format. Try one with Opus, MP3, or WAV audio.",
            ),
          });
          return;
        }
        void play();
      });
      if (!isSpeex) audioCandidates.push({ el: anchor, play });
      continue;
    }

    if (ENTRY_HREF_RX.test(raw) || raw.startsWith('#')) {
      const rest = raw.startsWith('#') ? raw : raw.replace(ENTRY_HREF_RX, '');
      const hashAt = rest.indexOf('#');
      const target = safeDecode(hashAt < 0 ? rest : rest.slice(0, hashAt)).trim();
      const frag = hashAt < 0 ? '' : safeDecode(rest.slice(hashAt + 1)).trim();

      // No headword before the `#`: the target is a section of the entry that
      // is already rendered, so jump to it instead of looking the fragment up
      // as a headword.
      if (!target) {
        if (!frag) continue;
        anchor.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          // Wiring runs before the body is moved into the card's shadow root,
          // so resolve the search root from the anchor at click time.
          scrollToEntryFragment((anchor.getRootNode() as ParentNode) ?? container, frag);
        });
        continue;
      }

      if (!onNavigate) continue;
      anchor.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onNavigate(target);
      });
    }
  }
}

export const createMdictProvider = ({
  dict,
  fs,
  label,
}: CreateMdictProviderArgs): DictionaryProvider => {
  let mdx: MDXInstance | null = null;
  let mdds: MDDInstance[] = [];
  let initPromise: Promise<void> | null = null;
  let initError: Error | null = null;
  const trackedUrls: string[] = [];
  // Loose .css files imported alongside the .mdx/.mdd. Read once at init,
  // injected into every card's shadow root at lookup time.
  let looseStylesheets: string[] = [];

  const initOnce = async (): Promise<void> => {
    if (mdx) return;
    if (initError) throw initError;
    if (!initPromise) {
      initPromise = (async () => {
        const { MDX, MDD } = (await import('js-mdict')) as {
          MDX: {
            create(file: Blob, options?: { lazy?: boolean }): Promise<MDXInstance>;
          };
          MDD: {
            create(file: Blob, options?: { lazy?: boolean }): Promise<MDDInstance>;
          };
        };

        if (!dict.files.mdx) {
          throw new Error('MDict bundle is missing the .mdx file');
        }
        const mdxFile = await fs.openFile(`${dict.bundleDir}/${dict.files.mdx}`, 'Dictionaries');
        let mdxInst: MDXInstance;
        try {
          // Lazy mode: skip the upfront decompress-every-key-block + sort
          // that costs ~80 s on a 250 MB MDX. Lookups decode only the
          // relevant key block on demand (~tens of ms each).
          mdxInst = await MDX.create(mdxFile, { lazy: true });
        } catch (err) {
          const message = (err as Error).message ?? String(err);
          if (/encrypted file|user identification/i.test(message)) {
            throw Object.assign(
              new Error(
                'This MDX is registered to a specific user (record-block encryption); passcode-protected dictionaries are not supported.',
              ),
              { unsupported: true },
            );
          }
          throw err;
        }
        // `meta.encrypt` is a bitmap. Bit 0 (record block encryption) needs a
        // user passcode and isn't implemented by js-mdict. Bit 1 (key info
        // block) is handled transparently via the ripemd128-based mdxDecrypt
        // — those dictionaries are fully usable.
        if ((mdxInst.meta?.encrypt ?? 0) & 1) {
          throw Object.assign(
            new Error(
              'This MDX is registered to a specific user (record-block encryption); passcode-protected dictionaries are not supported.',
            ),
            { unsupported: true },
          );
        }
        const mddNames = dict.files.mdd ?? [];
        const mddInsts: MDDInstance[] = [];
        for (const name of mddNames) {
          try {
            const mddFile = await fs.openFile(`${dict.bundleDir}/${name}`, 'Dictionaries');
            // MDD is eager: js-mdict's lazy binary-search on the per-block
            // envelope uses `comp` (localeCompare), which doesn't match the
            // MDD's native byte-sorted storage order. That mismatch makes
            // resource lookups (`sound.png`, `<KEY>.mp3`, …) miss even when
            // the file is present, breaking icons / audio. MDDs are smaller
            // than MDXs (a few MB to a few hundred MB for audio packs) and
            // the eager init was already fast enough — only the MDX side
            // (millions of headwords) actually needed lazy.
            mddInsts.push(await MDD.create(mddFile));
          } catch (err) {
            console.warn('Failed to open MDD resource bundle', name, err);
          }
        }
        const cssNames = dict.files.css ?? [];
        const cssTexts: string[] = [];
        // Resolve `url(...)` refs against the MDDs once at init: loose CSS
        // files are read once and re-injected on every lookup, so doing the
        // rewrite here keeps the per-lookup work minimal and the tracked
        // blob URLs stable across the provider's lifetime.
        const initSignal = new AbortController().signal;
        for (const name of cssNames) {
          try {
            const cssFile = await fs.openFile(`${dict.bundleDir}/${name}`, 'Dictionaries');
            const raw = await cssFile.text();
            const resolved = await resolveCssUrls(raw, mddInsts, initSignal, trackedUrls);
            cssTexts.push(resolved);
          } catch (err) {
            console.warn('Failed to read loose stylesheet', name, err);
          }
        }
        mdx = mdxInst;
        mdds = mddInsts;
        looseStylesheets = cssTexts;
      })().catch((err) => {
        initError = err instanceof Error ? err : new Error(String(err));
        initPromise = null;
        throw initError;
      });
    }
    return initPromise;
  };

  return {
    id: dict.id,
    kind: 'mdict',
    label: label ?? dict.name,
    async lookup(word, ctx) {
      try {
        await initOnce();
      } catch (err) {
        const e = err as { unsupported?: boolean; message?: string };
        if (e.unsupported) {
          return { ok: false, reason: 'unsupported', message: e.message };
        }
        return {
          ok: false,
          reason: 'error',
          message: `Failed to load dictionary: ${(err as Error).message}`,
        };
      }
      if (ctx.signal.aborted) return { ok: false, reason: 'error', message: 'aborted' };
      if (!mdx) return { ok: false, reason: 'error', message: 'MDX not initialized' };

      try {
        // Follow MDict `@@@LINK=<target>` content-level redirects: the
        // looked-up entry's "definition" is sometimes just the literal
        // string `@@@LINK=question` pointing at the canonical headword.
        // Each target is followed once: two spellings that count as the same
        // word, such as two codes of one kanji, are found together, and the one
        // that redirects leads back to both.
        //
        // Detection is intentionally loose. Real-world variants we have seen:
        //   `@@@LINK=question`              plain
        //   `@@@LINK=question\r\n`            Windows newline
        //   `@@@LINK=question\u0000`           trailing NUL
        //   `<div>@@@LINK=question</div>`   wrapped in markup by some bundles
        // Use the DOM as a tolerant tag-stripper, then look for the prefix.
        const redirectScratch = document.createElement('div');
        const extractRedirect = (def: string | null): string | null => {
          if (!def) return null;
          redirectScratch.innerHTML = def;
          const text = (redirectScratch.textContent ?? '').trim();
          if (!text.startsWith('@@@LINK=')) return null;
          // Stop at the end of the line, which can be a carriage return or a
          // NUL. A space belongs to the target: `@@@LINK=take off`.
          const target = text
            .slice('@@@LINK='.length)
            .split(/[\r\n\u0000]/)[0]!
            .trim();
          return target || null;
        };

        const followed = new Set<string>();
        const readEntries = async (key: string): Promise<MDXLookupResult[]> => {
          const entries: MDXLookupResult[] = [];
          for (const entry of await mdx!.lookupAll(key)) {
            if (ctx.signal.aborted) break;
            const target = extractRedirect(entry.definition);
            if (!target) entries.push(entry);
            else if (!followed.has(target)) {
              followed.add(target);
              entries.push(...(await readEntries(target)));
            }
          }
          return entries;
        };
        // Redirects can lead to the same entry more than once.
        const entries = (await readEntries(word)).filter(
          ({ definition }, i, all) =>
            definition && all.findIndex((other) => other.definition === definition) === i,
        );
        if (ctx.signal.aborted) return { ok: false, reason: 'error', message: 'aborted' };
        if (!entries.length) return { ok: false, reason: 'empty' };

        const playable: AudioCandidate[] = [];
        for (const result of entries) {
          // Headword stays in light DOM so the app's Tailwind classes apply.
          const headword = document.createElement('h1');
          headword.textContent = result.keyText || word;
          headword.className = 'text-lg font-bold not-first:mt-4';
          ctx.container.appendChild(headword);

          // Build the body off-DOM so resource resolution + link wiring can
          // run before we move the tree into the shadow root. Tag the body
          // with `data-dict-kind="mdict"` so app-level CSS or external
          // tooling can target dict-rendered content distinct from the host's
          // surrounding chrome.
          const body = document.createElement('div');
          body.dataset['dictKind'] = dict.kind;
          // Expose the content root as a shadow `part` (#4443). The MDict body
          // lives inside a shadow root, so the popup's font-size rule can't
          // reach it with an ordinary descendant selector — `::part(dict-content)`
          // is the only hook that crosses the boundary. The matching host class
          // (`dict-shadow-host`, set below) is the selector subject for that rule.
          body.setAttribute('part', 'dict-content');
          body.innerHTML = result.definition!;

          await resolveImageResources(body, mdds, ctx.signal, trackedUrls);
          const rawMddStylesheets = await resolveMddStylesheets(body, mdds, ctx.signal);
          if (ctx.signal.aborted) return { ok: false, reason: 'error', message: 'aborted' };
          // Rewrite any `url(...)` refs inside MDD-resident stylesheets so
          // their relative paths (e.g. `url(sound.png)`) point at blob URLs
          // backed by the MDD instead of failing against the document base.
          const mddStylesheets = await Promise.all(
            rawMddStylesheets.map((css) => resolveCssUrls(css, mdds, ctx.signal, trackedUrls)),
          );
          if (ctx.signal.aborted) return { ok: false, reason: 'error', message: 'aborted' };
          // Pronunciations this entry can play (#6265). Each pass appends its
          // own finds; `inDocumentOrder` reconciles them at auto-play time.
          const audioCandidates: AudioCandidate[] = [];
          wireMdxAnchors(body, mdds, trackedUrls, ctx.onNavigate, audioCandidates);
          // Some MDicts (notably Vocabulary.com-derived ones) wire audio
          // playback through inline `onclick="v0r.v(this,'KEY')"` handlers
          // that depend on the dict's own `j.js` script. We never run
          // MDX-supplied JS inside the shadow root (XSS surface), so parse
          // the audio key ourselves and bind a CSP-safe replacement.
          await wireMdictAudioOnclick(body, mdds, trackedUrls, audioCandidates);

          // Attach a shadow root to a dedicated host so the dict's CSS (loose
          // .css files imported alongside + `<link>` references resolved from
          // the MDD) is scoped to this card and cannot leak between dicts or
          // into the app's layout. Click events still bubble naturally so the
          // `sound://` / `entry://` / external-link delegation keeps working.
          const shadowHost = document.createElement('div');
          // `dict-shadow-host` is the stable host selector the popup's
          // `::part(dict-content)` font-size rule targets (#4443).
          shadowHost.className = 'dict-shadow-host mt-2 text-sm';
          ctx.container.appendChild(shadowHost);
          const shadow = shadowHost.attachShadow({ mode: 'open' });
          // Baseline app-level styles first (theme-aware blend rules for
          // icons, etc.), then the dict's own loose CSS, then any
          // MDD-resident stylesheets the MDX referenced via `<link>`.
          // Cascade order matches authoring order.
          const dictStyles = getDictStyles(ctx.bg ?? '', ctx.fg ?? '', !!ctx.isDarkMode);
          const allStylesheets = [dictStyles, ...looseStylesheets, ...mddStylesheets];
          for (const cssText of allStylesheets) {
            if (!cssText) continue;
            const style = document.createElement('style');
            style.textContent = cssText;
            shadow.appendChild(style);
          }
          shadow.appendChild(body);
          // The dict's colors are authored for a light page (#6618).
          if (ctx.isDarkMode) liftDarkTextColors(body);

          // Hide our auto-prepended headword when the dict's own rendering
          // already ships one with the same text. Many dicts put a large
          // styled `<h1>` at the top of every entry; others use `<h3>`,
          // `<dt>`, or a custom-tagged element (the 探春 dict uses
          // `<h3 class="entry_name">`). We match in two complementary ways:
          //   1. The body's very first element child (catches non-h1 leads).
          //   2. Any `<h1>` anywhere in the shadow (catches dicts that
          //      prefix the entry with a wrapper div before the headword,
          //      e.g. Webster's `<div class="jumpcontent">` then h1).
          const ourTitle = (headword.textContent ?? '').trim();
          if (ourTitle) {
            const matchesText = (el: Element) => (el.textContent ?? '').trim() === ourTitle;
            const firstChild = body.firstElementChild;
            const dup =
              (!!firstChild && matchesText(firstChild)) ||
              Array.from(shadow.querySelectorAll('h1')).some(matchesText);
            if (dup) headword.remove();
          }
          playable.push(...inDocumentOrder(audioCandidates));
        }

        // Speak the entry without waiting for a tap on the speaker (#6265).
        // Not awaited: the card should paint while the audio is read out of
        // the MDD. On WebKit this only makes a sound once the shared element
        // has been unlocked by a real tap (the autoplay policy rejects it
        // otherwise, which `playDictAudio` logs and swallows).
        // A control's recording can be absent from the MDD, so walk the
        // entry until one actually starts rather than giving up on the first.
        if (ctx.autoPlayPronunciation && playable.length) {
          void (async () => {
            for (const candidate of playable) {
              if (ctx.signal.aborted) return;
              if (await candidate.play()) return;
            }
          })();
        }

        return { ok: true, headword: entries[0]!.keyText, sourceLabel: dict.name };
      } catch (err) {
        return {
          ok: false,
          reason: 'error',
          message: (err as Error).message,
        };
      }
    },
    async headwordsNear(word) {
      await initOnce();
      const { keyInfoList } = mdx!;
      const key = mdx!.strip(word);
      const after = keyInfoList.findIndex(({ firstKey }) => mdx!.strip(firstKey) > key);
      const index = (after < 0 ? keyInfoList.length : after) - 1;
      // The word can belong at the edge of its block, so read the ones around it too.
      const blocks = await Promise.all(
        keyInfoList
          .slice(Math.max(0, index - 1), index + 2)
          .map((block) => mdx!.lookupPartialKeyBlockListByKeyInfoId(block.keyBlockInfoIndex)),
      );
      return blocks.flat().map(({ keyText }) => keyText);
    },
    dispose() {
      for (const url of trackedUrls) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore — already revoked or ephemeral environment without object URLs
        }
      }
      trackedUrls.length = 0;
    },
  };
};
