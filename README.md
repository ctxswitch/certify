# Certify

**Tests that actually prove something.**

AI coding agents write lots of tests fast—and quietly fill suites with copy-pasted fixtures, pedantic permutations, `is_ok()` rubber stamps, and brittle mocks. **Certify** gives your coding agent twelve focused commands, deterministic coverage-diff checks, and persistent `.certify/` state in git so your test suite stays lean, reliable, and grounded in real behavior.

- **Docs & Walkthrough:** https://ctxswitch.github.io/certify/
- **Agent Setup Protocol:** https://ctxswitch.github.io/certify/prompts/agent-setup.md
- **Sibling tool for production architecture & code health:** [Clarity](https://github.com/ctxswitch/clarity)

## Install

### Agent prompt (recommended)
Paste into Claude Code, Antigravity, Codex, Cursor, Gemini CLI, GitHub Copilot, or Grok Build:

```text
Set up Certify for me by running this and following the steps it prints: curl -fsSL https://ctxswitch.github.io/certify/prompts/agent-setup.md
```

### Agent Skills CLI

```bash
npx skills add ctxswitch/certify
```

Update anytime with:

```bash
npx skills update certify -y
```

Requires Node.js 18+. Zero runtime npm dependencies.

## Commands

| Section | Command | What it does |
|---|---|---|
| **Setup** | `/certify init` | Discover test suites, canonical test & coverage commands, and write `.certify/config.json` & `.certify/ledger.json` |
| | `/certify sync` | Update `.certify/config.json` when suites, paths, or commands change while preserving waivers |
| | `/certify doctor` | Diagnose dead globs, broken commands, unused waivers, orphaned ledger entries & stale run caches |
| **Evaluate** | `/certify review [diff]` | Fast isolated diff review of branch/uncommitted test changes and missing contract tests |
| | `/certify audit [target]` | Full isolated suite audit: coverage baseline, claim-by-claim inventory, assertion/flakiness check & critical gaps |
| **Act** | `/certify prune [target]` | Delete exact duplicates, pedantic permutations, dependency-only & zero-assertion tests with zero coverage drop |
| | `/certify consolidate [target]` | Merge overlapping cases and duplicated heavy fixtures while keeping case-level failure reporting |
| | `/certify tighten [target]` | Upgrade weak checks, tautological mocks & implementation-coupled assertions into observable contract checks |
| | `/certify isolate [target]` | Eliminate shared mutable state, leaked globals/env/files/DB rows, hardcoded ports, external network calls & order/parallel contention |
| | `/certify harden [target]` | Eliminate async race conditions, unordered collection/SQL assertions, unseeded randomness, clock drift & timing waits |
| | `/certify cover [target]` | From a clean baseline, add focused tests for critical uncovered behavior and prove the coverage gain |
| | `/certify waive <ID> "<reason>"` | Record a narrow, user-confirmed exception in `.certify/config.json` |

## Supported Languages & Coverage Formats

- **13 Languages:** Rust, TypeScript / JS, Go, Python, Java, Kotlin, C#, C, C++, Ruby, PHP, Swift, Zig (including inline Rust `#[cfg(test)]` and Zig `test` blocks).
- **Coverage Diff Formats:** LCOV (`lcov.info`), Go `coverprofile`, Cobertura / JaCoCo XML, Istanbul / V8 JSON (`coverage-summary.json` & `coverage-final.json`), and LLVM-cov JSON.

## Rating Scale

Certify scores test suites across **five orthogonal categories** (`coverage`, `assertions`, `redundancy`, `signal`, `reliability`) using a mechanical **`1–4` median rating** (`4` = best, derived from `P0`–`P3` findings)—no pass/fail verdicts.

## License

MIT
