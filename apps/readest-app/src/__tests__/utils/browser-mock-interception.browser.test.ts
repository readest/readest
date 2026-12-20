// Chromium says request interception is on before it is. A test file that turned
// it on for its first vi.mock could then import the real module (#9050), so the
// patched Playwright provider keeps it on. Drop this test with that patch.
import { expect, it } from 'vitest';

it('keeps request interception on in a file without mocks', async () => {
  const response = await fetch('/__vitest_keep_interception__');
  expect(response.status).toBe(204);
});
