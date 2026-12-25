// @vitest-environment node
import { globSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import nextConfig from '../../next.config.mjs';
import { SEND_INBOX_FILE_MAX_BYTES } from '@/services/constants';

/** Next's own `getCloneableBody` fallback (`DEFAULT_BODY_CLONE_SIZE_LIMIT`). */
const NEXT_DEFAULT_BODY_CLONE_LIMIT = 10 * 1024 * 1024;

/** Re-evaluate next.config.mjs as the Docker image builds it. */
const loadSelfHostedConfig = async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
  vi.stubEnv('BUILD_STANDALONE', 'true');
  vi.resetModules();
  return (await import('../../next.config.mjs')).default;
};

describe('Next.js static asset headers', () => {
  test('keeps bundled workers cross-origin isolated', async () => {
    const rules = ((await nextConfig.headers?.()) ?? []) as Array<{
      source: string;
      headers: Array<{ key: string; value: string }>;
    }>;
    const staticRule = rules.find((rule) => rule.source === '/_next/static/:path*');

    expect(staticRule?.headers).toContainEqual({
      key: 'Cross-Origin-Embedder-Policy',
      value: 'require-corp',
    });
  });
});

describe('Cloudflare static asset headers', () => {
  // What Cloudflare adds to a static file: every matching rule in
  // public/_headers applies, and `! Name` takes a header off again.
  const headersFor = (path: string) => {
    const headers = new Map<string, string>();
    let matches = false;
    for (const line of readFileSync('public/_headers', 'utf8').split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      if (!/^\s/.test(line)) {
        const [start, end] = line.trim().split('*');
        matches =
          end === undefined ? path === start : path.startsWith(start!) && path.endsWith(end);
      } else if (matches) {
        const [name, value] = line.trim().split(': ');
        if (name!.startsWith('! ')) headers.delete(name!.slice(2));
        else headers.set(name!, value!);
      }
    }
    return headers;
  };

  test.each([
    '/_next/static/media/worker.0a1b2c3d.js',
    '/workers/library-search.worker.js',
    '/vendor/pdfjs/pdf.worker.min.mjs',
    '/swe-worker-0a1b2c3d.js',
  ])('lets a cross-origin isolated page start %s', (path) => {
    expect(headersFor(path).get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
  });

  test('leaves the service worker free to load pictures from other sites', () => {
    expect(headersFor('/sw.js').has('Cross-Origin-Embedder-Policy')).toBe(false);
  });

  test('caches only the hashed files for a year', () => {
    const cached = 'public, max-age=31536000, immutable';
    expect(headersFor('/_next/static/chunks/main-0a1b2c3d.js').get('Cache-Control')).toBe(cached);
    expect(headersFor('/workers/library-search.worker.js').has('Cache-Control')).toBe(false);
  });
});

describe('Service worker precache', () => {
  afterEach(() => {
    vi.doUnmock('@serwist/next');
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  // One file that can't be fetched fails the service worker's install, and
  // Cloudflare answers 404 for the `_headers` file it reads.
  test('takes every public file except the one Cloudflare keeps', async () => {
    const init = vi.fn(
      (_options: { globPublicPatterns?: string[] }) => (config: unknown) => config,
    );
    vi.doMock('@serwist/next', () => ({ default: init }));
    await loadSelfHostedConfig();

    const precached = globSync(init.mock.calls[0]![0].globPublicPatterns ?? ['**/*'], {
      cwd: 'public',
    });
    const all = globSync('**/*', { cwd: 'public' });
    expect(all).toContain('_headers');
    expect(precached.sort()).toEqual(all.filter((file) => file !== '_headers').sort());
  });
});

describe('Proxy request body clone limit', () => {
  // `middleware.ts` matches every /api/* route, and Next buffers a clone of the
  // request body so both the middleware and the route handler can read it. Past
  // `experimental.proxyClientMaxBodySize` the clone is truncated and the route
  // handler sees a short body with a clean `end` — a silently corrupt upload,
  // not an error (#6091).
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  test('every build raises it past the truncating default', () => {
    expect(nextConfig.experimental?.proxyClientMaxBodySize).toBeGreaterThan(
      NEXT_DEFAULT_BODY_CLONE_LIMIT,
    );
  });

  // The clone is buffered in memory before any handler can reject it, so the
  // ceiling is also an unauthenticated memory budget on every /api/* route.
  // Only the self-hosted image — which may proxy whole book files through the
  // Node server — gets real headroom, so it is also the only build guaranteed
  // to carry the largest body our own routes accept. Cloudflare and Vercel
  // never reach this code path, leaving `next start` as the one place where the
  // narrower budget can still clip an inbox upload.
  test('only the self-hosted Docker build covers the largest API route body', async () => {
    const selfHosted = await loadSelfHostedConfig();

    expect(selfHosted.output).toBe('standalone');
    expect(selfHosted.experimental?.proxyClientMaxBodySize).toBeGreaterThanOrEqual(
      SEND_INBOX_FILE_MAX_BYTES,
    );
    expect(selfHosted.experimental?.proxyClientMaxBodySize).toBeGreaterThan(
      nextConfig.experimental?.proxyClientMaxBodySize as number,
    );
  });
});

describe('Browser-only database WASM', () => {
  // The web build stores its database in turso's WASM build; Tauri uses the
  // native turso crate. Tauri embeds every file in `out/` into the binary, so
  // the WASM chunk must not be emitted there (a 12.7MB file, 3.3MB in the APK).
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const loadConfig = async (platform: string) => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', platform);
    vi.resetModules();
    return (await import('../../next.config.mjs')).default;
  };

  test('the Tauri build stubs the package the web database imports', async () => {
    const tauri = await loadConfig('tauri');
    expect(tauri.turbopack?.resolveAlias?.['@readest/turso-database-wasm/webpack']).toBe(
      './src/utils/stub.ts',
    );
  });

  test('the web build keeps it', async () => {
    const web = await loadConfig('web');
    expect(web.turbopack?.resolveAlias?.['@readest/turso-database-wasm/webpack']).toBeUndefined();
  });
});

describe('Service worker precache', () => {
  // sw.ts serves its offline fallback from the precache only, so the web build
  // has to add /offline to the manifest, next to the public/ files.
  type ManifestEntry = { url: string; revision: string | null; size: number };
  type SerwistOptions = {
    manifestTransforms?: ((manifest: ManifestEntry[]) => Promise<{ manifest: ManifestEntry[] }>)[];
  };

  afterEach(() => {
    vi.doUnmock('@serwist/next');
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  test('the web build precaches the offline page', async () => {
    const withSerwistInit = vi.fn((_options: SerwistOptions) => (config: unknown) => config);
    vi.doMock('@serwist/next', () => ({ default: withSerwistInit }));
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
    vi.resetModules();
    await import('../../next.config.mjs');
    expect(withSerwistInit, 'the web build sets up Serwist').toHaveBeenCalled();

    let manifest: ManifestEntry[] = [
      { url: '/vendor/pdfjs/pdf.worker.min.mjs', revision: 'r1', size: 1 },
    ];
    for (const transform of withSerwistInit.mock.lastCall?.[0].manifestTransforms ?? []) {
      ({ manifest } = await transform(manifest));
    }
    const urls = manifest.map(({ url }) => url);

    expect(urls, 'the precache lists the offline page').toContain('/offline');
    expect(urls).toContain('/vendor/pdfjs/pdf.worker.min.mjs');
  });
});
