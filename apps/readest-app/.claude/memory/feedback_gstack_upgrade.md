---
name: gstack upgrade location
description: gstack is installed only globally at ~/.claude/skills/gstack since 2026-12-28 (the readest submodule was removed); upgrade there, re-run setup for claude and codex, then drop the ship link
type: feedback
---

On 2026-12-28 the owner asked to "remove gstack from the submodule of readest, only keep it in global installation", and to drop CLAUDE.md's Skill routing section that sent agents to gstack skills. Both landed in #9798 (merged 2026-12-28). The old submodule checkout was copied (same commit a325940, its own `.git`) to `~/.claude/skills/gstack`.

Before that, the Codex install in `~/.codex/skills/gstack*` was only symlinks into the readest submodule, so removing the submodule alone would have broken Codex.

**How to apply:**
- Upgrade gstack in `~/.claude/skills/gstack` only. Then run `GSTACK_SKIP_COREUTILS=1 ./setup --host claude --no-prefix --no-plan-tune-hooks </dev/null`, and the same with `--host codex`. Use explicit hosts, not `auto`, so it doesn't add hosts that weren't installed.
- After setup, `rm -rf ~/.claude/skills/ship`. gstack's `/ship` was never linked here, and it would clash with Claude Code's own `/ship`.
- Never add gstack back to the readest repo, or its skill folders to `apps/readest-app/.claude/skills`.
