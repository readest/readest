// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

// Audio must never be relayed through Readest's own proxy: an audiobook is
// hundreds of MB of the user's private, self-hosted library, and a shared
// deployment has no business carrying it. These tests pin that policy.
vi.mock('@/app/opds/utils/opdsReq', () => ({
  needsProxy: (url: string) => url.startsWith('http') && h.isWeb,
  probeAuth: async () => h.probeImpl(),
  createBasicAuth: (u: string, p: string) => 'Basic ' + btoa(`${u}:${p}`),
  withOriginSuppressed: (v: Record<string, string>) => v,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({ settings: { opdsCatalogs: h.catalog ? [h.catalog] : [] } }),
  },
}));

const h = vi.hoisted(() => ({
  isWeb: false,
  probeImpl: (): string | null => null,
  catalog: undefined as Record<string, unknown> | undefined,
}));

const { buildOpdsAudioUrl, canStreamOpdsAudio, needsAudioAuth, opdsAudioBlocker } = await import(
  '@/services/opds/audioStream'
);

const CATALOG = 'https://books.example.com/opds/7/download?fileId=8';
const ORIGIN = 'https://books.example.com';
const open = {
  authHeader: null,
  customHeaders: {},
  hasCredentials: false,
  origin: ORIGIN,
  allowSelfSignedCert: false,
};
const authed = {
  authHeader: 'Basic abc',
  customHeaders: {},
  hasCredentials: true,
  origin: ORIGIN,
  allowSelfSignedCert: false,
};
const headered = {
  authHeader: null,
  customHeaders: { 'CF-Access-Client-Id': 'x' },
  hasCredentials: false,
  origin: ORIGIN,
  allowSelfSignedCert: false,
};

describe('buildOpdsAudioUrl', () => {
  it('always hands back the catalog URL, never a proxied one', () => {
    h.isWeb = true;
    expect(buildOpdsAudioUrl(CATALOG)).toBe(CATALOG);
    h.isWeb = false;
    expect(buildOpdsAudioUrl(CATALOG)).toBe(CATALOG);
  });
});

describe('needsAudioAuth', () => {
  it('counts custom headers as credentials, not just basic auth', () => {
    expect(needsAudioAuth(open)).toBe(false);
    expect(needsAudioAuth(authed)).toBe(true);
    expect(needsAudioAuth(headered)).toBe(true);
  });
});

describe('canStreamOpdsAudio', () => {
  it('streams only what the media element can fetch unaided', () => {
    expect(canStreamOpdsAudio(open)).toBe(true);
    expect(canStreamOpdsAudio(authed)).toBe(false);
  });
});

describe('opdsAudioBlocker', () => {
  it('blocks an authenticated catalog on web, where no route remains', () => {
    h.isWeb = true;
    expect(opdsAudioBlocker(CATALOG, authed)).toBe('web-auth');
    expect(opdsAudioBlocker(CATALOG, headered)).toBe('web-auth');
  });

  it('allows an open catalog on web -- the element fetches it directly', () => {
    h.isWeb = true;
    expect(opdsAudioBlocker(CATALOG, open)).toBeNull();
  });

  it('allows an authenticated catalog on native, which can fetch with headers', () => {
    h.isWeb = false;
    expect(opdsAudioBlocker(CATALOG, authed)).toBeNull();
  });
});

// #6224: the catalog's stored OPDS credentials must be what decides the
// playback path. If a probe fails -- or the user saved only a username -- we
// must NOT fall through to an unauthenticated request: the server answers 401
// and the WebView pops its own Basic-auth dialog, asking the user for
// credentials they already entered when adding the catalog.
describe('resolveOpdsAudioAuth credential handling', () => {
  const load = async (catalog: Record<string, unknown> | undefined) => {
    vi.resetModules();
    h.catalog = catalog;
    return (await import('@/services/opds/audioStream')).resolveOpdsAudioAuth(
      'cat-1',
      'https://books.example.com/opds/7/download',
    );
  };

  it('still authenticates when the auth probe throws', async () => {
    h.probeImpl = () => {
      throw new Error('network down');
    };
    const auth = await load({ id: 'cat-1', url: CATALOG, username: 'u', password: 'p' });

    expect(auth.authHeader).toBe('Basic ' + btoa('u:p'));
    expect(needsAudioAuth(auth)).toBe(true);
  });

  it('still authenticates when only a username is stored', async () => {
    h.probeImpl = () => null;
    const auth = await load({ id: 'cat-1', url: CATALOG, username: 'u', password: '' });

    expect(auth.authHeader).toBeTruthy();
    expect(needsAudioAuth(auth)).toBe(true);
  });

  it('leaves a genuinely open catalog unauthenticated', async () => {
    h.probeImpl = () => null;
    const auth = await load({ id: 'cat-1', url: CATALOG });

    expect(auth.authHeader).toBeNull();
    expect(needsAudioAuth(auth)).toBe(false);
  });

  // #8711: a catalog signed in through its OPDS Authentication Document.
  // Its saved username and password would replace the token with Basic.
  it("sends a signed-in catalog's token with every track, not its password", async () => {
    h.probeImpl = () => 'Basic ' + btoa('u:p');
    const auth = await load({
      id: 'cat-1',
      url: CATALOG,
      username: 'u',
      password: 'p',
      accessToken: 'AT',
    });

    expect(auth.customHeaders['Authorization']).toBe('Bearer AT');
    expect(auth.authHeader).toBeNull();
    expect(needsAudioAuth(auth)).toBe(true);
  });
});

// Duration must come from the file header when it can: the media-element probe
// downloads whole tracks on a server that ignores Range, which is what made a
// 12-part audiobook cost 284 MB before the first second played (#6224).
describe('probeAudioDurationFromHead', () => {
  // MPEG1 Layer III, 64 kbps, 44.1 kHz, mono -- a LibriVox chapter's shape.
  const head = new Uint8Array([0xff, 0xfb, 0x50, 0xc0, ...new Array(2048).fill(0)]);

  const respond = (init: { status: number; headers: Record<string, string>; stream?: boolean }) =>
    ({
      ok: true,
      status: init.status,
      headers: { get: (k: string) => init.headers[k] ?? init.headers[k.toLowerCase()] ?? null },
      body: init.stream
        ? {
            getReader: () => {
              let sent = false;
              return {
                read: async () => {
                  if (sent) return { done: true };
                  sent = true;
                  return { done: false, value: head };
                },
              };
            },
          }
        : null,
      arrayBuffer: async () => head.buffer,
    }) as unknown as Response;

  it('reads the duration from a ranged response without downloading the file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        respond({
          status: 206,
          headers: { 'Content-Range': 'bytes 0-16383/31255480' },
          stream: true,
        }),
      ),
    );
    const { probeAudioDurationFromHead } = await import('@/services/opds/audioStream');

    const seconds = await probeAudioDurationFromHead('http://host/a.mp3', open);

    // 31255480 bytes at 64 kbps is ~3907s, which is what ffprobe reports.
    expect(seconds).toBeGreaterThan(3890);
    expect(seconds).toBeLessThan(3920);
    vi.unstubAllGlobals();
  });

  it('refuses to buffer a whole track when the server ignores Range', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        respond({ status: 200, headers: { 'Content-Length': '31255480' }, stream: false }),
      ),
    );
    const { probeAudioDurationFromHead } = await import('@/services/opds/audioStream');

    // No stream to stop and no range honoured: give up rather than pull 30 MB.
    expect(Number.isNaN(await probeAudioDurationFromHead('http://host/a.mp3', open))).toBe(true);
    vi.unstubAllGlobals();
  });
});

// The MP3 header shortcut reads any bytes as MP3. Samples in a WAV, M4B or OGG
// can happen to look like an MP3 frame header, which gave a 2-minute WAV a
// length of 47 s (#9299).
describe('probeAudioDurations', () => {
  // A WAV whose first samples happen to read as an MPEG1 Layer III frame
  // header (FF FB 50 C0).
  const wavHead = new Uint8Array([
    ...[0x52, 0x49, 0x46, 0x46, 0x24, 0x4c, 0x1d, 0x00, 0x57, 0x41, 0x56, 0x45],
    ...[0x64, 0x61, 0x74, 0x61, 0x00, 0x4c, 0x1d, 0x00],
    ...[0xff, 0xfb, 0x50, 0xc0, ...new Array(2048).fill(0)],
  ]);

  /** A media element that reports `duration` once its metadata loads. */
  class FakeAudio extends EventTarget {
    static duration = 120;
    preload = '';
    duration = NaN;
    set src(_url: string) {
      queueMicrotask(() => {
        this.duration = FakeAudio.duration;
        this.dispatchEvent(new Event('loadedmetadata'));
      });
    }
    removeAttribute() {}
    load() {}
  }

  it("takes a non-MP3 track's length from the media element, not the MP3 header", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 206,
        headers: { get: (k: string) => (k === 'Content-Range' ? 'bytes 0-16383/1920044' : null) },
        body: {
          getReader: () => {
            let sent = false;
            return {
              read: async () => {
                if (sent) return { done: true };
                sent = true;
                return { done: false, value: wavHead };
              },
            };
          },
        },
      })),
    );
    vi.stubGlobal('Audio', FakeAudio);
    const { probeAudioDurations } = await import('@/services/opds/audioStream');

    const durations = await probeAudioDurations(
      ['http://host/b.wav'],
      [{ href: 'http://host/b.wav', auth: open, mimeType: 'audio/wav' }],
    );

    expect(durations).toEqual([120]);
    vi.unstubAllGlobals();
  });
});

// A feed is remote data: an entry can point its acquisition link at any host,
// and the catalog's password or Cloudflare Access headers must not follow it
// there.
describe('credential scoping', () => {
  type Init = { headers: Record<string, string>; cache?: RequestCache };
  const capture = () => {
    const calls: ({ url: string } & Init)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: Init) => {
        calls.push({ url, headers: init.headers, cache: init.cache });
        return {
          ok: true,
          status: 206,
          headers: { get: () => null },
          body: null,
          arrayBuffer: async () => new Uint8Array(0).buffer,
        } as unknown as Response;
      }),
    );
    return calls;
  };

  it('sends the catalog credentials to the catalog itself', async () => {
    const calls = capture();
    const { fetchOpdsAudioBlob } = await import('@/services/opds/audioStream');

    await fetchOpdsAudioBlob(CATALOG, authed, 'audio/mpeg');

    expect(calls[0]!.headers['Authorization']).toBe('Basic abc');
    // A whole track, which the service worker must not keep a copy of.
    expect(calls[0]!.cache).toBe('no-store');
    vi.unstubAllGlobals();
  });

  it('withholds them from a track hosted somewhere else', async () => {
    const calls = capture();
    const { fetchOpdsAudioBlob } = await import('@/services/opds/audioStream');

    await fetchOpdsAudioBlob('https://evil.example.net/track.mp3', authed, 'audio/mpeg');

    expect(calls[0]!.headers['Authorization']).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('withholds custom headers from a foreign origin too', async () => {
    const calls = capture();
    const { probeAudioDurationFromHead } = await import('@/services/opds/audioStream');

    await probeAudioDurationFromHead('https://evil.example.net/track.mp3', headered);

    expect(calls[0]!.headers['CF-Access-Client-Id']).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('relaxes TLS checks only for the catalog that allows self-signed certs', async () => {
    const inits: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: Record<string, unknown>) => {
        inits.push(init);
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) } as unknown as Response;
      }),
    );
    const { fetchOpdsAudioBlob } = await import('@/services/opds/audioStream');
    const lenient = { ...authed, allowSelfSignedCert: true };

    await fetchOpdsAudioBlob(CATALOG, { ...authed, allowSelfSignedCert: false }, 'audio/mpeg');
    await fetchOpdsAudioBlob(CATALOG, lenient, 'audio/mpeg');
    await fetchOpdsAudioBlob('https://evil.example.net/track.mp3', lenient, 'audio/mpeg');

    expect(inits[0]).not.toHaveProperty('danger');
    expect(inits[1]).toHaveProperty('danger');
    expect(inits[2]).not.toHaveProperty('danger');
    vi.unstubAllGlobals();
  });

  it("carries the catalog's certificate choice into the session auth", async () => {
    vi.resetModules();
    h.catalog = { id: 'cat-1', url: CATALOG, allowSelfSignedCert: false };
    const { resolveOpdsAudioAuth } = await import('@/services/opds/audioStream');

    expect((await resolveOpdsAudioAuth('cat-1', CATALOG)).allowSelfSignedCert).toBe(false);
    h.catalog = { id: 'cat-1', url: CATALOG };
    expect((await resolveOpdsAudioAuth('cat-1', CATALOG)).allowSelfSignedCert).toBe(true);
    // A feed opened without a saved catalog has made no choice either.
    h.catalog = undefined;
    expect((await resolveOpdsAudioAuth('cat-1', CATALOG)).allowSelfSignedCert).toBe(true);
  });

  // The auth probe is itself a credentialed request against a feed-chosen URL.
  it('does not probe auth against a foreign origin', async () => {
    vi.resetModules();
    h.catalog = { id: 'cat-1', url: CATALOG, username: 'u', password: 'p' };
    let probed = false;
    h.probeImpl = () => {
      probed = true;
      return 'Digest xyz';
    };
    const { resolveOpdsAudioAuth } = await import('@/services/opds/audioStream');

    const auth = await resolveOpdsAudioAuth('cat-1', 'https://evil.example.net/track.mp3');

    expect(probed).toBe(false);
    expect(auth.authHeader).toBe('Basic ' + btoa('u:p'));
  });
});

// The media element cannot send credentials, so falling back to it on an
// authenticated catalog means a 401 and the WebView's own Basic-auth dialog.
describe('probeAudioDurations fallback', () => {
  it('reports an unknown duration rather than media-probing an authed track', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500 }) as unknown as Response),
    );
    const audioCtor = vi.fn();
    vi.stubGlobal('Audio', audioCtor);
    const { probeAudioDurations } = await import('@/services/opds/audioStream');

    const durations = await probeAudioDurations([CATALOG], [{ href: CATALOG, auth: authed }]);

    expect(Number.isNaN(durations[0]!)).toBe(true);
    expect(audioCtor).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  // Its header is the only place an authed track's length can come from, so an
  // MP3 under an older name for its type must not lose it.
  it.each([
    'audio/mpeg',
    'audio/x-mpeg',
    'audio/x-mpg',
    'audio/x-mp3',
  ])('reads an authed MP3 served as %s from its header', async (mimeType) => {
    const head = new Uint8Array([0xff, 0xfb, 0x50, 0xc0, ...new Array(2048).fill(0)]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 206,
        headers: {
          get: (k: string) => (k === 'Content-Range' ? 'bytes 0-16383/960000' : null),
        },
        body: null,
        arrayBuffer: async () => head.buffer,
      })),
    );
    const { probeAudioDurations } = await import('@/services/opds/audioStream');

    // 960000 bytes at 64 kbps.
    expect(
      await probeAudioDurations([CATALOG], [{ href: CATALOG, auth: authed, mimeType }]),
    ).toEqual([120]);
    vi.unstubAllGlobals();
  });
});

// Embedded cover art routinely pushes an ID3v2 tag past the probe window, so
// the first read holds no frame header at all. Falling through to the media
// element there is what downloads the whole track.
describe('probeAudioDurationFromHead with an oversized ID3 tag', () => {
  const frame = [0xff, 0xfb, 0x50, 0xc0];

  // A 40 KB tag: "ID3", version, flags, then a synchsafe size of 40950.
  const tagHeader = [0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x02, 0x7f, 0x76];
  const TAG_TOTAL = 10 + ((0x02 << 14) | (0x7f << 7) | 0x76);

  it('re-reads at the first audio byte instead of giving up', async () => {
    const ranges: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
        ranges.push(init.headers['Range']!);
        const first = ranges.length === 1;
        const bytes = new Uint8Array(
          first
            ? [...tagHeader, ...new Array(2048).fill(0)]
            : [...frame, ...new Array(2048).fill(0)],
        );
        return {
          ok: true,
          status: 206,
          headers: {
            get: (k: string) =>
              k.toLowerCase() === 'content-range' ? `bytes 0-16383/${TAG_TOTAL + 31255480}` : null,
          },
          body: null,
          arrayBuffer: async () => bytes.buffer,
        } as unknown as Response;
      }),
    );
    const { probeAudioDurationFromHead } = await import('@/services/opds/audioStream');

    const seconds = await probeAudioDurationFromHead('http://host/a.mp3', open);

    expect(ranges).toHaveLength(2);
    expect(ranges[1]).toBe(`bytes=${TAG_TOTAL}-${TAG_TOTAL + 16383}`);
    // The audio is everything after the tag, so the duration matches the
    // untagged file: ~3907s of 64 kbps mono.
    expect(seconds).toBeGreaterThan(3890);
    expect(seconds).toBeLessThan(3920);
    vi.unstubAllGlobals();
  });
});
