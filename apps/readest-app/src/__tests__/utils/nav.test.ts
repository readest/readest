// @vitest-environment happy-dom
import { describe, test, expect, beforeEach, vi } from 'vitest';

// ── Module mocks ─────────────────────────────────────────────────────
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn().mockReturnValue({ label: 'main', close: vi.fn() }),
}));

vi.mock('@tauri-apps/api/webviewWindow', () => {
  const mockOnce = vi.fn();
  const ctor = vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this['once'] = mockOnce;
  }) as unknown as { getByLabel: ReturnType<typeof vi.fn> };
  ctor.getByLabel = vi.fn();
  return { WebviewWindow: ctor, getAllWebviewWindows: vi.fn().mockResolvedValue([]) };
});

vi.mock('@/services/environment', () => ({
  isPWA: vi.fn().mockReturnValue(false),
  isWebAppPlatform: vi.fn().mockReturnValue(false),
  isTauriAppPlatform: vi.fn().mockReturnValue(false),
}));

vi.mock('@/services/constants', () => ({
  BOOK_IDS_SEPARATOR: '+',
}));

vi.mock('@tauri-apps/plugin-os', () => ({
  version: vi.fn(),
}));

import { redirect } from 'next/navigation';
import { version as osVersion } from '@tauri-apps/plugin-os';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isPWA, isTauriAppPlatform, isWebAppPlatform } from '@/services/environment';
import {
  navigateToReader,
  navigateToLogin,
  navigateToProfile,
  navigateBackFromProfile,
  navigateToLibrary,
  navigateToResetPassword,
  navigateToUpdatePassword,
  redirectToLibrary,
  showReaderWindow,
  showLibraryWindow,
  ensureMainLibraryWindow,
  closeReaderWindowOrGoToLibrary,
} from '@/utils/nav';

const WebviewWindowCtor = WebviewWindow as unknown as { getByLabel: ReturnType<typeof vi.fn> };

// ── Helpers ──────────────────────────────────────────────────────────
function mockRouter() {
  return {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
    bfcacheId: 'test-bfcache-id',
  };
}

function makeAppService(isMacOS = false) {
  return { isMacOSApp: isMacOS } as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();

  // Reset default environment mock returns
  vi.mocked(isWebAppPlatform).mockReturnValue(false);
  vi.mocked(isPWA).mockReturnValue(false);
  vi.mocked(isTauriAppPlatform).mockReturnValue(false);

  // Reset getCurrentWindow default
  vi.mocked(getCurrentWindow).mockReturnValue({
    label: 'main',
    close: vi.fn(),
  } as unknown as ReturnType<typeof getCurrentWindow>);

  // Reset OS version default (Windows 11 build)
  vi.mocked(osVersion).mockReturnValue('10.0.22631');

  // Reset window.location
  Object.defineProperty(window, 'location', {
    value: { pathname: '/library', search: '?q=test' },
    writable: true,
  });

  // Reset sessionStorage
  sessionStorage.clear();
});

// ── Tests ────────────────────────────────────────────────────────────
describe('navigateToReader', () => {
  test('navigates to /reader with ids param for non-web platform', () => {
    const router = mockRouter();
    navigateToReader(router, ['book1', 'book2']);

    expect(router.push).toHaveBeenCalledTimes(1);
    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('/reader?');
    expect(url).toContain('ids=book1%2Bbook2');
  });

  test('replaces the current entry when asked', () => {
    const router = mockRouter();
    navigateToReader(router, ['book1'], '', { scroll: false, replace: true });

    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace.mock.calls[0]![0]).toContain('ids=book1');
  });

  test('navigates to /reader/id for web platform (non-PWA)', () => {
    vi.mocked(isWebAppPlatform).mockReturnValue(true);
    vi.mocked(isPWA).mockReturnValue(false);

    const router = mockRouter();
    navigateToReader(router, ['book1']);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toBe('/reader/book1');
  });

  test('web platform with PWA uses query param format', () => {
    vi.mocked(isWebAppPlatform).mockReturnValue(true);
    vi.mocked(isPWA).mockReturnValue(true);

    const router = mockRouter();
    navigateToReader(router, ['book1']);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('/reader?');
    expect(url).toContain('ids=book1');
  });

  test('joins multiple book IDs with + separator', () => {
    const router = mockRouter();
    navigateToReader(router, ['a', 'b', 'c']);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('ids=a%2Bb%2Bc');
  });

  test('appends additional query params for non-web platform', () => {
    const router = mockRouter();
    navigateToReader(router, ['book1'], 'view=scroll');

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('view=scroll');
    expect(url).toContain('ids=book1');
  });

  test('appends additional query params for web platform', () => {
    vi.mocked(isWebAppPlatform).mockReturnValue(true);
    vi.mocked(isPWA).mockReturnValue(false);

    const router = mockRouter();
    navigateToReader(router, ['book1'], 'view=scroll');

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toBe('/reader/book1?view=scroll');
  });

  test('passes navOptions through', () => {
    const router = mockRouter();
    navigateToReader(router, ['book1'], undefined, { scroll: false });

    expect(router.push).toHaveBeenCalledWith(expect.stringContaining('/reader'), { scroll: false });
  });
});

describe('navigateToLogin', () => {
  test('navigates to /auth with redirect from current path', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/library', search: '?q=test' },
      writable: true,
    });

    const router = mockRouter();
    navigateToLogin(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('/auth?redirect=');
    expect(url).toContain(encodeURIComponent('/library?q=test'));
  });

  test('uses / as redirect when already on /auth', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/auth', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToLogin(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toBe('/auth?redirect=%2F');
  });
});

describe('navigateToProfile', () => {
  test('navigates to /user with redirect from current path', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/reader', search: '?ids=book1' },
      writable: true,
    });

    const router = mockRouter();
    navigateToProfile(router);

    expect(router.push).toHaveBeenCalledWith(
      `/user?redirect=${encodeURIComponent('/reader?ids=book1')}`,
    );
    expect(document.documentElement.getAttribute('data-nav-direction')).toBe('forward');
  });

  test('navigates to /user with section when specified', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/library', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToProfile(router, 'sync');

    expect(router.push).toHaveBeenCalledWith(
      `/user?section=sync&redirect=${encodeURIComponent('/library')}`,
    );
    expect(document.documentElement.getAttribute('data-nav-direction')).toBe('forward');
  });
});

describe('navigateBackFromProfile', () => {
  test('returns to the page that opened the profile', () => {
    const router = mockRouter();
    navigateBackFromProfile(router, '/reader?ids=book1');

    expect(router.replace).toHaveBeenCalledWith('/reader?ids=book1');
    expect(document.documentElement.getAttribute('data-nav-direction')).toBe('back');
  });

  test('goes back to a book still open beneath instead of stacking a second reader', () => {
    const router = mockRouter();
    navigateBackFromProfile(router, '/reader?ids=book1', true);

    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
    expect(document.documentElement.getAttribute('data-nav-direction')).toBe('back');
  });

  test('slides back to the book where view transitions are supported', async () => {
    const router = mockRouter();
    document.body.appendChild(document.createElement('foliate-view'));
    const startViewTransition = vi.fn((update: () => Promise<void>) => {
      const updateCallbackDone = update();
      return { ready: updateCallbackDone, finished: updateCallbackDone, updateCallbackDone };
    });
    Object.assign(document, { startViewTransition });
    try {
      navigateBackFromProfile(router, '/reader?ids=book1', true);
      await vi.waitFor(() => expect(router.back).toHaveBeenCalledTimes(1));
      expect(startViewTransition).toHaveBeenCalledTimes(1);
    } finally {
      delete (document as { startViewTransition?: unknown }).startViewTransition;
      document.body.replaceChildren();
    }
  });

  test('falls back to /library without a redirect', () => {
    const router = mockRouter();
    navigateBackFromProfile(router, null);

    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
  });

  test('ignores a redirect that leaves the app', () => {
    const router = mockRouter();
    navigateBackFromProfile(router, '//evil.example.com');

    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
  });

  test('ignores a backslash redirect that browsers resolve off-site', () => {
    const router = mockRouter();
    navigateBackFromProfile(router, '/\\evil.example.com');

    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
  });
});

describe('navigateToLibrary', () => {
  test('replaces to /library without params by default', () => {
    const router = mockRouter();
    navigateToLibrary(router);

    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
  });

  test('replaces to /library with query params', () => {
    const router = mockRouter();
    navigateToLibrary(router, 'sort=title');

    expect(router.replace).toHaveBeenCalledWith('/library?sort=title', undefined);
  });

  test('passes navOptions through', () => {
    const router = mockRouter();
    navigateToLibrary(router, undefined, { scroll: false });

    expect(router.replace).toHaveBeenCalledWith('/library', { scroll: false });
  });

  test('uses lastLibraryParams from sessionStorage when navBack=true', () => {
    sessionStorage.setItem('lastLibraryParams', 'sort=author&view=list');

    const router = mockRouter();
    navigateToLibrary(router, undefined, undefined, true);

    expect(router.replace).toHaveBeenCalledWith('/library?sort=author&view=list', undefined);
  });

  test('ignores lastLibraryParams when navBack=false', () => {
    sessionStorage.setItem('lastLibraryParams', 'sort=author');

    const router = mockRouter();
    navigateToLibrary(router, 'sort=title', undefined, false);

    expect(router.replace).toHaveBeenCalledWith('/library?sort=title', undefined);
  });

  test('falls back when lastLibraryParams is null and navBack=true', () => {
    const router = mockRouter();
    navigateToLibrary(router, 'sort=date', undefined, true);

    // Should still use the provided queryParams since sessionStorage has nothing
    expect(router.replace).toHaveBeenCalledWith('/library?sort=date', undefined);
  });

  test('stays on / when already on the root library route', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToLibrary(router, 'sort=title');
    expect(router.replace).toHaveBeenCalledWith('/?sort=title', undefined);

    navigateToLibrary(router);
    expect(router.replace).toHaveBeenCalledWith('/', undefined);
  });

  test('still navigates to /library when called from another route like /reader', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/reader', search: '?ids=book1' },
      writable: true,
    });

    const router = mockRouter();
    navigateToLibrary(router, 'sort=title');
    expect(router.replace).toHaveBeenCalledWith('/library?sort=title', undefined);
  });
});

describe('redirectToLibrary', () => {
  test('calls redirect to /library', () => {
    redirectToLibrary();
    expect(redirect).toHaveBeenCalledWith('/library');
  });
});

describe('navigateToResetPassword', () => {
  test('navigates to /auth/recovery with redirect', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/settings', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToResetPassword(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('/auth/recovery?redirect=');
    expect(url).toContain(encodeURIComponent('/settings'));
  });

  test('uses / as redirect when on /auth', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/auth', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToResetPassword(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toBe('/auth/recovery?redirect=%2F');
  });
});

describe('navigateToUpdatePassword', () => {
  test('navigates to /auth/update with redirect', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/user', search: '?tab=security' },
      writable: true,
    });

    const router = mockRouter();
    navigateToUpdatePassword(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('/auth/update?redirect=');
    expect(url).toContain(encodeURIComponent('/user?tab=security'));
  });

  test('uses / as redirect when on /auth', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/auth', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToUpdatePassword(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toBe('/auth/update?redirect=%2F');
  });
});

describe('showReaderWindow', async () => {
  test('creates a new WebviewWindow with correct URL', async () => {
    const appService = makeAppService();
    await showReaderWindow(appService as never, ['book1', 'book2']);

    expect(WebviewWindow).toHaveBeenCalled();
    const constructorCall = vi.mocked(WebviewWindow).mock.calls[0]!;
    const url = constructorCall[1]!.url as string;
    expect(url).toContain('/reader?');
    expect(url).toContain('ids=book1%2Bbook2');
  });

  test('preserves the exact CFI and transient highlight in the reader window URL', async () => {
    const appService = makeAppService();
    const cfi = 'epubcfi(/6/2!/4/2:1)';
    await showReaderWindow(
      appService as never,
      ['book1'],
      `cfi=${encodeURIComponent(cfi)}&highlight=search`,
    );

    const url = vi.mocked(WebviewWindow).mock.calls[0]![1]!.url as string;
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.get('ids')).toBe('book1');
    expect(params.get('cfi')).toBe(cfi);
    expect(params.get('highlight')).toBe('search');
  });

  test('uses macOS-specific window options', async () => {
    const appService = makeAppService(true);
    await showReaderWindow(appService as never, ['book1']);

    const constructorCall = vi.mocked(WebviewWindow).mock.calls[0]!;
    const options = constructorCall[1]!;
    // The overlay title bar hides its title text natively, so the window is
    // named like every other platform's.
    expect(options.title).toBe('Readest');
    expect(options.decorations).toBe(true);
    expect(options.titleBarStyle).toBe('overlay');
  });

  test('uses non-macOS window options', async () => {
    const appService = makeAppService(false);
    await showReaderWindow(appService as never, ['book1']);

    const constructorCall = vi.mocked(WebviewWindow).mock.calls[0]!;
    const options = constructorCall[1]!;
    expect(options.title).toBe('Readest');
    expect(options.decorations).toBe(false);
    expect(options.transparent).toBe(true);
    expect(options.shadow).toBe(true);
  });

  test('drops the shadow on Windows 10, whose border is asymmetric', async () => {
    const appService = makeAppService(false);
    appService['isWindowsApp'] = true;
    vi.mocked(osVersion).mockReturnValue('10.0.19045');

    await showReaderWindow(appService as never, ['book1']);

    expect(vi.mocked(WebviewWindow).mock.calls[0]![1]!.shadow).toBe(false);
  });

  test('keeps the shadow on Windows 11 and an unparseable build', async () => {
    const appService = makeAppService(false);
    appService['isWindowsApp'] = true;

    vi.mocked(osVersion).mockReturnValue('10.0.22631');
    await showReaderWindow(appService as never, ['book1']);
    expect(vi.mocked(WebviewWindow).mock.calls.at(-1)![1]!.shadow).toBe(true);

    vi.mocked(osVersion).mockReturnValue('10.0');
    await showReaderWindow(appService as never, ['book1']);
    expect(vi.mocked(WebviewWindow).mock.calls.at(-1)![1]!.shadow).toBe(true);
  });
});

// WebView2 drops touchpad pinches unless its zoom is on. Elsewhere the option
// adds Ctrl+Plus and Ctrl+Minus zoom to the app (#9107).
describe('touchpad pinches', () => {
  test.each([
    ['windows', true],
    ['macos', false],
    ['linux', false],
  ])('reach the windows opened on %s: %s', async (osPlatform, enabled) => {
    const appService = makeAppService(osPlatform === 'macos');
    appService['osPlatform'] = osPlatform;
    WebviewWindowCtor.getByLabel.mockResolvedValue(null);

    await showReaderWindow(appService as never, ['book1']);
    await ensureMainLibraryWindow(appService as never);

    const options = vi.mocked(WebviewWindow).mock.calls.map(([, options]) => options!);
    expect(options.map((o) => o.zoomHotkeysEnabled)).toEqual([enabled, enabled]);
  });
});

describe('showLibraryWindow', async () => {
  test('creates a new WebviewWindow with file params', async () => {
    const appService = makeAppService();
    await showLibraryWindow(appService as never, ['file1.epub', 'file2.epub']);

    expect(WebviewWindow).toHaveBeenCalled();
    const constructorCall = vi.mocked(WebviewWindow).mock.calls[0]!;
    const url = constructorCall[1]!.url as string;
    expect(url).toContain('/library?');
    expect(url).toContain('file=file1.epub');
    expect(url).toContain('file=file2.epub');
  });
});

describe('ensureMainLibraryWindow', () => {
  test('shows and focuses the existing main window when present', async () => {
    const main = {
      show: vi.fn().mockResolvedValue(undefined),
      unminimize: vi.fn().mockResolvedValue(undefined),
      setFocus: vi.fn().mockResolvedValue(undefined),
    };
    WebviewWindowCtor.getByLabel.mockResolvedValue(main);

    await ensureMainLibraryWindow(makeAppService() as never);

    expect(WebviewWindowCtor.getByLabel).toHaveBeenCalledWith('main');
    expect(main.show).toHaveBeenCalled();
    expect(main.unminimize).toHaveBeenCalled();
    expect(main.setFocus).toHaveBeenCalled();
    expect(WebviewWindow).not.toHaveBeenCalled();
  });

  test('creates a new main-labelled window pointing at /library when missing', async () => {
    WebviewWindowCtor.getByLabel.mockResolvedValue(null);

    await ensureMainLibraryWindow(makeAppService() as never);

    expect(WebviewWindow).toHaveBeenCalledTimes(1);
    const [label, options] = vi.mocked(WebviewWindow).mock.calls[0]!;
    expect(label).toBe('main');
    expect((options as { url: string }).url).toBe('/library');
  });
});

describe('closeReaderWindowOrGoToLibrary', () => {
  function makeAppServiceWithWindow(hasWindow = true) {
    return { isMacOSApp: false, hasWindow } as Record<string, unknown>;
  }

  test('on web platform, navigates current view to /library', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(makeAppServiceWithWindow() as never, router);

    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
    expect(WebviewWindowCtor.getByLabel).not.toHaveBeenCalled();
  });

  test('in Tauri main window, navigates the same window to /library', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    const close = vi.fn();
    vi.mocked(getCurrentWindow).mockReturnValue({
      label: 'main',
      close,
    } as unknown as ReturnType<typeof getCurrentWindow>);

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(makeAppServiceWithWindow() as never, router);

    expect(close).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
  });

  test('in dedicated reader window, ensures main library window and closes self', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    const close = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getCurrentWindow).mockReturnValue({
      label: 'reader-0',
      close,
    } as unknown as ReturnType<typeof getCurrentWindow>);
    const main = {
      show: vi.fn().mockResolvedValue(undefined),
      unminimize: vi.fn().mockResolvedValue(undefined),
      setFocus: vi.fn().mockResolvedValue(undefined),
    };
    WebviewWindowCtor.getByLabel.mockResolvedValue(main);

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(makeAppServiceWithWindow() as never, router);

    expect(WebviewWindowCtor.getByLabel).toHaveBeenCalledWith('main');
    expect(main.show).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  test('uses lastLibraryParams from sessionStorage when navigating', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    sessionStorage.setItem('lastLibraryParams', 'sort=author');

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(makeAppServiceWithWindow() as never, router);

    expect(router.replace).toHaveBeenCalledWith('/library?sort=author', undefined);
  });

  test('falls back to navigation when appService is null', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(null, router);

    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
  });
});
