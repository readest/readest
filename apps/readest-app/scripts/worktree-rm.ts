import { execSync } from 'node:child_process';
import path from 'node:path';
import { removeWorktree } from './worktree-remove';

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: pnpm worktree:rm <branch-name|pr-number>');
  process.exit(1);
}

const repoRoot = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();

// Resolve worktree path from the argument
let dirName: string;
if (/^\d+$/.test(arg)) {
  dirName = `readest-pr-${arg}`;
} else {
  dirName = `readest-${arg.replace(/\//g, '-')}`;
}

removeWorktree(
  path.join(path.dirname(repoRoot), dirName),
  ['inherit', process.stderr, process.stderr],
  repoRoot,
);

console.error('Done.');
