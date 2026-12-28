import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/misc')>()),
  isCJKEnv: vi.fn(() => false),
}));
vi.mock('@/utils/path', () => ({
  getFilename: vi.fn((path: string) => path.split('/').pop() || path),
}));
vi.mock('@/utils/md5', () => ({
  md5Fingerprint: vi.fn((name: string) => `md5_${name}`),
}));

// The app service's cache dir as an in-memory map, and the platform switch.
const env = vi.hoisted(() => {
  const files = new Map<string, string>();
  return {
    files,
    isTauri: true,
    appService: {
      writeFile: vi.fn(async (path: string, base: string, content: string) => {
        files.set(`${base}/${path}`, content);
      }),
      readFile: vi.fn(async (path: string, base: string) => {
        const content = files.get(`${base}/${path}`);
        if (content === undefined) throw new Error(`${base}/${path} not found`);
        return content;
      }),
    },
  };
});
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => env.isTauri,
  default: { getAppService: async () => env.appService },
}));

import { isCJKEnv } from '@/utils/misc';
import {
  getFontName,
  getFontId,
  getFontFormat,
  getMimeType,
  getCSSFormatString,
  createFontFamily,
  createFontCSS,
  createCustomFont,
  mountAdditionalFonts,
  mountCustomFont,
  type FontFormat,
  type CustomFont,
} from '@/styles/fonts';

describe('getFontName', () => {
  it('should strip .ttf extension', () => {
    expect(getFontName('/fonts/Roboto.ttf')).toBe('Roboto');
  });

  it('should strip .otf extension', () => {
    expect(getFontName('/fonts/Roboto.otf')).toBe('Roboto');
  });

  it('should strip .woff extension', () => {
    expect(getFontName('/fonts/Roboto.woff')).toBe('Roboto');
  });

  it('should strip .woff2 extension', () => {
    expect(getFontName('/fonts/Roboto.woff2')).toBe('Roboto');
  });

  it('should be case-insensitive for extensions', () => {
    expect(getFontName('/fonts/Roboto.TTF')).toBe('Roboto');
    expect(getFontName('/fonts/Roboto.OTF')).toBe('Roboto');
    expect(getFontName('/fonts/Roboto.WOFF2')).toBe('Roboto');
  });

  it('should preserve name with dots that are not font extensions', () => {
    expect(getFontName('/fonts/My.Custom.Font.ttf')).toBe('My.Custom.Font');
  });

  it('should return filename as-is when no font extension matches', () => {
    expect(getFontName('/fonts/Roboto.txt')).toBe('Roboto.txt');
  });

  it('should handle path with no directory separators', () => {
    expect(getFontName('Roboto.ttf')).toBe('Roboto');
  });

  it('should handle deeply nested paths', () => {
    expect(getFontName('/a/b/c/d/Font.woff2')).toBe('Font');
  });
});

describe('getFontId', () => {
  it('should return md5 fingerprint of the name', () => {
    expect(getFontId('Roboto')).toBe('md5_Roboto');
  });

  it('should return different ids for different names', () => {
    expect(getFontId('Roboto')).not.toBe(getFontId('Arial'));
  });
});

describe('getFontFormat', () => {
  it('should return ttf for .ttf files', () => {
    expect(getFontFormat('font.ttf')).toBe('ttf');
  });

  it('should return otf for .otf files', () => {
    expect(getFontFormat('font.otf')).toBe('otf');
  });

  it('should return woff for .woff files', () => {
    expect(getFontFormat('font.woff')).toBe('woff');
  });

  it('should return woff2 for .woff2 files', () => {
    expect(getFontFormat('font.woff2')).toBe('woff2');
  });

  it('should be case-insensitive', () => {
    expect(getFontFormat('font.TTF')).toBe('ttf');
    expect(getFontFormat('font.OTF')).toBe('otf');
    expect(getFontFormat('font.WOFF')).toBe('woff');
    expect(getFontFormat('font.WOFF2')).toBe('woff2');
  });

  it('should default to ttf for unknown extensions', () => {
    expect(getFontFormat('font.abc')).toBe('ttf');
  });

  it('should default to ttf for paths without extension', () => {
    expect(getFontFormat('font')).toBe('ttf');
  });

  it('should handle full paths', () => {
    expect(getFontFormat('/home/user/fonts/Roboto.woff2')).toBe('woff2');
  });
});

describe('getMimeType', () => {
  it('should return font/ttf for ttf', () => {
    expect(getMimeType('ttf')).toBe('font/ttf');
  });

  it('should return font/otf for otf', () => {
    expect(getMimeType('otf')).toBe('font/otf');
  });

  it('should return font/woff for woff', () => {
    expect(getMimeType('woff')).toBe('font/woff');
  });

  it('should return font/woff2 for woff2', () => {
    expect(getMimeType('woff2')).toBe('font/woff2');
  });

  it('should return correct types for all known formats', () => {
    const formats: FontFormat[] = ['ttf', 'otf', 'woff', 'woff2'];
    for (const format of formats) {
      expect(getMimeType(format)).toMatch(/^font\//);
    }
  });
});

describe('getCSSFormatString', () => {
  it('should return truetype for ttf', () => {
    expect(getCSSFormatString('ttf')).toBe('truetype');
  });

  it('should return opentype for otf', () => {
    expect(getCSSFormatString('otf')).toBe('opentype');
  });

  it('should return woff for woff', () => {
    expect(getCSSFormatString('woff')).toBe('woff');
  });

  it('should return woff2 for woff2', () => {
    expect(getCSSFormatString('woff2')).toBe('woff2');
  });
});

describe('createFontFamily', () => {
  it('should trim leading and trailing whitespace', () => {
    expect(createFontFamily('  Roboto  ')).toBe('Roboto');
  });

  it('should collapse multiple internal spaces', () => {
    expect(createFontFamily('Open   Sans')).toBe('Open Sans');
  });

  it('should collapse tabs and mixed whitespace', () => {
    expect(createFontFamily('Open\t\tSans')).toBe('Open Sans');
  });

  it('should return single-word names unchanged', () => {
    expect(createFontFamily('Roboto')).toBe('Roboto');
  });

  it('should handle empty string', () => {
    expect(createFontFamily('')).toBe('');
  });

  it('should handle whitespace-only string', () => {
    expect(createFontFamily('   ')).toBe('');
  });
});

describe('createFontCSS', () => {
  const baseFont: CustomFont = {
    id: 'test-id',
    name: 'TestFont',
    path: '/fonts/TestFont.ttf',
    blobUrl: 'blob:http://localhost/abc123',
  };

  it('should generate valid @font-face CSS', () => {
    const css = createFontCSS(baseFont);
    expect(css).toContain('@font-face');
    expect(css).toContain('font-family: "TestFont"');
    expect(css).toContain('format("truetype")');
    expect(css).toContain('blob:http://localhost/abc123');
    expect(css).toContain('font-display: swap');
  });

  it('should use family field over name when present', () => {
    const font: CustomFont = { ...baseFont, family: 'Custom Family' };
    const css = createFontCSS(font);
    expect(css).toContain('font-family: "Custom Family"');
  });

  it('should include font-style and font-weight for non-variable fonts', () => {
    const font: CustomFont = { ...baseFont, style: 'italic', weight: 700 };
    const css = createFontCSS(font);
    expect(css).toContain('font-style: italic');
    expect(css).toContain('font-weight: 700');
  });

  it('should default to normal style and 400 weight', () => {
    const css = createFontCSS(baseFont);
    expect(css).toContain('font-style: normal');
    expect(css).toContain('font-weight: 400');
  });

  it('should omit font-style and font-weight for upright variable fonts', () => {
    const font: CustomFont = {
      ...baseFont,
      variable: true,
      style: 'normal',
      weight: 700,
    };
    const css = createFontCSS(font);
    expect(css).not.toContain('font-style:');
    expect(css).not.toContain('font-weight:');
  });

  it('should omit font-style for variable fonts without a style', () => {
    const css = createFontCSS({ ...baseFont, variable: true });
    expect(css).not.toContain('font-style:');
  });

  // #8851: the italic variable file of a family has to be told apart from the
  // roman one, while its weight still comes from the font's axis.
  it.each(['italic', 'oblique'])('should keep font-style: %s for variable fonts', (style) => {
    const font: CustomFont = { ...baseFont, variable: true, style, weight: 700 };
    const css = createFontCSS(font);
    expect(css).toContain(`font-style: ${style};`);
    expect(css).not.toContain('font-weight:');
  });

  it('should throw when blobUrl is missing', () => {
    const font: CustomFont = { ...baseFont, blobUrl: undefined };
    expect(() => createFontCSS(font)).toThrow('Blob URL not available for font: TestFont');
  });

  it('should use correct format string for otf files', () => {
    const font: CustomFont = { ...baseFont, path: '/fonts/TestFont.otf' };
    const css = createFontCSS(font);
    expect(css).toContain('format("opentype")');
  });

  it('should use correct format string for woff files', () => {
    const font: CustomFont = { ...baseFont, path: '/fonts/TestFont.woff' };
    const css = createFontCSS(font);
    expect(css).toContain('format("woff")');
  });

  it('should use correct format string for woff2 files', () => {
    const font: CustomFont = { ...baseFont, path: '/fonts/TestFont.woff2' };
    const css = createFontCSS(font);
    expect(css).toContain('format("woff2")');
  });

  it('should normalize family name with extra spaces', () => {
    const font: CustomFont = { ...baseFont, family: '  Open   Sans  ' };
    const css = createFontCSS(font);
    expect(css).toContain('font-family: "Open Sans"');
  });
});

describe('createCustomFont', () => {
  it('should create font with default name from path', () => {
    const font = createCustomFont('/fonts/Roboto.ttf');
    expect(font.name).toBe('Roboto');
    expect(font.path).toBe('/fonts/Roboto.ttf');
    expect(font.id).toBe('md5_Roboto');
  });

  it('should use custom name when provided', () => {
    const font = createCustomFont('/fonts/Roboto.ttf', { name: 'My Font' });
    expect(font.name).toBe('My Font');
    expect(font.id).toBe('md5_My Font');
  });

  it('should include optional fields from options', () => {
    const font = createCustomFont('/fonts/Roboto.ttf', {
      family: 'Roboto Family',
      style: 'italic',
      weight: 700,
      variable: true,
    });
    expect(font.family).toBe('Roboto Family');
    expect(font.style).toBe('italic');
    expect(font.weight).toBe(700);
    expect(font.variable).toBe(true);
  });

  it('should leave optional fields undefined when not provided', () => {
    const font = createCustomFont('/fonts/Roboto.ttf');
    expect(font.family).toBeUndefined();
    expect(font.style).toBeUndefined();
    expect(font.weight).toBeUndefined();
    expect(font.variable).toBeUndefined();
  });

  it('should preserve replica sync fields (contentId, bundleDir, byteSize) from options', () => {
    // Manual font import passes contentId / bundleDir / byteSize through
    // addFont → createCustomFont. If createCustomFont drops them, the
    // store's publishFontUpsert short-circuits on `!font.contentId` and
    // the replica row never publishes — the binary upload also no-ops
    // for the same reason. Lock these fields in.
    const font = createCustomFont('/fonts/Roboto.ttf', {
      contentId: 'content-hash-abc',
      bundleDir: 'bundle-1',
      byteSize: 4096,
    });
    expect(font.contentId).toBe('content-hash-abc');
    expect(font.bundleDir).toBe('bundle-1');
    expect(font.byteSize).toBe(4096);
  });

  it('should handle woff2 path', () => {
    const font = createCustomFont('/fonts/OpenSans.woff2');
    expect(font.name).toBe('OpenSans');
    expect(font.path).toBe('/fonts/OpenSans.woff2');
  });
});

describe('mountAdditionalFonts', () => {
  beforeEach(() => {
    // Reset document head between tests
    document.head.innerHTML = '';
    vi.mocked(isCJKEnv).mockReturnValue(false);
  });

  it('skips a document without a <head> such as an SVG spine item (#480)', async () => {
    const svgDoc = new DOMParser().parseFromString(
      '<svg xmlns="http://www.w3.org/2000/svg"><text>page</text></svg>',
      'image/svg+xml',
    );
    await expect(mountAdditionalFonts(svgDoc, true)).resolves.toBeUndefined();
    expect(svgDoc.querySelector('style, link')).toBeNull();
  });

  it('should mount basic Google Fonts link tags', async () => {
    await mountAdditionalFonts(document);

    const links = document.head.querySelectorAll('link[rel="stylesheet"]');
    expect(links.length).toBeGreaterThanOrEqual(1);

    // Verify at least one link points to Google Fonts
    const hrefs = Array.from(links).map((l) => l.getAttribute('href') || '');
    expect(hrefs.some((h) => h.includes('fonts.googleapis.com'))).toBe(true);
  });

  it('should set crossOrigin on link tags', async () => {
    await mountAdditionalFonts(document);

    const links = document.head.querySelectorAll('link');
    for (const link of Array.from(links)) {
      expect(link.crossOrigin).toBe('anonymous');
    }
  });

  it('should not mount CJK fonts when isCJK is false', async () => {
    await mountAdditionalFonts(document, false);

    const styles = document.head.querySelectorAll('style');
    expect(styles.length).toBe(0);

    const links = document.head.querySelectorAll('link');
    const hrefs = Array.from(links).map((l) => l.getAttribute('href') || '');
    expect(hrefs.some((h) => h.includes('jsdelivr.net'))).toBe(false);
  });

  it('should mount CJK fonts when isCJK is true', async () => {
    await mountAdditionalFonts(document, true);

    // Should have a style element with @font-face rules
    const styles = document.head.querySelectorAll('style');
    expect(styles.length).toBeGreaterThanOrEqual(1);

    const styleContent = styles[0]!.textContent || '';
    expect(styleContent).toContain('@font-face');
    expect(styleContent).toContain('FangSong');
    expect(styleContent).toContain('Kaiti');
    expect(styleContent).toContain('Heiti');
    expect(styleContent).toContain('XiHeiti');

    // Should have CJK-specific link tags
    const links = document.head.querySelectorAll('link');
    const hrefs = Array.from(links).map((l) => l.getAttribute('href') || '');
    expect(hrefs.some((h) => h.includes('jsdelivr.net'))).toBe(true);
  });

  it('should mount CJK fonts when isCJKEnv returns true', async () => {
    vi.mocked(isCJKEnv).mockReturnValue(true);

    await mountAdditionalFonts(document);

    const styles = document.head.querySelectorAll('style');
    expect(styles.length).toBeGreaterThanOrEqual(1);

    const styleContent = styles[0]!.textContent || '';
    expect(styleContent).toContain('@font-face');
  });

  it('should mount CJK fonts when either isCJK param or isCJKEnv is true', async () => {
    vi.mocked(isCJKEnv).mockReturnValue(false);
    await mountAdditionalFonts(document, true);

    const styles = document.head.querySelectorAll('style');
    expect(styles.length).toBeGreaterThanOrEqual(1);
  });

  // Every bundled CJK family is hundreds of @font-face rules, and all of them
  // went into the app and into each chapter (#9714).
  describe('only the CJK fonts a document uses (#9714)', () => {
    const settings = {
      serifFont: 'Bitter',
      sansSerifFont: 'Roboto',
      defaultCJKFont: 'LXGW WenKai GB Screen',
      userStylesheet: '',
      userUIStylesheet: '',
    };
    const chapter = (body = '<p>\u5317\u4eac</p>', css = '') => {
      const iframe = document.createElement('iframe');
      document.body.replaceChildren(iframe);
      const doc = iframe.contentDocument!;
      doc.body.innerHTML = body;
      const style = doc.createElement('style');
      style.textContent = css;
      doc.head.append(style);
      return doc;
    };
    const families = {
      'MiSans L3': 'misans-l3',
      'LXGW WenKai GB Screen': 'lxgwwenkaigbscreen',
      'LXGW WenKai TC': 'LXGW%20WenKai%20TC',
      'Noto Sans SC': 'Noto%20Sans%20SC',
      'Noto Sans TC': 'Noto%20Sans%20TC',
      'Noto Serif JP': 'Noto%20Serif%20JP',
      'Huiwen-MinchoGBK': 'Huiwen-MinchoGBK',
      KingHwa_OldSong: 'KingHwa_OldSong',
      'Source Han Serif CN': 'Source%20Han%20Serif%20CN',
      'GuanKiapTsingKhai-T': 'GuanKiapTsingKhai-T',
    };
    const cjkFonts = (doc: Document) => {
      const hrefs = Array.from(doc.head.querySelectorAll('link'), (link) => link.href);
      return Object.entries(families)
        .filter(([, part]) => hrefs.some((href) => href.includes(part)))
        .map(([family]) => family);
    };

    it('mounts the selected font and the one for rare characters', async () => {
      const doc = chapter();
      await mountAdditionalFonts(doc, true, settings);
      expect(cjkFonts(doc)).toEqual(['MiSans L3', 'LXGW WenKai GB Screen']);
    });

    it('keeps the next fonts in the list when the selected one may lack characters', async () => {
      const doc = chapter();
      await mountAdditionalFonts(doc, true, { ...settings, defaultCJKFont: 'PingFang SC' });
      const fallbacks = ['MiSans L3', 'LXGW WenKai GB Screen', 'Noto Sans SC', 'Noto Sans TC'];
      expect(cjkFonts(doc)).toEqual(fallbacks);

      await mountAdditionalFonts(doc, true, { ...settings, defaultCJKFont: 'KingHwa_OldSong' });
      expect(cjkFonts(doc)).toEqual([...fallbacks, 'KingHwa_OldSong']);
    });

    it('mounts a font selected as the serif font', async () => {
      const doc = chapter();
      await mountAdditionalFonts(doc, true, { ...settings, serifFont: 'Huiwen-MinchoGBK' });
      expect(cjkFonts(doc)).toContain('Huiwen-MinchoGBK');
    });

    it('mounts a fallback font', async () => {
      const doc = chapter();
      await mountAdditionalFonts(doc, true, { ...settings, fallbackFonts: ['KingHwa_OldSong'] });
      expect(cjkFonts(doc)).toContain('KingHwa_OldSong');
    });

    it("mounts a font the book's own styles name", async () => {
      const doc = chapter(
        `<p style="font-family: LXGW WenKai TC">\u5317</p>
         <p style="font: 16px 'GuanKiapTsingKhai-T'">\u5317</p>`,
        '@media screen { .a { font-family: "noto serif jp", serif; } } .b { color: red; }',
      );
      await mountAdditionalFonts(doc, true, settings);
      expect(cjkFonts(doc)).toEqual([
        'MiSans L3',
        'LXGW WenKai GB Screen',
        'LXGW WenKai TC',
        'Noto Serif JP',
        'GuanKiapTsingKhai-T',
      ]);
    });

    it("mounts a font the reader's own CSS names", async () => {
      const doc = chapter();
      await mountAdditionalFonts(doc, true, settings);
      await mountAdditionalFonts(doc, true, {
        ...settings,
        userStylesheet: 'html { --mine: "Huiwen-MinchoGBK"; } p { font-family: var(--mine); }',
        userUIStylesheet: 'body { font-family: "Noto Sans SC"; }',
      });
      expect(cjkFonts(doc)).toEqual([
        'MiSans L3',
        'LXGW WenKai GB Screen',
        'Noto Sans SC',
        'Huiwen-MinchoGBK',
      ]);
    });

    it('mounts all of them for rare characters, which any of them can draw', async () => {
      const doc = chapter('<p>\u{20089}</p>');
      await mountAdditionalFonts(doc, true, settings);
      expect(cjkFonts(doc)).toEqual(Object.keys(families));
    });

    it('mounts all of them when one cannot be loaded', async () => {
      const doc = chapter();
      await mountAdditionalFonts(doc, true, settings);
      doc.head.querySelector('link[href*="lxgwwenkaigbscreen"]')!.dispatchEvent(new Event('error'));
      expect(cjkFonts(doc)).toEqual(Object.keys(families));
    });

    it('tries a stylesheet that could not be loaded again the next time', async () => {
      const doc = chapter();
      const lxgw = () => doc.head.querySelectorAll('link[href*="lxgwwenkaigbscreen"]').length;
      // Offline, every stylesheet fails.
      const fail = () => {
        const links = Array.from(doc.head.querySelectorAll('link:not([data-seen])'));
        for (const link of links) {
          link.setAttribute('data-seen', '');
          link.dispatchEvent(new Event('error'));
        }
        return links.length;
      };
      await mountAdditionalFonts(doc, true, settings);
      let rounds = 0;
      while (fail() && rounds < 10) rounds++;
      expect(rounds).toBeLessThan(10);

      const before = lxgw();
      await mountAdditionalFonts(doc, true, settings);
      expect(lxgw()).toBe(before + 1);
    });

    it('mounts all of them without settings, and each only once', async () => {
      const doc = chapter();
      await mountAdditionalFonts(doc, true);
      expect(cjkFonts(doc)).toEqual(Object.keys(families));

      const mounted = doc.head.children.length;
      await mountAdditionalFonts(doc, true);
      await mountAdditionalFonts(doc, true, settings);
      expect(doc.head.children.length).toBe(mounted);
    });
  });

  // Offline, a Google Fonts stylesheet stops loading once the WebView's cached
  // copy is past its stale window, while the font files it lists are still
  // cached; a new section then fell back to the system font (#7580).
  describe('offline Google Fonts stylesheet (#7580)', () => {
    let mount: typeof mountAdditionalFonts;
    const googleLink = (doc: Document) =>
      doc.head.querySelector<HTMLLinkElement>('link[href*="fonts.googleapis.com"]')!;
    const bitterFace =
      '@font-face { font-family: Bitter; src: url("https://fonts.gstatic.com/s/bitter/v42/a.woff2") format("woff2"); }';
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    const loadOnline = async () => {
      const online = document.implementation.createHTMLDocument('online');
      await mount(online);
      const link = googleLink(online);
      Object.defineProperty(link, 'sheet', { value: { cssRules: [{ cssText: bitterFace }] } });
      link.dispatchEvent(new Event('load'));
    };
    const failOffline = async () => {
      const offline = document.implementation.createHTMLDocument('offline');
      await mount(offline);
      googleLink(offline).dispatchEvent(new Event('error'));
      return offline;
    };

    // Each test starts a fresh app session with an empty cache dir.
    beforeEach(async () => {
      vi.resetModules();
      ({ mountAdditionalFonts: mount } = await import('@/styles/fonts'));
      env.files.clear();
      env.isTauri = true;
      env.appService.writeFile.mockClear();
      env.appService.readFile.mockClear();
      localStorage.clear();
    });

    it('keeps the loaded stylesheet in the app cache dir, not in localStorage', async () => {
      await loadOnline();

      await vi.waitFor(() =>
        expect([...env.files.keys()]).toEqual([expect.stringMatching(/^Cache\//)]),
      );
      expect([...env.files.values()][0]).toContain('font-family: Bitter');
      expect(localStorage.length).toBe(0);
    });

    it('writes the copy on a later load when an earlier write failed', async () => {
      env.appService.writeFile.mockRejectedValueOnce(new Error('No space left on device'));
      await loadOnline();
      await vi.waitFor(() => expect(env.appService.writeFile).toHaveBeenCalledTimes(1));
      await flush();

      await loadOnline();

      await vi.waitFor(() => expect(env.files.size, 'kept copies after the retry').toBe(1));
    });

    it('mounts the kept copy when the stylesheet fails to load', async () => {
      await loadOnline();
      await vi.waitFor(() => expect(env.files.size).toBe(1));

      const offline = await failOffline();

      await vi.waitFor(() =>
        expect(offline.head.querySelector('style')?.textContent ?? '').toContain(
          'font-family: Bitter',
        ),
      );
    });

    it('adds nothing when no copy was kept', async () => {
      const offline = await failOffline();
      await vi.waitFor(() => expect(env.appService.readFile).toHaveBeenCalled());
      await flush();

      expect(offline.head.querySelector('style')).toBeNull();
    });

    it('keeps nothing on the web, where the service worker caches the stylesheet', async () => {
      env.isTauri = false;
      await loadOnline();
      const offline = await failOffline();
      await flush();

      expect(env.appService.writeFile).not.toHaveBeenCalled();
      expect(localStorage.length).toBe(0);
      expect(offline.head.querySelector('style')).toBeNull();
    });
  });
});

describe('mountCustomFont', () => {
  const baseFont: CustomFont = {
    id: 'test-font-id',
    name: 'TestFont',
    path: '/fonts/TestFont.ttf',
    blobUrl: 'blob:http://localhost/abc123',
  };

  beforeEach(() => {
    document.head.innerHTML = '';
  });

  it('skips a document without a <head> such as an SVG spine item (#480)', () => {
    const svgDoc = new DOMParser().parseFromString(
      '<svg xmlns="http://www.w3.org/2000/svg"><text>page</text></svg>',
      'image/svg+xml',
    );
    expect(svgDoc.head).toBeNull();
    expect(() => mountCustomFont(svgDoc, baseFont)).not.toThrow();
    expect(svgDoc.getElementById('custom-font-test-font-id')).toBeNull();
  });

  it('should create a style element with the correct id', () => {
    mountCustomFont(document, baseFont);

    const style = document.getElementById('custom-font-test-font-id');
    expect(style).not.toBeNull();
    expect(style!.tagName).toBe('STYLE');
  });

  it('should set textContent to the generated CSS', () => {
    mountCustomFont(document, baseFont);

    const style = document.getElementById('custom-font-test-font-id');
    expect(style!.textContent).toContain('@font-face');
    expect(style!.textContent).toContain('font-family: "TestFont"');
    expect(style!.textContent).toContain('blob:http://localhost/abc123');
  });

  it('should append the style element to document head', () => {
    mountCustomFont(document, baseFont);

    expect(document.head.children.length).toBe(1);
    expect(document.head.children[0]!.id).toBe('custom-font-test-font-id');
  });

  it('should update existing style element instead of creating a duplicate', () => {
    mountCustomFont(document, baseFont);
    expect(document.head.querySelectorAll('style').length).toBe(1);

    const updatedFont: CustomFont = {
      ...baseFont,
      blobUrl: 'blob:http://localhost/updated',
    };
    mountCustomFont(document, updatedFont);

    // Still only one style element
    expect(document.head.querySelectorAll('style').length).toBe(1);

    const style = document.getElementById('custom-font-test-font-id');
    expect(style!.textContent).toContain('blob:http://localhost/updated');
  });

  it('should handle multiple different fonts', () => {
    const font2: CustomFont = {
      id: 'other-font-id',
      name: 'OtherFont',
      path: '/fonts/OtherFont.otf',
      blobUrl: 'blob:http://localhost/other',
    };

    mountCustomFont(document, baseFont);
    mountCustomFont(document, font2);

    expect(document.head.querySelectorAll('style').length).toBe(2);
    expect(document.getElementById('custom-font-test-font-id')).not.toBeNull();
    expect(document.getElementById('custom-font-other-font-id')).not.toBeNull();
  });

  it('should throw when font has no blobUrl', () => {
    const fontNoBlobUrl: CustomFont = { ...baseFont, blobUrl: undefined };
    expect(() => mountCustomFont(document, fontNoBlobUrl)).toThrow(
      'Blob URL not available for font: TestFont',
    );
  });
});
