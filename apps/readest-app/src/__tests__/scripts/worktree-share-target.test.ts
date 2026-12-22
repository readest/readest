// @vitest-environment node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { shareCargoTargets } from '../../../scripts/worktree-share-target';

// A git hook exports GIT_DIR and friends, which would point the commands below
// at the real repository (see worktree-merge-main.test.ts).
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

/** A main checkout holding both cargo workspaces, and a way to add worktrees. */
const setup = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-target-')));
  dirs.push(root);
  const main = path.join(root, 'main');
  fs.mkdirSync(path.join(main, 'apps/readest-lite'), { recursive: true });
  fs.writeFileSync(path.join(main, 'Cargo.toml'), '');
  fs.writeFileSync(path.join(main, 'apps/readest-lite/Cargo.toml'), '');
  const git = (args: string) => execSync(`git ${args}`, { cwd: main, stdio: 'pipe' });
  git('init -q -b main');
  git('add .');
  git('-c user.name=T -c user.email=t@example.com -c commit.gpgsign=false commit -q -m base');
  const addWorktree = (name: string) => {
    const dir = path.join(root, name);
    git(`worktree add -q -b ${name} "${dir}"`);
    return dir;
  };
  return { main, addWorktree };
};

/** Where the worktree's target dir links to, or null when it isn't a link. */
const linkOf = (worktree: string, target: string) => {
  const dir = path.join(worktree, target);
  const isLink = fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink();
  return isLink ? path.resolve(fs.readlinkSync(dir)) : null;
};

describe('shareCargoTargets', () => {
  it('shares both target dirs when the main checkout was never built', () => {
    const { main, addWorktree } = setup();
    const worktree = addWorktree('one');
    shareCargoTargets(worktree);
    for (const target of ['target', 'apps/readest-lite/target']) {
      expect(linkOf(worktree, target)).toBe(path.join(main, target));
      expect(fs.existsSync(path.join(main, target))).toBe(true);
    }
  });

  it('links to the main checkout, not to another worktree that may be removed', () => {
    const { main, addWorktree } = setup();
    shareCargoTargets(addWorktree('one'));
    const second = addWorktree('two');
    shareCargoTargets(second);
    expect(linkOf(second, 'target')).toBe(path.join(main, 'target'));
  });

  it('keeps a target dir the worktree already has', () => {
    const { addWorktree } = setup();
    const worktree = addWorktree('one');
    fs.mkdirSync(path.join(worktree, 'target'));
    shareCargoTargets(worktree);
    expect(linkOf(worktree, 'target')).toBeNull();
  });
});
