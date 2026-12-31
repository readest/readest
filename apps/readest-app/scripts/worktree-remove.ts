import { execSync, type StdioOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const unlinkAll = (dir: string) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) fs.unlinkSync(file);
    else if (entry.isDirectory()) unlinkAll(file);
  }
};

/** Remove the worktree at `dir`, but nothing that its links lead to. */
export const removeWorktree = (dir: string, gitStdio: StdioOptions, repoRoot: string) => {
  // Git prints forward slashes on Windows too.
  const worktreePath = dir.replaceAll(path.sep, '/');

  // Check the worktree exists. The first entry is the main checkout.
  const worktrees = execSync('git worktree list --porcelain', { encoding: 'utf8', cwd: repoRoot });
  const [, ...entries] = worktrees.split('\n\n');
  const found = entries.find((entry) => entry.startsWith(`worktree ${worktreePath}\n`));
  if (!found) {
    console.error(`error: no worktree found at ${worktreePath}`);
    process.exit(1);
  }

  console.error(`Removing worktree: ${worktreePath}`);

  // The junctions `worktree:new` makes on Windows lead into the main checkout. Git
  // for Windows deletes through them before 2.54, and leaves them and their folders
  // behind since, so unlink every link first. Git refuses a locked worktree.
  if (process.platform === 'win32' && fs.existsSync(worktreePath) && !/^locked/m.test(found)) {
    unlinkAll(worktreePath);
  }

  // --force also removes a worktree with submodules. Never `git submodule deinit`
  // first: it unregisters them in the config that all worktrees share.
  execSync(`git worktree remove --force "${worktreePath}"`, { stdio: gitStdio, cwd: repoRoot });
};
