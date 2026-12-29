import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

// The test files that take over 20 s. Nearly all of it is waiting for page
// turns, swipes and scrolls to come to rest.
const LONG_FILES = [
  'src/__tests__/app/reader/components/handwriting/HandwritingOverlay-page-motion.browser.test.tsx',
  'src/__tests__/app/reader/wordlens-scrolled-position.browser.test.ts',
  'src/__tests__/document/comic-panels.browser.test.ts',
  'src/__tests__/document/fixed-layout-pinch-at-fingers.browser.test.ts',
  'src/__tests__/document/fixed-layout-scroll-fit-page.browser.test.ts',
  'src/__tests__/document/paginator-backward-preload.browser.test.ts',
  'src/__tests__/document/paginator-paginated.browser.test.ts',
  'src/__tests__/document/paginator-reopen-spread.browser.test.ts',
  'src/__tests__/document/paginator-scroll-during-fill.browser.test.ts',
  'src/__tests__/document/paginator-scrolled-strip-position.browser.test.ts',
  'src/__tests__/document/paginator-turn-styles.browser.test.ts',
  'src/__tests__/document/scrolled-turn-whole-lines.browser.test.ts',
  'src/__tests__/document/split-wide-pages.browser.test.ts',
];

declare module 'vitest' {
  interface ProvidedContext {
    /** Set for the files that every shard runs a share of, see `vitest.browser.setup.ts`. */
    sharedFiles?: { files: string[]; index: number; count: number };
  }
}

/**
 * Vitest gives a whole file to one shard, which then takes at least as long as
 * its longest file. Here every shard runs the long files, and each their share
 * of the tests in them.
 */
export class SharedFilesSequencer extends BaseSequencer {
  private isLong = (spec: TestSpecification) =>
    LONG_FILES.includes(relative(this.ctx.config.root, spec.moduleId));

  override async shard(specs: TestSpecification[]) {
    const long = specs.filter(this.isLong);
    for (const project of new Set(long.map((spec) => spec.project)))
      project.provide('sharedFiles', {
        files: long.map((spec) => spec.moduleId),
        ...this.ctx.config.shard!,
      });
    return [...long, ...(await super.shard(specs.filter((spec) => !this.isLong(spec))))];
  }

  // A shard starts with Vite compiling what the tests import, on every core.
  // The long files depend on timing, so they come after that.
  override async sort(specs: TestSpecification[]) {
    const sorted = await super.sort(specs);
    if (!this.ctx.config.shard) return sorted;
    return [...sorted.filter((spec) => !this.isLong(spec)), ...sorted.filter(this.isLong)];
  }
}
