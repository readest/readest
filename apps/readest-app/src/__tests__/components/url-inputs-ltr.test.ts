// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';

/**
 * An address is left-to-right text (DESIGN.md §2.8). Typed in a field that takes
 * the direction of an RTL UI, its last slash moves to the front: a KOReader sync
 * server read "/https://sync.koreader.rocks".
 */

const SRC = resolve(process.cwd(), 'src');

/** Every `<input>` with its attributes, past any `>` in a string or inside `{...}`. */
const findInputs = (src: string) =>
  [...src.matchAll(/<input\b/g)].map((m) => {
    let depth = 0;
    let end = m.index!;
    while (end < src.length && (depth || src[end] !== '>')) {
      if (src[end] === '{') depth++;
      else if (src[end] === '}') depth--;
      else if (!depth && src.startsWith("='", end)) end = src.indexOf("'", end + 2);
      end++;
    }
    return src.slice(m.index!, end);
  });

const isAddress = (input: string) =>
  /\b(?:type|inputMode)='url'|\bplaceholder='https?:|\bvalue=\{[^}]*(?:\b|[a-z])(?:url|Url|rootPath)\b/.test(
    input,
  );

describe('address inputs', () => {
  it('finds an address field by its type, its placeholder or its value', () => {
    const src = `
      <input type='url' onChange={(e) => set(e.target.value)} value={x} />
      <input placeholder='https://<account>.example.com' value={endpoint} />
      <input value={draft.baseUrl ?? ''} />
      <input value={rootPath} />
      <input type='text' value={username} onChange={(e) => setUrl(e.target.value)} />
      <input type='checkbox' checked={curl} />`;
    expect(findInputs(src).map(isAddress)).toEqual([true, true, true, true, false, false]);
  });

  it('are left-to-right, on the right in an RTL UI', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
      (file) => file.endsWith('.tsx') && !file.startsWith('__tests__'),
    );
    const inputs = files.flatMap((file) =>
      findInputs(readFileSync(join(SRC, file), 'utf8'))
        .filter(isAddress)
        .map((input) => ({ file, input })),
    );
    expect(inputs.length).toBeGreaterThan(15);
    const wrong = inputs.filter(
      ({ input }) => !input.includes("dir='ltr'") || !input.includes('rtl:text-right'),
    );
    expect(wrong.map(({ file, input }) => `${file}: ${input.replace(/\s+/g, ' ')}`)).toEqual([]);
  });
});
