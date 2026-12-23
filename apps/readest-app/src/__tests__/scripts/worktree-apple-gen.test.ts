// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { copyAppleGen } from '../../../scripts/worktree-apple-gen';

// Some of gen/apple is tracked in git, so it is already there in a new
// worktree. `pnpm worktree:new` took that for a finished copy and left out the
// git-ignored files, and an iOS build failed on ExportOptions.plist: NotFound.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A folder holding `files`, a map of relative path to content. */
const folder = (files: Record<string, string>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-apple-gen-'));
  dirs.push(dir);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return dir;
};

const filesIn = (dir: string) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(dir, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, '/'),
    )
    .sort();

describe('copyAppleGen', () => {
  it('adds the files git leaves out to the tracked ones, and keeps the branch copy', () => {
    const main = folder({
      'project.yml': 'main',
      'Readest_iOS/Info.plist': 'main',
      'ExportOptions.plist': 'export',
      'Readest_iOS/ignored.plist': 'ignored',
    });
    const worktree = folder({ 'project.yml': 'branch', 'Readest_iOS/Info.plist': 'branch' });

    copyAppleGen(main, worktree);

    expect(filesIn(worktree)).toEqual([
      'ExportOptions.plist',
      'Readest_iOS/Info.plist',
      'Readest_iOS/ignored.plist',
      'project.yml',
    ]);
    expect(fs.readFileSync(path.join(worktree, 'project.yml'), 'utf8')).toBe('branch');
    expect(fs.readFileSync(path.join(worktree, 'Readest_iOS/Info.plist'), 'utf8')).toBe('branch');
  });

  it('leaves out what a build makes again', () => {
    const main = folder({
      'ExportOptions.plist': 'export',
      'build/arm64/Readest.ipa': 'ipa',
      'Externals/arm64/release/libapp.a': 'lib',
      'Pods/Manifest.lock': 'pods',
      'Readest.xcodeproj/xcuserdata/me.plist': 'state',
    });
    const worktree = folder({});

    copyAppleGen(main, worktree);

    expect(filesIn(worktree)).toEqual(['ExportOptions.plist']);
  });
});
