import { execSync, type StdioOptions } from 'node:child_process';
import fs from 'node:fs';
// Git prints forward slashes on Windows too, so build the path the same way.
import path from 'node:path/posix';

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: pnpm worktree:rm <branch-name|pr-number>');
  process.exit(1);
}

const repoRoot = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();
const gitStdio: StdioOptions = ['inherit', process.stderr, process.stderr];

// Resolve worktree path from the argument
let dirName: string;
if (/^\d+$/.test(arg)) {
  dirName = `readest-pr-${arg}`;
} else {
  dirName = `readest-${arg.replace(/\//g, '-')}`;
}
const worktreePath = path.join(path.dirname(repoRoot), dirName);

// Check the worktree exists. The first entry is the main checkout.
const worktrees = execSync('git worktree list --porcelain', { encoding: 'utf8', cwd: repoRoot });
const [, ...entries] = worktrees.split('\n\n');
const found = entries.find((entry) => entry.startsWith(`worktree ${worktreePath}\n`));
if (!found) {
  console.error(`error: no worktree found at ${worktreePath}`);
  process.exit(1);
}

console.error(`Removing worktree: ${worktreePath}`);

// On Windows, git deletes through a junction. The ones `worktree:new` makes lead
// into the main checkout, so unlink every link first. Git refuses a locked worktree.
const unlinkAll = (dir: string) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) fs.unlinkSync(file);
    else if (entry.isDirectory()) unlinkAll(file);
  }
};
if (process.platform === 'win32' && fs.existsSync(worktreePath) && !/^locked/m.test(found)) {
  unlinkAll(worktreePath);
}

// --force also removes a worktree with submodules. Never `git submodule deinit`
// first: it unregisters them in the config that all worktrees share.
execSync(`git worktree remove --force "${worktreePath}"`, { stdio: gitStdio, cwd: repoRoot });

console.error('Done.');
