// @vitest-environment node
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// The script looked only for `--dry-run`, so `--help` or a mistyped option
// started a real sweep and removed every merged worktree.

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
  execSync(`git -c user.name=Test -c user.email=test@example.com -c commit.gpgsign=false ${args}`, {
    cwd,
    encoding: 'utf8',
  }).trim();

const SCRIPT = path.resolve(
  __dirname,
  '../../../.claude/skills/triage-github/clean-merged-worktrees.py',
);

// A repo with one worktree whose PR is merged. `gh` and `pnpm` are stand-ins:
// one reports the merged PR, the other removes the temp worktree.
const sweep = (args: string[] = [], prepare?: (main: string) => void) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clean-merged-')));
  dirs.push(root);
  const main = path.join(root, 'readest');
  const bin = path.join(root, 'bin');
  const worktree = path.join(root, 'readest-fix-x');
  fs.mkdirSync(main);
  fs.mkdirSync(bin);
  git(main, 'init -q -b main');
  git(main, 'commit -q --allow-empty -m first');
  git(main, 'worktree add -q -b fix/x ../readest-fix-x');
  const pr = JSON.stringify([{ merged_at: '2026-01-01', sha: git(main, 'rev-parse HEAD') }]);
  const stub = (name: string, line: string) =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
  stub('gh', `echo '${pr}'`);
  stub('pnpm', 'git worktree remove --force "../readest-$3"');
  prepare?.(main);

  const { status, stdout, stderr } = spawnSync('python3', ['-I', SCRIPT, ...args], {
    cwd: main,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env['PATH']}` },
  });
  return { status, stdout, stderr, kept: fs.existsSync(worktree) };
};

describe('clean-merged-worktrees', () => {
  it('removes a merged worktree when run without options', () => {
    expect(sweep()).toMatchObject({
      status: 0,
      stdout: 'REMOVED readest-fix-x (fix/x)\n',
      kept: false,
    });
  });

  it('only lists it with --dry-run', () => {
    expect(sweep(['--dry-run'])).toMatchObject({
      status: 0,
      stdout: 'WOULD REMOVE readest-fix-x (fix/x)\n',
      kept: true,
    });
  });

  it('keeps a worktree whose status cannot be read', () => {
    const result = sweep([], (main) =>
      fs.writeFileSync(path.join(main, '.git/worktrees/readest-fix-x/index'), 'not an index'),
    );
    expect(result.kept).toBe(true);
    expect(result.stdout).toContain('ERROR readest-fix-x: git status failed');
  });

  it('prints the usage and removes nothing with --help', () => {
    const result = sweep(['--help']);
    expect(result.kept).toBe(true);
    expect(result.stdout).toContain('--dry-run');
    expect(result.status).toBe(0);
  });

  it.each(['--dryrun', '-n', 'fix/x'])('refuses %s and removes nothing', (arg) => {
    const result = sweep([arg]);
    expect(result.kept).toBe(true);
    expect(result.stderr).toContain(`unrecognized arguments: ${arg}`);
    expect(result.status).toBe(2);
  });
});
