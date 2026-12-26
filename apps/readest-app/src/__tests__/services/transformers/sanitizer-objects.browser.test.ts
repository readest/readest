// The chapter sanitizer unwraps an <object> that isn't a book image to its
// fallback content. A throw there would leave the chapter unsanitized: the
// transform pipeline logs a failed step and goes on with its input. This runs
// in Chromium because jsdom moves a node's children in quadratic time.
import { expect, test } from 'vitest';

import { transformContent } from '@/services/transformService';
import type { ViewSettings } from '@/types/book';

test('still sanitizes a chapter whose object has a huge fallback', async () => {
  // One argument per fallback node overflows the call stack.
  const fallback = '<br/>'.repeat(200000);
  const result = await transformContent({
    bookKey: 'book',
    viewSettings: {} as ViewSettings,
    userLocale: 'en',
    isFixedLayout: false,
    content:
      '<html><head></head><body><img src="x" onerror="alert(1)"/>' +
      `<object data="https://example.invalid/x" type="text/html">${fallback}</object>` +
      '</body></html>',
    transformers: ['sanitizer'],
  });
  expect(result).not.toContain('onerror');
  expect(result).not.toContain('<object');
  expect(result.match(/<br/g)).toHaveLength(200000);
});
