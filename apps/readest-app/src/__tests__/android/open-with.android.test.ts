import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { adbShell } from './helpers/adb';
import { APP_PKG, detectAndroidEnv, openFixtureBook } from './helpers/reader';

// A book opened right after Readest was started from its icon reached the
// activity before its plugins were there. Nobody read it, and the app stayed in
// the library.

const FIXTURE = path.resolve(__dirname, '../fixtures/data/sample-alice.epub');

const env = await detectAndroidEnv();
if (!env) {
  console.warn('[test:android] no adb device with Readest installed — skipping open with');
}

describe.runIf(env)('Android open with', () => {
  afterAll(async () => {
    await adbShell(`am force-stop ${APP_PKG}`);
  });

  it('opens a book that arrives while the app is still starting', async () => {
    const page = await openFixtureBook(FIXTURE, { afterLauncher: true });
    try {
      expect(await page.evaluate<string>('return location.pathname;')).toContain('/reader');
    } finally {
      page.close();
    }
  });
});
