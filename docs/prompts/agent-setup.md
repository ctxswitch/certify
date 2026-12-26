# Certify — Agent Installation Protocol

Follow this procedure to install **Certify** (`ctxswitch/certify`) for the current user.

## Constraints

- Do not modify application or test source code or commit files.
- Always pass `-y` to `npx skills` commands so interactive prompts never block execution.
- Do not run `/certify init` automatically; wait for explicit user confirmation after installation succeeds.

## Step 1: Verify Node.js 18+

```bash
node -v
```

If `node` is unavailable or below v18, stop and inform the user that Certify requires Node.js 18+.

## Step 2: Confirm Scope

Unless the user already specified it, ask one concise question:
- **Scope:** `project` (recommended for repositories/teams) or `global` (available across all projects on this machine).

## Step 3: Install Non-Interactively

Run the matching command using `--json` so the exact installed path is returned without interactive prompts:

```bash
# Project-local install (optionally add -a <agent>, e.g. antigravity, claude-code, codex, cursor, gemini-cli, github-copilot):
npx --yes skills add ctxswitch/certify -p -y --json

# Global install:
npx --yes skills add ctxswitch/certify -g -y --json
```

Locate `<installed-skill-dir>` from the command output (standard paths: `.agents/skills/certify`, `.claude/skills/certify`, `.cursor/skills/certify`, `.gemini/skills/certify`, `.github/skills/certify`, or `.grok/skills/certify`, or the matching path under `~/` for global installs).

## Step 4: Verify Installation

Run `certify context` from the repository root:

```bash
<installed-skill-dir>/scripts/certify context
```

Verify that:
- The command exits with code `0`.
- `<installed-skill-dir>/SKILL.md` exists.

If verification fails, stop and report the exact error output.

## Step 5: Report and Hand Off

Return a brief summary containing:
- Installed path and scope.
- Update command for later: `npx skills update certify -y`.
- A reminder to reload the coding agent if needed for newly installed skills to register.
- An offer to initialize test suites and coverage commands using `/certify init` (or `$certify init` if you are Codex), waiting for user confirmation before running it.
