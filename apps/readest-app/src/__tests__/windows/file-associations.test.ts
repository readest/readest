// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #8294: on Windows, Tauri's NSIS template makes every `bundle.fileAssociations`
 * entry the extension's default class (it ignores `rank`). For `.txt` that
 * replaced `txtfile`, so Explorer's New > Text Document showed Readest's
 * "TXT file". The Windows config keeps Readest's associations to ebook formats.
 * The installer hooks list the common formats under Open with instead.
 * The hooks' registry behavior is tested by src-tauri/nsis/tests/file-associations.nsi.
 */

interface FileAssociation {
  ext: string[];
}

const OPEN_WITH_ONLY = ['txt', 'md', 'pdf', 'cbz'];

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf-8');
const base = JSON.parse(read('src-tauri/tauri.conf.json')) as {
  bundle: { fileAssociations: FileAssociation[] };
};
const windows = JSON.parse(read('src-tauri/tauri.windows.conf.json')) as {
  bundle: { fileAssociations?: FileAssociation[] };
};
// Tauri merges the platform file as a JSON Merge Patch: an array replaces the base one.
const windowsAssociations = windows.bundle.fileAssociations ?? base.bundle.fileAssociations;
const openWithInHooks = [
  ...read('src-tauri/nsis/installer-hooks.nsh').matchAll(
    /!insertmacro REGISTER_OPEN_WITH "(\w+)"/g,
  ),
].map((m) => m[1]);

describe('Windows file associations', () => {
  it('does not make Readest the default app for common formats', () => {
    const exts = windowsAssociations.flatMap((a) => a.ext);
    for (const ext of OPEN_WITH_ONLY) expect(exts).not.toContain(ext);
  });

  it('keeps every other format as in the base config', () => {
    expect(windowsAssociations).toEqual(
      base.bundle.fileAssociations.filter((a) => !a.ext.some((e) => OPEN_WITH_ONLY.includes(e))),
    );
  });

  it('offers the common formats under Open with', () => {
    expect(openWithInHooks.sort()).toEqual([...OPEN_WITH_ONLY].sort());
  });
});
