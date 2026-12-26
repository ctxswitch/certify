# Certify Review

Run a fast, isolated post-work review **strictly between changes** (default: current branch + uncommitted diff) across all 5 test categories (`coverage`, `assertions`, `redundancy`, `signal`, `reliability`). Catches newly added pedantic, duplicated, weak, implementation-coupled, or flaky tests—and checks whether newly changed critical production paths have corresponding contract tests. Do not edit code during review.

For a full empirical audit of an existing test suite with a coverage baseline, use [audit.md](audit.md).

## Step 1: Gather diff, test footprint, and open ledger

Run these simple, unchained commands in the main session:

```bash
<skill-dir>/scripts/certify footprint --diff --json
<skill-dir>/scripts/certify ledger list --status open --json
<skill-dir>/scripts/certify diff --out /tmp/certify-review-diff.patch --json
```

Delete `/tmp/certify-review-diff.patch` once the review finishes.

## Step 2: Run isolated fresh-context review

**Hard invariant:** Delegate inspection to **one fresh read-only sub-agent** (`invoke_subagent`, TypeName `research`). Only fall back inline if no sub-agent tool is exposed, and prefix the report with `⚠️ DEGRADED: inline review (no sub-agent tool exposed)`.

Instruct the sub-agent to:
1. **No-shell constraint:** Use **`read_file` ONLY—never run shell commands, `git`, or test runners**.
2. Read `<skill-dir>/reference/test-anti-patterns.md`, `<skill-dir>/reference/scoring-rubric.md`, and `.certify/config.json` (if present) first.
3. Read `/tmp/certify-review-diff.patch` plus any changed/untracked test files and their corresponding production files via `read_file`.
4. **Diff Attribution Rule:** Rate **only** test defects introduced or worsened by this diff (or critical production behavior added/modified in this diff that lacks contract test coverage). Do not penalize untouched pre-existing test debt.
5. Evaluate all 5 categories (`coverage`, `assertions`, `redundancy`, `signal`, `reliability`), checking:
   - Did the diff add duplicate, pedantic, dependency-only, or zero-assertion tests?
   - Are new/modified assertions weak (`is_ok()` without checking state/output), tautological mocks, or coupled to private internals/call counts/static layout?
   - Did the diff add heavy redundant fixtures, shared mutable state, env/port/file leaks, order dependence, async races, unordered assertions, or timing fragility?
   - Did the diff add or change critical locally owned production logic (auth, data integrity, state transitions, error paths, boundary translation) without a focused contract test?
   - Check status (`fixed`, `still_open`, `partially_fixed`) for any overlapping open ledger findings.
6. Return:
   - **Prior Findings Check** (if any overlapped)
   - **Findings** (`P0`|`P1`|`P2`|`P3`, each with **one primary category**, `suite`, `files`, `title`, `why`, `fix`, `action`)
   - **What Holds Cleanly**: 1–3 concise callouts of strong tests worth keeping
   - **Constraint**: omit waived items and style nitpicks; do not invent findings when the diff's tests are clean; do not emit a pass/fail verdict.

## Step 3: Score, persist, and deliver the full report

Validate sub-agent findings against `.certify/config.json` waivers and [scoring-rubric.md](scoring-rubric.md). Write validated findings to a temp JSON file, compute the `1–4` rating mechanically, persist to `.certify/ledger.json`, and delete temp files:

```bash
<skill-dir>/scripts/certify score <temp-findings.json> --json
<skill-dir>/scripts/certify ledger add <temp-findings.json> --source review --json
```

Deliver the full report in chat:
1. **Header**: `Rating: <rating>/4 | Findings: <P0> P0, <P1> P1, <P2> P2, <P3> P3 | Method: fresh-subagent (<conversationId>) | Scope: <scope>`
2. **Category Ratings Table** (all 5 categories: `coverage`, `assertions`, `redundancy`, `signal`, `reliability`, each `1–4`, `4` = best) + diff footprint snapshot.
3. **Prior Findings Check** *(if applicable)*
4. **Findings** (grouped `P0` → `P1` → `P2` → `P3`, with assigned `T<n>` IDs and clickable file links).
5. **Recommended Actions (Ordered Sequence)**: map each actionable finding to its exact command (`prune`, `consolidate`, `tighten`, `isolate`, `harden`, `cover`, or `waive`), keeping reduction (`prune`/`consolidate`) strictly separate from coverage additions (`cover`). End with `/certify review` as the single re-verification step if changes were recommended.
6. **What Holds Cleanly** + **Ledger line** (`Open ledger: X P0, Y P1, Z P2, W P3`).

## Step 4: Ask targeted triage questions (always last)

Skip only when there are 0 actionable findings or on a non-interactive run. Ask **2–3 concrete questions** tied directly to the findings (priority/scope, execution mode, and any waivers/off-limits files).
