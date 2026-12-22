import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Readest Lite is its own cargo workspace, so it has its own target dir.
const CARGO_WORKSPACES = ['.', 'apps/readest-lite'];

/**
 * Symlink the worktree's cargo target dirs to the main checkout's, so the Rust
 * build cache exists once on disk. The main checkout is resolved through git:
 * `worktree:new` can run from another worktree, whose own links go away with it.
 */
export const shareCargoTargets = (worktreePath: string) => {
  const gitCommonDir = execSync('git rev-parse --path-format=absolute --git-common-dir', {
    encoding: 'utf8',
    cwd: worktreePath,
  }).trim();
  const mainRoot = path.dirname(gitCommonDir);

  for (const workspace of CARGO_WORKSPACES) {
    if (!fs.existsSync(path.join(worktreePath, workspace, 'Cargo.toml'))) continue;
    const src = path.join(mainRoot, workspace, 'target');
    const dst = path.join(worktreePath, workspace, 'target');
    if (fs.existsSync(dst)) continue;
    // Not existsSync: the main target may itself link to an unmounted disk.
    if (!fs.lstatSync(src, { throwIfNoEntry: false })) fs.mkdirSync(src, { recursive: true });
    fs.symlinkSync(src, dst, 'junction');
    console.error(`  ${path.relative(worktreePath, dst)} -> ${src}`);
  }
};
