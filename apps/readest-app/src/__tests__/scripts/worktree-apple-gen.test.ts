// @vitest-environment node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { copyAppleGen } from '../../../scripts/worktree-apple-gen';

// Some of gen/apple is tracked in git, so it is already there in a new
// worktree. `pnpm worktree:new` took that for a finished copy and left out the
// git-ignored files, and an iOS build failed on ExportOptions.plist: NotFound.

// A git hook (pre-push runs this suite) exports GIT_DIR and friends, which would
// point the git commands below at the real repository, not the temp one.
const hookEnv: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const key of Object.keys(process.env).filter((name) => name.startsWith('GIT_'))) {
    hookEnv[key] = process.env[key];
    delete process.env[key];
  }
});
afterAll(() => Object.assign(process.env, hookEnv));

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

/** The main checkout's gen/apple: a folder in a repo that tracks some of its files. */
const mainFolder = (tracked: Record<string, string>, ignored: Record<string, string>) => {
  const files = Object.entries({ ...tracked, ...ignored });
  const repo = folder(Object.fromEntries(files.map(([file, text]) => [`gen/apple/${file}`, text])));
  const dir = path.join(repo, 'gen/apple');
  execSync('git init -q', { cwd: repo });
  for (const file of Object.keys(tracked)) execSync(`git add -- "${file}"`, { cwd: dir });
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
    const main = mainFolder(
      { 'project.yml': 'main', 'Readest_iOS/Info.plist': 'main' },
      { 'ExportOptions.plist': 'export', 'Readest_iOS/ignored.plist': 'ignored' },
    );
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

  it('does not bring back a tracked file the branch deleted', () => {
    const main = mainFolder(
      { 'project.yml': 'main', 'Readest_iOS/Deleted.swift': 'main' },
      { 'ExportOptions.plist': 'export' },
    );
    const worktree = folder({ 'project.yml': 'branch' });

    copyAppleGen(main, worktree);

    expect(filesIn(worktree)).toEqual(['ExportOptions.plist', 'project.yml']);
  });

  it('keeps a file the branch started to track', () => {
    const main = mainFolder({}, { 'ExportOptions.plist': 'main' });
    const worktree = folder({ 'ExportOptions.plist': 'branch' });

    copyAppleGen(main, worktree);

    expect(fs.readFileSync(path.join(worktree, 'ExportOptions.plist'), 'utf8')).toBe('branch');
  });

  it('leaves out what a build makes again', () => {
    const main = mainFolder(
      {},
      {
        'ExportOptions.plist': 'export',
        'build/arm64/Readest.ipa': 'ipa',
        'Externals/arm64/release/libapp.a': 'lib',
        'Pods/Manifest.lock': 'pods',
        'Readest.xcodeproj/xcuserdata/me.plist': 'state',
      },
    );
    const worktree = folder({});

    copyAppleGen(main, worktree);

    expect(filesIn(worktree)).toEqual(['ExportOptions.plist']);
  });
});
