---
name: certify
version: 0.1.19
description: >-
  Stateful test-suite auditing, coverage-gated pruning, and behavioral proof
  for AI coding agents. Use when the user asks for a test audit, PR or diff
  test audit, pruning redundant or pedantic tests, consolidating overlapping
  test fixtures, tightening weak or implementation-coupled assertions, isolating
  state or order-dependent tests, hardening flaky or racy tests, closing
  critical coverage gaps, or configuring test baselines.
---

`certify` treats a test suite as a set of behavioral claims owned by the repository—auditing coverage and functionality together, pruning redundant and pedantic noise without dropping coverage, tightening weak or mock-heavy assertions, eliminating isolation leaks and nondeterminism, and tracking findings across sessions.

Core principles:
- **Every test protects a distinct local claim.** Test count is not safety. Keep tests that prove locally owned behavior, error contracts, or external boundary translation; delete tests that prove nothing new or only test a third-party dependency.
- **Coverage is a gate and a locator, not a goal.** Zero per-file coverage drop is required before pruning or consolidating, and uncovered clusters locate candidate gaps—but only critical locally owned behavior justifies a new test.
- **Separate reduction from addition.** Never add new gap tests or refactor production code during a `prune` or `consolidate` pass—new coverage conceals coverage accidentally lost by deletions.
- **Fresh eyes for judgment.** Never let the context that just wrote tests be their only auditor; isolate `audit` in a fresh read-only sub-agent.
- **Never refactor production code.** If a critical behavior cannot be tested through a stable interface without mocking internals, record it as a production design finding rather than papering over it with mocks or editing production code mid-run.
- **Two files of project state.** `.certify/config.json` stores canonical test/coverage commands, suites, and waivers; `.certify/ledger.json` tracks open, fixed, and waived findings (`T<n>`).

## Setup

Run `<skill-dir>/scripts/certify context` once per session from the project root, where `<skill-dir>` is the directory containing this `SKILL.md`. Do not rerun it unless `.certify/config.json` was just created.

## Commands

| Category | Command | Purpose | Playbook |
|---|---|---|---|
| **Setup** | `init` | Day-1 setup: discover test suites, test/coverage commands & report format → write `.certify/config.json` & `.certify/ledger.json` | [reference/init.md](reference/init.md) |
| | `sync` | Update `.certify/config.json` when suites, paths, or test/coverage commands change while preserving waivers | [reference/sync.md](reference/sync.md) |
| | `doctor` | Diagnose & repair dead globs, broken commands, unused waivers, orphaned ledger entries & leftover run caches | [reference/doctor.md](reference/doctor.md) |
| **Evaluate** | `audit [diff\|target]` | Isolated audit of a branch/PR diff, test suite, path, or full repo across coverage, assertions, redundancy, signal & reliability | [reference/audit.md](reference/audit.md) |
| **Act** | `prune [target\|IDs]` | Delete exact duplicates, pedantic permutations, dependency-only & zero-assertion tests under a strict zero-regression coverage gate | [reference/prune.md](reference/prune.md) |
| | `consolidate [target\|IDs]` | Merge overlapping cases and duplicated fixtures/scaffolding into shared harnesses, convert repetitive checks to table-driven tests, and break up kitchen-sink multi-contract tests with zero coverage drop | [reference/consolidate.md](reference/consolidate.md) |
| | `tighten [target\|IDs]` | Upgrade weak/vacuous checks, tautological mocks & implementation-coupled assertions into observable contract checks for the same claim | [reference/tighten.md](reference/tighten.md) |
| | `isolate [target\|IDs]` | Eliminate shared mutable state, leaked globals/env/files/DB rows, hardcoded ports, external network calls & test-order/parallel contention | [reference/isolate.md](reference/isolate.md) |
| | `harden [target\|IDs]` | Eliminate async race conditions, unordered collection/SQL assertions, unseeded randomness, clock/timezone drift & arbitrary timing waits | [reference/harden.md](reference/harden.md) |
| | `cover [target\|IDs]` | From a clean baseline, add focused behavior tests for critical uncovered paths and prove the predicted coverage gain | [reference/cover.md](reference/cover.md) |
| | `waive <ID> "<reason>"` | Record a narrow, user-confirmed exception in `.certify/config.json` | [reference/waive.md](reference/waive.md) |

## Routing

- **No argument:** inspect `certify context` output and recommend the single highest-value next action (`init` if no `.certify/config.json`, `audit diff` if branch/uncommitted changes exist, the matching command for the top open `P0`/`P1` ledger finding, or `audit` on an established repo with no open findings). Never auto-run a command without asking.
- **Explicit or implied command:** load its playbook from `reference/` and follow it strictly.
- **Missing `.certify/config.json`:** offer `init` first so canonical test and coverage commands are explicit. For a quick one-off `audit`, proceed using `certify discover` if the user prefers and note any missing coverage tooling.

## Hard Invariants

1. **Single isolated whole-scope auditor (never sharded):** `audit` MUST delegate inspection to **one** fresh read-only sub-agent covering the entire requested scope whenever a sub-agent tool is exposed—never shard, split, or defer parts of the scope across multiple isolated sub-agents, because isolation hides cross-file duplication and unit-vs-integration overlap. Only fall back inline if no sub-agent tool exists, and prefix the report with `⚠️ DEGRADED: inline audit (no sub-agent tool exposed)`.
2. **Mechanical coverage non-regression:** `prune` and `consolidate` MUST capture the canonical baseline before editing and verify via `<skill-dir>/scripts/certify coverage compare` (when a supported coverage report exists) that **no production file, line, branch, or function metric regressed** (never average away a loss in one file with a gain elsewhere; intentional deletions of zero-assertion smoke tests or trivial getters that are the sole caller of a line require explicit user confirmation). `tighten`, `isolate`, and `harden` verify non-regression on the target behavior's production paths once the suite is deterministic.
3. **Never mix reduction with new coverage:** Do not add tests for uncovered paths during `prune` or `consolidate`. Complete reduction against the original baseline first; run `cover` from a fresh post-cleanup baseline.
4. **Never edit production code:** `certify` edits tests, test helpers, and test fixtures only (verify `prod_files_changed` is empty via `certify diff --json`). Production bugs or untestable designs are logged as findings, never refactored mid-run.
5. **Apply paired-pole guardrails:** Follow the two-sided balance rules in [reference/test-anti-patterns.md](reference/test-anti-patterns.md) (reuse `existing_scaffolding`, favor table-driven variants, keep each test focused on one coherent contract, avoid building elaborate fake third-party services, and never split cohesive files purely on line count).
6. **Deliver before bookkeeping:** `audit` always presents the full report + `1–4` rating + ordered **Recommended Actions** + concrete **Execution Plan** (batched with verification gates and rating progression) first, persists findings to `.certify/ledger.json`, and closes with inline targeted triage questions last.
7. **Never stall or prompt-loop:** `<skill-dir>/scripts/certify` is 100% local/offline Node stdlib. In `audit`, run deterministic commands and coverage capture in the main session first, inline the full scope's compact graph leads, coverage gaps, rubric/anti-pattern rules, and `.certify/config.json` waivers directly in the single sub-agent prompt—never ask the sub-agent to `read_file` gitignored `.cache/certify/`, `/tmp/`, or hidden dot-dir files (which trigger read-approval prompts). Keep `.cache/certify/` strictly for parent-owned CLI artifacts (such as `baseline-coverage.<ext>` passed to `certify coverage compare`), and instruct the sub-agent to use read-only file/search tools on repository source and test files **only—never shell commands**.
