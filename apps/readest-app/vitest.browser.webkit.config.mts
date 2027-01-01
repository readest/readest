import { defineConfig } from 'vitest/config';
import base from './vitest.browser.config.mts';

// The browser config, run in WebKit (the engine of the macOS and iOS apps)
// on the tests listed here. WebKit paginates differently from Chromium: it
// cuts anything taller than a page where it falls, where Chromium moves it
// whole. List a test here when it checks a rule only WebKit needs, so it fails
// in CI when that rule regresses; in Chromium alone it passes either way.
export default defineConfig({
  ...base,
  // Vite prebundles only what the tests listed here import. In a cache shared
  // with Chromium, the next Chromium run would find packages missing, and
  // reload the page in the middle of a test.
  cacheDir: 'node_modules/.vite/browser-webkit',
  test: {
    ...base.test,
    include: [
      'src/__tests__/document/paginator-image-page-fits.browser.test.ts',
      'src/__tests__/app/user/gift-card-layout.browser.test.tsx',
      // WebKit kept drawing a replaced filter after a theme change (#7981)
      'src/__tests__/utils/dark-monochrome-filter.browser.test.ts',
      // WebKit draws a filter url() only from the document holding it (#7391, #8705)
      'src/__tests__/utils/pdf-invert-text-lift.browser.test.ts',
      // WebKit gives the space ending a vertical line no box (#8027)
      'src/__tests__/app/reader/utils/inkAnchoring.browser.test.ts',
      // WebKit lays a vertical spread out with its own column axis (#8265)
      'src/__tests__/document/paginator-vertical-spread.browser.test.ts',
      // WebKit lays out a copy of the pages with other columns when its width is rounded (#10262)
      'src/__tests__/document/paginator-loupe.browser.test.ts',
      // WebKit doesn't anchor the strip to sections that grew before (#8284)
      'src/__tests__/app/reader/wordlens-scrolled-position.browser.test.ts',
      'src/__tests__/app/reader/translation-scrolled-position.browser.test.ts',
      // WebKit doesn't focus a pressed button, so the field blurs to nothing (#8494)
      'src/__tests__/app/library/library-search-history-tap.browser.test.tsx',
      // Keyboard review needs focus on the word after a click (#10055).
      'src/__tests__/components/vocabulary/vocabulary-dialog-layout.browser.test.tsx',
      // WebKit places a highlight's underline by the text's style, not the highlight's
      'src/__tests__/app/reader/utils/xrayNames.browser.test.ts',
      // WebKit doesn't keep a vertical page in place when a section behind is released (#8732)
      'src/__tests__/document/paginator-paginated.browser.test.ts',
      // WebKit starts a word selection before a line's wrapped <br>
      'src/__tests__/document/pdf-line-start-word.browser.test.ts',
      // WebKit gives the space that ends a wrapped word a box of its own
      'src/__tests__/document/pdf-word-positions.browser.test.ts',
      // WebKit says it anchors the scrolled strip, and doesn't
      'src/__tests__/document/paginator-scrolled-strip-position.browser.test.ts',
      // WebKit can scroll for focus after the next frame (#8972)
      'src/__tests__/document/paginator-focus.browser.test.ts',
      // WebKit doesn't send `loadingdone` when a font comes in
      'src/__tests__/document/paginator-late-font-page.browser.test.ts',
      // WebKit on a Mac drops the font smoothing of stroked text (#9014)
      'src/__tests__/utils/text-thickness.browser.test.ts',
      // WebKit's columns are as wide as the page in a vertical spread (#10202)
      'src/__tests__/utils/warichu-layout.browser.test.ts',
    ],
    browser: { ...base.test?.browser, instances: [{ browser: 'webkit' }] },
  },
});
