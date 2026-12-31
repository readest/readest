// @vitest-environment node
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// `git submodule deinit` edits the config that every worktree shares. After a
// `pnpm worktree:rm`, a plain `git submodule update` in the main checkout did
// nothing and exited 0.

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

const git = (cwd: string, args: string) =>
  execSync(
    `git -c protocol.file.allow=always -c user.name=Test -c user.email=test@example.com -c commit.gpgsign=false ${args}`,
    { cwd, encoding: 'utf8' },
  ).trim();

const SCRIPT = path.resolve(__dirname, '../../../scripts/worktree-rm.ts');
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

describe('worktree:rm', () => {
  // About 20 processes, slow to start on Windows.
  it('removes a worktree and keeps the submodules of the main checkout registered', {
    timeout: 60_000,
  }, () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-rm-')));
    dirs.push(root);
    const lib = path.join(root, 'lib');
    const main = path.join(root, 'readest');
    const worktree = path.join(root, 'readest-fix-x');
    for (const dir of [lib, main]) {
      fs.mkdirSync(dir);
      git(dir, 'init -q -b main');
      git(dir, 'commit -q --allow-empty -m first');
    }
    git(main, 'submodule --quiet add ../lib packages/lib');
    git(main, 'commit -q -m submodule');
    const registered = git(main, 'config --get submodule.packages/lib.url');
    git(main, 'worktree add -q -b fix/x ../readest-fix-x');
    git(worktree, 'submodule --quiet update --init');
    fs.writeFileSync(path.join(worktree, 'packages/lib/edited.txt'), 'left over from a build');

    // `worktree:new` shares the cargo target dir of the main checkout like this.
    const built = path.join(main, 'target/built.txt');
    fs.mkdirSync(path.dirname(built));
    fs.writeFileSync(built, 'kept');
    fs.symlinkSync(path.dirname(built), path.join(worktree, 'target'), 'junction');
    const remove = () =>
      execFileSync(process.execPath, ['--import', TSX, SCRIPT, 'fix/x'], {
        cwd: main,
        stdio: 'pipe',
      });

    git(main, 'worktree lock ../readest-fix-x');
    expect(remove).toThrow('locked');
    expect(fs.existsSync(path.join(worktree, 'target/built.txt'))).toBe(true);

    git(main, 'worktree unlock ../readest-fix-x');
    remove();

    expect(fs.existsSync(worktree)).toBe(false);
    expect(fs.existsSync(built)).toBe(true);
    expect(git(main, 'worktree list --porcelain')).not.toContain('readest-fix-x');
    expect(git(main, 'config --default unregistered --get submodule.packages/lib.url')).toBe(
      registered,
    );
  });
});
