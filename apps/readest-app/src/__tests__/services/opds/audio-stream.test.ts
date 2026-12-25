// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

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

vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/misc')>()),
  getOSPlatform: () => h.os,
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => h.isTauri,
}));
vi.mock('@/utils/transfer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/transfer')>()),
  tauriDownload: async (...args: unknown[]) => h.tauriDownload(...args),
}));

const h = vi.hoisted(() => ({
  isWeb: false,
  isTauri: false,
  os: 'linux',
  tauriDownload: vi.fn(),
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

afterEach(() => {
  vi.unstubAllGlobals();
});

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
    canPlayType = () => 'maybe';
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
  const { signal } = new AbortController();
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

    await fetchOpdsAudioBlob(CATALOG, authed, 'audio/mpeg', signal);

    expect(calls[0]!.headers['Authorization']).toBe('Basic abc');
    // A whole track, which the service worker must not keep a copy of.
    expect(calls[0]!.cache).toBe('no-store');
    vi.unstubAllGlobals();
  });

  it('withholds them from a track hosted somewhere else', async () => {
    const calls = capture();
    const { fetchOpdsAudioBlob } = await import('@/services/opds/audioStream');

    await fetchOpdsAudioBlob('https://evil.example.net/track.mp3', authed, 'audio/mpeg', signal);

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

    await fetchOpdsAudioBlob(
      CATALOG,
      { ...authed, allowSelfSignedCert: false },
      'audio/mpeg',
      signal,
    );
    await fetchOpdsAudioBlob(CATALOG, lenient, 'audio/mpeg', signal);
    await fetchOpdsAudioBlob('https://evil.example.net/track.mp3', lenient, 'audio/mpeg', signal);

    expect(inits[0]).not.toHaveProperty('danger');
    expect(inits[1]).toHaveProperty('danger');
    expect(inits[2]).not.toHaveProperty('danger');
    expect(inits[0]!['signal']).toBe(signal);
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

// #9410: the media element cannot ask a catalog that needs a password, so a
// track's own header is the only place its length can come from.
describe('probeAudioDurations for a non-MP3 track on an authenticated catalog', () => {
  const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
  const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const box = (type: string, body: number[]) => [...be32(body.length + 8), ...ascii(type), ...body];
  // 30 s, with the movie header behind 40 KB of audio.
  const m4b = new Uint8Array([
    ...box('ftyp', ascii('M4B ')),
    ...box('mdat', new Array(40_000).fill(0)),
    ...box('moov', box('mvhd', [...new Array(12).fill(0), ...be32(600), ...be32(18_000)])),
    ...new Array(80).fill(0),
  ]);

  // Its encoder left the audio size out, so the length needs the file size.
  const wav = new Uint8Array([
    ...[...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVE'), ...ascii('fmt '), 16, 0, 0, 0],
    ...[1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 16, 0],
    ...[...ascii('data'), 0xff, 0xff, 0xff, 0xff, ...new Array(40_000).fill(0)],
  ]);

  // 100 s of Vorbis at 100 Hz: a page every second, 1000 bytes each.
  const oggPage = (second: number, body: number[]) => [
    ...[...ascii('OggS'), 0, 0, (second * 100) & 255, (second * 100) >> 8, 0, 0, 0, 0, 0, 0],
    ...[1, 0, 0, 0, ...new Array(8).fill(0), 4, 255, 255, 255, 235, ...body],
    ...new Array(1000 - body.length).fill(0),
  ];
  const ogg = new Uint8Array([
    ...oggPage(0, [1, ...ascii('vorbis'), 0, 0, 0, 0, 1, 100, 0, 0, 0]),
    ...Array.from({ length: 100 }, (_, i) => oggPage(i + 1, [])).flat(),
  ]);

  /** `ranges: false` answers every request with the whole file, a piece at a time. */
  const serve = (file: Uint8Array<ArrayBuffer>, { ranges = true, contentRange = true } = {}) => {
    const requests: Record<string, string>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
        requests.push(init.headers);
        const [start, end] = /(\d+)-(\d+)/.exec(init.headers['Range']!)!.slice(1).map(Number);
        const body = ranges ? file.slice(start, end! + 1) : file;
        const headers = new Headers({ 'Content-Length': `${body.length}` });
        if (ranges && contentRange) {
          headers.set('Content-Range', `bytes ${start}-${end}/${file.length}`);
        }
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull: (controller) => {
            if (sent >= body.length) return controller.close();
            controller.enqueue(body.slice(sent, sent + 8192));
            sent += 8192;
          },
        });
        return new Response(stream, { status: ranges ? 206 : 200, headers });
      }),
    );
    return requests;
  };
  /** `decodes`: what this WebView's media element says of AAC. */
  const probe = async (decodes = 'probably') => {
    vi.stubGlobal(
      'Audio',
      class {
        canPlayType = (type: string) => (type.includes('mp4a') ? decodes : 'maybe');
      },
    );
    const { probeAudioDurations } = await import('@/services/opds/audioStream');
    return probeAudioDurations([CATALOG], [{ href: CATALOG, auth: authed, mimeType: 'audio/mp4' }]);
  };

  it("reads its header, sending the catalog's credentials each time", async () => {
    const requests = serve(m4b);
    expect(await probe()).toEqual([30]);
    expect(requests.map((headers) => headers['Authorization'])).toEqual(['Basic abc', 'Basic abc']);
    vi.unstubAllGlobals();
  });

  // The Linux app's WebView has no AAC decoder: a length would open the player
  // and fetch the whole file, only to fail.
  it("reports no length for a format the WebView can't decode", async () => {
    const requests = serve(m4b);
    expect(await probe('')).toEqual([NaN]);
    expect(requests).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it('reads it all the same for the native player, which decodes it', async () => {
    serve(m4b);
    vi.stubGlobal(
      'Audio',
      class {
        canPlayType = () => '';
      },
    );
    const { probeAudioDurations } = await import('@/services/opds/audioStream');
    const source = { href: CATALOG, auth: authed, mimeType: 'audio/mp4', native: true };
    expect(await probeAudioDurations([CATALOG], [source])).toEqual([30]);
  });

  // Its answer starts at byte 0, whatever the request asked for.
  it('does not take a whole-file answer for the part it asked for', async () => {
    serve(ogg);
    expect(await probe()).toEqual([100]);
    serve(ogg, { ranges: false });
    expect(await probe()).toEqual([NaN]);
    vi.unstubAllGlobals();
  });

  // A catalog on another origin has to expose Content-Range to the web app.
  it('does not take the size of the part for the size of the file', async () => {
    serve(wav, { contentRange: false });
    expect(await probe()).toEqual([NaN]);
    vi.unstubAllGlobals();
  });
});

// #9474
describe('needsNativeOpdsPlayer', () => {
  afterEach(() => {
    h.isTauri = false;
  });

  const needs = async (mimeType: string, { os = 'linux', tauri = true, aac = '' } = {}) => {
    h.os = os;
    h.isTauri = tauri;
    vi.stubGlobal(
      'Audio',
      class {
        canPlayType = () => aac;
      },
    );
    const { needsNativeOpdsPlayer } = await import('@/services/opds/audioStream');
    return needsNativeOpdsPlayer({ href: CATALOG, mimeType });
  };

  it('is for an M4B or M4A in a Linux app without AAC', async () => {
    expect(await needs('audio/x-m4b')).toBe(true);
    expect(await needs('audio/m4a')).toBe(true);
  });

  it('is for nothing else', async () => {
    expect(await needs('audio/mpeg')).toBe(false);
    expect(await needs('audio/ogg')).toBe(false);
    expect(await needs('audio/x-m4b', { aac: 'probably' })).toBe(false);
    expect(await needs('audio/x-m4b', { os: 'windows' })).toBe(false);
    expect(await needs('audio/x-m4b', { tauri: false })).toBe(false);
  });
});

describe('downloadOpdsAudioFile', () => {
  const setup = () => {
    const files = new Set<string>();
    const appService = {
      exists: async (path: string) => files.has(path),
      deleteDir: async (dir: string) => {
        for (const file of [...files]) if (file.startsWith(dir)) files.delete(file);
      },
      deleteFile: async (path: string) => void files.delete(path),
      createDir: async () => {},
      resolveFilePath: async (path: string) => `/cache/${path}`,
    };
    h.tauriDownload.mockReset();
    h.tauriDownload.mockImplementation(async (_url: string, path: string, onProgress) => {
      onProgress({ progress: 30, total: 120, transferSpeed: 1 });
      files.add(path.replace('/cache/', ''));
      return {};
    });
    const onPercent = vi.fn();
    const download = async (
      href: string,
      duration = 60,
      auth = authed,
      signal = new AbortController().signal,
    ) => {
      const { downloadOpdsAudioFile } = await import('@/services/opds/audioStream');
      return downloadOpdsAudioFile({
        appService: appService as never,
        href,
        duration,
        auth,
        onPercent,
        signal,
      });
    };
    return { files, download, onPercent };
  };

  it("downloads with the catalog's credentials, to the catalog alone", async () => {
    const { download, onPercent } = setup();
    const path = await download(CATALOG, 60, { ...authed, allowSelfSignedCert: true });
    await download('https://evil.example.net/a.m4b', 60, { ...authed, allowSelfSignedCert: true });

    expect(path).toMatch(/^\/cache\/opds-audio\/\w+\.m4b$/);
    const [own, foreign] = h.tauriDownload.mock.calls as [unknown[], unknown[]];
    expect(own.slice(0, 2)).toEqual([CATALOG, path]);
    expect(own[3]).toMatchObject({ Authorization: 'Basic abc' });
    expect(own[6]).toBe(true);
    expect(foreign[3]).not.toHaveProperty('Authorization');
    expect(foreign[6]).toBe(false);
    expect(onPercent.mock.calls.slice(0, 2)).toEqual([[-1], [25]]);
  });

  // Progress comes by another way than the answer, so it can come after it.
  it.each(['done', 'failed'])('says it is over once it is %s, and nothing after', async (how) => {
    const { download, onPercent } = setup();
    let report = (_: { progress: number; total: number }) => {};
    h.tauriDownload.mockImplementation(async (_url: string, _path: string, onProgress) => {
      report = onProgress;
      if (how === 'failed') throw new Error('404');
      return {};
    });
    await download(CATALOG).catch(() => {});
    report({ progress: 120, total: 120 });
    expect(onPercent.mock.calls).toEqual([[-1], [null]]);
  });

  // #9484: the listener went to another track, or stopped the book.
  it('cancels the download, and leaves the display to the next one', async () => {
    const { download, onPercent } = setup();
    const signals: AbortSignal[] = [];
    let report = (_: { progress: number; total: number }) => {};
    h.tauriDownload.mockImplementation(async (...args: unknown[]) => {
      report = args[2] as typeof report;
      const signal = args[7] as AbortSignal;
      signals.push(signal);
      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => setTimeout(() => reject(signal.reason))),
      );
    });
    const stop = new AbortController();
    const cancelled = expect(download(CATALOG, 60, authed, stop.signal)).rejects.toThrow();
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const reportFirst = report;
    stop.abort();
    expect(onPercent.mock.calls).toEqual([[-1], [null]]);

    void download(CATALOG, 61).catch(() => {});
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    await cancelled;
    reportFirst({ progress: 60, total: 120 });
    expect(onPercent.mock.calls).toEqual([[-1], [null], [-1]]);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  });

  // A proxy whose sign-in ran out answers with its login page.
  it('does not keep a web page it got for the track', async () => {
    const { files, download } = setup();
    h.tauriDownload.mockImplementation(async (_url: string, path: string) => {
      files.add(path.replace('/cache/', ''));
      return { 'content-type': 'text/html; charset=utf-8' };
    });
    await expect(download(CATALOG)).rejects.toThrow();
    expect(files.size).toBe(0);
  });

  it('keeps the last track, and only that one', async () => {
    const { files, download, onPercent } = setup();
    const first = await download(CATALOG);
    onPercent.mockClear();
    expect(await download(CATALOG)).toBe(first);
    expect(h.tauriDownload).toHaveBeenCalledTimes(1);
    expect(onPercent).not.toHaveBeenCalled();
    // Another recording at the same address.
    expect(await download(CATALOG, 61)).not.toBe(first);
    expect(h.tauriDownload).toHaveBeenCalledTimes(2);
    expect(files.size).toBe(1);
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
