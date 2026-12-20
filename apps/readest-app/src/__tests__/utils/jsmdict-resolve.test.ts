// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { MDX, MDD, BlobScanner } from 'js-mdict';

const MDX_PATH = path.resolve(
  __dirname,
  '../../../../../packages/js-mdict/tests/data/mini/mini.mdx',
);
const MDD_PATH = path.resolve(
  __dirname,
  '../../../../../packages/js-mdict/tests/data/mini/mini.mdd',
);

const u32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};
const utf16 = (text: string) => Buffer.from(text, 'utf16le');

/**
 * A v1.2 MDD holding two 1.5 GiB resources, then `resource`, each in a block of
 * its own. Only the bytes around the large blocks exist; reading one throws.
 */
const createLargeMddV1 = (resource: Buffer): Blob => {
  const keys = ['\\a.png', '\\b.png', '\\c.png'];
  const sizes = [1.5 * 1024 ** 3, 1.5 * 1024 ** 3, resource.length];
  const uncompressed = Buffer.alloc(8); // Block prefix: compression type, checksum.
  const packedSize = (size: number) => u32(size + uncompressed.length);

  const header = utf16('<Library_Data GeneratedByEngineVersion="1.2" Encrypted="No"/>\0');
  const keyBlock = Buffer.concat([
    uncompressed,
    ...keys.flatMap((key, i) => [u32([0, sizes[0]!, sizes[0]! * 2][i]!), utf16(`${key}\0`)]),
  ]);
  const keyInfo = Buffer.concat([
    u32(keys.length),
    ...[keys[0]!, keys[2]!].flatMap((key) => [Buffer.from([key.length]), utf16(key)]),
    u32(keyBlock.length),
    u32(keyBlock.length - uncompressed.length),
  ]);
  const recordInfo = Buffer.concat(sizes.flatMap((size) => [packedSize(size), u32(size)]));
  const largeBlocksLength = 2 * (sizes[0]! + uncompressed.length);
  const lastBlock = Buffer.concat([uncompressed, resource]);
  const head = Buffer.concat([
    u32(header.length),
    header,
    u32(0),
    ...[1, keys.length, keyInfo.length, keyBlock.length].map(u32),
    keyInfo,
    keyBlock,
    ...[3, keys.length, recordInfo.length, largeBlocksLength + lastBlock.length].map(u32),
    recordInfo,
  ]);

  const lastBlockStart = head.length + largeBlocksLength;
  return Object.defineProperties(new Blob([]), {
    name: { value: 'large.mdd' },
    slice: {
      value: (start: number, end: number) => {
        if (start >= 0 && end <= head.length) return new Blob([head.subarray(start, end)]);
        if (start >= lastBlockStart) {
          return new Blob([lastBlock.subarray(start - lastBlockStart, end - lastBlockStart)]);
        }
        throw new Error(`unexpected read of ${start}-${end}`);
      },
    },
  });
};

describe('js-mdict resolves from readest-app', () => {
  it('exports the expected symbols', () => {
    expect(typeof MDX).toBe('function');
    expect(typeof MDD).toBe('function');
    expect(typeof BlobScanner).toBe('function');
  });

  it('opens an mdx via Blob (lazy slicing)', async () => {
    const bytes = await readFile(MDX_PATH);
    const file = new Blob([bytes]);
    Object.defineProperty(file, 'name', { value: 'mini.mdx' });
    const mdx = await MDX.create(file as Blob);
    expect(mdx.keywordList.length).toBeGreaterThan(0);
    const result = await mdx.lookup('ask');
    expect(typeof result.definition).toBe('string');
    expect(result.keyText).toBe('ask');
  });

  it('opens an mdd via Blob and locates a real key', async () => {
    const bytes = await readFile(MDD_PATH);
    const file = new Blob([bytes]);
    Object.defineProperty(file, 'name', { value: 'mini.mdd' });
    const mdd = await MDD.create(file as Blob);
    expect(mdd.keywordList.length).toBeGreaterThan(0);
    const firstKey = mdd.keywordList[0]!.keyText;
    const located = await mdd.locate(firstKey);
    expect(located.keyText).toBe(firstKey);
  });

  it('opens a v1.x mdd over 2 GiB and reads a resource stored past that point', async () => {
    const opening = MDD.create(createLargeMddV1(Buffer.from('third image')));
    await expect(opening).resolves.toBeInstanceOf(MDD);
    const { data } = await (await opening).locateBytes('c.png');
    expect(Buffer.from(data ?? []).toString()).toBe('third image');
  });
});
