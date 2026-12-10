/// <reference types="@vitest/browser-playwright" />
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { create, type StoreApi } from 'zustand';
import HeaderBar from '@/app/reader/components/HeaderBar';
import { AnnotationHoverProvider } from '@/app/reader/components/AnnotationHoverProvider';
import type { FoliateView } from '@/types/view';
import FooterBar from '@/app/reader/components/footerbar/FooterBar';
import { getDirFromUILanguage } from '@/utils/rtl';
import '@/styles/globals.css';

let mobile = false;
let readerView: (EventTarget & { renderer: { getContents: () => { doc: Document }[] } }) | null =
  null;
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { isMobile: mobile } }) }));
vi.mock('@/store/readerStore', () => {
  const useReaderStore = create(() => ({
    bookKeys: ['book-1'],
    hoveredBookKey: '',
    setHoveredBookKey: (key: string) => useReaderStore.setState({ hoveredBookKey: key }),
    bottomBarTab: '',
    setBottomBarTab: () => {},
    getView: () => readerView,
    getViewState: () => null,
    getViewSettings: () => ({
      enableAnnotationQuickActions: false,
      writingMode: 'horizontal-tb',
      showHeader: true,
      showFooter: true,
      marginTopPx: 44,
      marginBottomPx: 44,
    }),
  }));
  return { useReaderStore };
});
vi.mock('@/store/bookDataStore', async () => {
  const { bookDataStoreHooks } = await import('@/__tests__/helpers/book-data-store-mock');
  return {
    ...bookDataStoreHooks(() => ({
      getBookData: () => null,
      getConfig: () => null,
      setConfig: () => {},
    })),
  };
});
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalReadSettings: { highlightStyle: 'highlight', highlightStyles: {} } },
  }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: (
    select?: (state: {
      isIPhoneDuo: boolean;
      systemUIVisible: boolean;
      statusBarHeight: number;
    }) => unknown,
  ) => {
    const state = { isIPhoneDuo: false, systemUIVisible: false, statusBarHeight: 0 };
    return select ? select(state) : state;
  },
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    isSideBarVisible: false,
    isSideBarPinned: false,
    getIsSideBarVisible: () => false,
    setSideBarVisible: () => {},
  }),
}));
vi.mock('@/store/trafficLightStore', () => ({
  useTrafficLightStore: () => ({
    trafficLightInFullscreen: false,
    setTrafficLightVisibility: () => {},
  }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: () => {},
    releaseBackKeyInterception: () => {},
  }),
}));
vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: false }),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: () => {} }));
vi.mock('@/app/reader/components/SidebarToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/BookmarkToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/NotebookToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/TranslationToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/DuoBookModeToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/ViewMenu', () => ({ default: () => null }));
vi.mock('@/app/reader/components/SyncInfoDialog', () => ({ default: () => null }));
vi.mock('@/components/WindowButtons', () => ({ default: () => null }));
vi.mock('@/components/Dropdown', () => ({ default: () => null }));
vi.mock('@/app/reader/components/footerbar/MobileFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/footerbar/DesktopFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/tts/TTSControl', () => ({ default: () => null }));
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));

const { useReaderStore } = (await import('@/store/readerStore')) as unknown as {
  useReaderStore: StoreApi<{ hoveredBookKey: string }>;
};
const insets = { top: 0, right: 0, bottom: 0, left: 0 };
let frame: HTMLIFrameElement;
let annotationView:
  | (HTMLElement & {
      open(book: unknown): Promise<void>;
      close(): void;
      renderer: HTMLElement;
    })
  | null = null;

const mount = async (realOverlayer = false) => {
  frame = document.createElement('iframe');
  Object.assign(frame.style, {
    position: 'fixed',
    inset: '0',
    width: '100%',
    height: '100%',
    border: '0',
  });
  const loaded = new Promise<void>((resolve) =>
    frame.addEventListener('load', () => resolve(), { once: true }),
  );
  frame.srcdoc =
    '<body style="margin:0;height:100vh"><div id="annotation" style="position:absolute;left:200px;top:200px;width:200px;height:80px;background:yellow">Highlighted text</div></body>';
  document.body.append(frame);
  await loaded;
  const doc = frame.contentDocument!;
  const previous = document.implementation.createHTMLDocument();
  previous.body.style.cursor = 'pointer';
  readerView = Object.assign(new EventTarget(), {
    renderer: { getContents: () => [{ doc: previous }, { doc }] },
  });
  const result = render(
    <AnnotationHoverProvider view={readerView as FoliateView} enabled={!mobile}>
      <div className='pointer-events-none fixed inset-0'>
        <HeaderBar
          bookKey='book-1'
          bookTitle='Book'
          isTopLeft={false}
          isHoveredAnim={false}
          gridInsets={insets}
          screenInsets={insets}
          onCloseBook={() => {}}
          onGoToLibrary={() => {}}
        />
        <div className='pointer-events-auto contents'>
          <FooterBar bookKey='book-1' bookFormat='PDF' isHoveredAnim={false} gridInsets={insets} />
        </div>
      </div>
    </AnnotationHoverProvider>,
  );
  if (realOverlayer) {
    await import('foliate-js/view.js');
    const { Overlayer } = await import('foliate-js/overlayer.js');
    annotationView = document.createElement('foliate-view') as NonNullable<typeof annotationView>;
    await annotationView.open({
      dir: 'ltr',
      rendition: { layout: 'pre-paginated', viewport: { width: 600, height: 900 } },
      sections: [{ linear: 'yes', load: async () => ({ src: 'srcdoc', data: '<p>x</p>' }) }],
    });
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById('annotation')!);
    annotationView.renderer.dispatchEvent(
      new CustomEvent('create-overlayer', {
        detail: {
          doc,
          index: 0,
          attach: (layer: { add(key: string, range: Range, draw: unknown): void }) =>
            layer.add('highlight', range, Overlayer.highlight),
        },
      }),
    );
  } else {
    // Like foliate's overlayer, write the cursor directly and leave it on the
    // document when the mouse exits. Register after the bars to test ordering.
    doc.addEventListener('mousemove', (event) => {
      doc.body.style.cursor = (event.target as Element).id === 'annotation' ? 'pointer' : '';
    });
  }
  return result.container;
};

const move = async (x: number, y: number) => {
  // CDP coordinates are relative to the top-level browser, not Vitest's iframe.
  for (let current: Window = window; current !== current.parent; current = current.parent) {
    const rect = current.frameElement!.getBoundingClientRect();
    const scale = rect.width / (current.frameElement as HTMLElement).offsetWidth || 1;
    x = rect.left + x * scale;
    y = rect.top + y * scale;
  }
  await cdp().send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
};

let originalDir: string | null;
let originalUiLanguage: string | null;

beforeEach(() => {
  originalDir = document.documentElement.getAttribute('dir');
  originalUiLanguage = localStorage.getItem('i18nextLng');
});

afterEach(() => {
  cleanup();
  annotationView?.close();
  annotationView?.remove();
  annotationView = null;
  frame?.remove();
  readerView = null;
  mobile = false;
  useReaderStore.setState({ hoveredBookKey: '' });
  document.documentElement.removeAttribute('data-eink');
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.classList.remove('ui-rtl');
  if (originalDir === null) document.documentElement.removeAttribute('dir');
  else document.documentElement.setAttribute('dir', originalDir);
  if (originalUiLanguage === null) localStorage.removeItem('i18nextLng');
  else localStorage.setItem('i18nextLng', originalUiLanguage);
});

it('follows the real Foliate overlayer cursor and restores bottom-edge hover', async () => {
  await page.viewport(1280, 900);
  const container = await mount(true);
  const doc = frame.contentDocument!;
  const strips = [...container.querySelectorAll<HTMLElement>('[role="none"]')];
  await move(250, 208);
  await expect.poll(() => doc.body.style.cursor).toBe('pointer');
  await expect
    .poll(() => strips.every((strip) => getComputedStyle(strip).pointerEvents === 'none'))
    .toBe(true);
  // Foliate throttles hit tests to 200 ms. Keep moving until its real listener
  // clears the cursor, rather than writing the cursor or re-rendering the bars.
  let y = 450;
  await expect
    .poll(async () => {
      await move(800, y++);
      return doc.body.style.cursor;
    })
    .toBe('');
  await expect
    .poll(() => strips.every((strip) => getComputedStyle(strip).pointerEvents === 'auto'))
    .toBe(true);
  await move(800, 880);
  await expect.poll(() => useReaderStore.getState().hoveredBookKey).toBe('book-1');
});

it.each([
  { edge: 'top', y: 10, dark: false, eink: false, rtl: false },
  { edge: 'bottom', y: 880, dark: true, eink: false, rtl: true },
  { edge: 'top', y: 10, dark: false, eink: true, rtl: true },
])('reveals both bars from the $edge after a highlight and a stale cached page: $dark/$eink/$rtl', async ({
  y,
  dark,
  eink,
  rtl,
}) => {
  await page.viewport(1280, 900);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-eink', String(eink));
  document.documentElement.classList.toggle('ui-rtl', rtl);
  document.documentElement.dir = rtl ? 'rtl' : 'ltr';
  localStorage.setItem('i18nextLng', rtl ? 'ar' : 'en');
  const container = await mount();
  expect(getDirFromUILanguage() === 'rtl').toBe(rtl);
  expect(getComputedStyle(container.querySelector('.header-bar')!).direction).toBe(
    rtl ? 'rtl' : 'ltr',
  );
  const strips = [...container.querySelectorAll<HTMLElement>('[role="none"]')];
  await move(250, 230);
  await expect
    .poll(() => strips.every((strip) => getComputedStyle(strip).pointerEvents === 'none'))
    .toBe(true);
  // The annotation remains reachable while the strips yield to it.
  expect(document.elementFromPoint(250, 230)).toBe(frame);
  await move(800, 450);
  await expect
    .poll(() => strips.every((strip) => getComputedStyle(strip).pointerEvents === 'auto'))
    .toBe(true);
  await move(800, y);
  await expect.poll(() => useReaderStore.getState().hoveredBookKey).toBe('book-1');
  await expect
    .poll(() => getComputedStyle(container.querySelector('.header-bar')!).opacity)
    .toBe('1');
  await expect
    .poll(() => getComputedStyle(container.querySelector('.footer-bar')!).opacity)
    .toBe('1');
});

it('keeps mobile hover strips transparent to page input', async () => {
  mobile = true;
  await page.viewport(390, 844);
  const container = await mount();
  await move(250, 230);
  await move(250, 450);
  await act(async () => {
    window.dispatchEvent(new FocusEvent('blur'));
  });
  const strips = [...container.querySelectorAll<HTMLElement>('[role="none"]')];
  expect(strips.every((strip) => getComputedStyle(strip).pointerEvents === 'none')).toBe(true);
  expect(useReaderStore.getState().hoveredBookKey).toBe('');
});
