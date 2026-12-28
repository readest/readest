// @vitest-environment node
import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import { expect, it } from 'vitest';

const SRC = resolve(process.cwd(), 'src');

/** The opening tag of every `<input type='search'>`. */
const searchFields = (source: string) =>
  source
    .split('<input')
    .slice(1)
    .map((rest) => rest.slice(0, rest.indexOf('/>')))
    .filter((tag) => /type=['"]search['"]/.test(tag));

// The browser draws its own clear button in these fields, a blue cross in
// Chromium. Use SearchInput, which has the app's.
it("shows the browser's own clear button in no search field", () => {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf-8' }).filter(
    (file) => file.endsWith('.tsx') && !file.includes('__tests__'),
  );
  const fields = files.flatMap((file) =>
    searchFields(readFileSync(join(SRC, file), 'utf-8')).map((tag) => ({ file, tag })),
  );
  expect(fields.length).toBeGreaterThan(0);
  expect(
    fields
      .filter(({ tag }) => !tag.includes('[&::-webkit-search-cancel-button]:hidden'))
      .map(({ file }) => file),
  ).toEqual([]);
});
