# Certify Audit

Run a full, isolated **test-suite audit** across a repository, suite, or directory—combining deterministic footprint & coverage measurement with a claim-by-claim behavioral review across all 5 categories (`coverage`, `assertions`, `redundancy`, `signal`, `reliability`). Persists findings to `.certify/ledger.json` and outputs a phase-separated action plan. Do not edit tests or production code during the audit.

For branch-diff reviews, use [review.md](review.md).

## Step 1: Capture baseline footprint, suite status, and coverage

Run deterministic footprint and ledger inspection in the main session:

```bash
<skill-dir>/scripts/certify footprint <target-or---all> --json
<skill-dir>/scripts/certify ledger list --status open --json
```

If `.certify/config.json` defines `coverage_command` (or a suite-specific coverage command):
1. Run the canonical `coverage_command` once in the main session.
2. Require the canonical suite to pass; if the suite is already red, note the failing tests clearly (you may still audit static test quality if the user wants, but flag that a valid coverage baseline cannot be established until green).
3. Parse the coverage artifact and write a concise summary + uncovered clusters to `/tmp/certify-audit-coverage.json`:

```bash
<skill-dir>/scripts/certify coverage summary <coverage-artifact> --json
```

If no `coverage_command` is configured (or coverage tooling is unavailable), proceed using code inspection and explicitly record `"Measured coverage: not configured (gap analysis from code inspection only)"` as a limitation.

For large suites, initialize `.cache/certify/<session>/` per [run-format.md](run-format.md) and copy the raw baseline coverage artifact there so follow-up Act commands can reuse it cleanly.

## Step 2: Run isolated fresh-context audit

**Hard invariant:** Delegate code and test inspection to **one fresh read-only sub-agent** (`invoke_subagent`, TypeName `research`). Only fall back inline if no sub-agent tool is exposed, and prefix the report with `⚠️ DEGRADED: inline audit (no sub-agent tool exposed)`.

Instruct the sub-agent to:
1. **No-shell constraint:** Use **`read_file` ONLY—never run shell commands or test runners**. Pass the exact list of test files, inline-test files, production files (from `footprint`), static reliability hints (only as starting pointers, not exhaustive), and `/tmp/certify-audit-coverage.json` (if captured) directly in the prompt.
2. Read `<skill-dir>/reference/test-anti-patterns.md`, `<skill-dir>/reference/scoring-rubric.md`, and `.certify/config.json` (if present) first.
3. Review the suite as a **set of locally owned behavioral claims** (grouped by owned behavior, not just filename):
   - **`signal`:** exact duplicates, pedantic literal permutations on the same branch/outcome, trivial getters, zero-assertion smoke tests, dependency-only tests proving external library behavior (`prune`).
   - **`redundancy`:** overlapping valid cases across copy-pasted boilerplate and redundant heavy fixtures like separate DB spin-ups per tiny check (`consolidate`).
   - **`assertions`:** weak/vacuous assertions (`is_ok()` / `200` without verifying state or error semantics), tautological mocks, and implementation-coupled assertions checking private helpers, mock call counts, call order, or static source layout (`tighten`).
   - **`reliability`:** shared mutable state, leaked globals/env/files/DB rows, hardcoded ports, external network/host coupling, and test-order/parallel contention (`isolate`); async race conditions, unordered collection/SQL assertions, unseeded randomness, clock/timezone drift, and arbitrary timing waits (`harden`).
   - **`coverage`:** inspect uncovered line/branch clusters (from coverage report when available) alongside production code to identify critical locally owned functionality at risk—happy paths AND failure modes, auth denials, invalid state transitions, idempotency, error recovery, boundary translation—each naming a concrete scenario, observable assertion, stable interface, and expected coverage delta (`cover`). Flag untestable production code lacking a stable interface as a design blocker rather than suggesting internal mocks.
   - Check `fixed`, `still_open`, or `partially_fixed` for any overlapping open ledger findings.
4. Return:
   - **Executive Diagnosis**: blunt 2–3 sentence read of suite signal, assertion fidelity, reliability, and behavioral coverage.
   - **Claim Inventory Highlights**: concise breakdown of tests by classification (`keep`, `prune`, `consolidate`, `tighten`, `isolate`, `harden`, `unsettled`).
   - **Prior Findings Check** *(if any overlapped)*
   - **Findings** (`P0`|`P1`|`P2`|`P3`, each assigned to **one primary category**, with `suite`, `files`, `title`, `why`, `fix`, `action`, `coverage_evidence`, `expected_delta`).
   - **What Holds Cleanly**: 2–3 concrete tests or suites worth preserving.
   - **Constraint**: never invent findings when the suite is strong; never emit a pass/fail verdict.

## Step 3: Score, persist, and deliver the full report

Validate findings against `.certify/config.json` waivers and [scoring-rubric.md](scoring-rubric.md). Compute the `1–4` rating mechanically via `certify score`, persist via `certify ledger add` / `update`, delete temp files, and present the complete audit in chat:

1. **Header**: `Rating: <rating>/4 | Findings: <P0> P0, <P1> P1, <P2> P2, <P3> P3 | Method: fresh-subagent (<conversationId>) | Scope: <scope>`
2. **Category Ratings Table** (all 5 categories: `coverage`, `assertions`, `redundancy`, `signal`, `reliability`, each `1–4`, `4` = best) + footprint & coverage snapshot (explicitly noting any unmeasured coverage dimensions).
3. **Executive Diagnosis** + **Prior Findings Check** *(if applicable)*
4. **Findings** (grouped `P0` → `P1` → `P2` → `P3`, with `T<n>` ledger IDs and clickable file links).
5. **Recommended Actions (Phase-Separated Ordered Sequence)**:
   - **Phase 1 — Isolate, Harden & Reduce (baseline-preserving):** `isolate` / `harden` (if state leaks or flakiness block clean runs), then `consolidate` & `prune` (strictly before adding new coverage so coverage non-regression stays honest), then `tighten` (upgrade weak/coupled assertions on survivors).
   - **Phase 2 — Close Critical Gaps (fresh baseline):** `cover` for confirmed critical uncovered functionality (never mixed into Phase 1).
   - **Design Blockers (Production):** list any untestable production designs separately (outside `certify`'s edit scope).
   - Skip commands with zero findings. End with `/certify audit <scope>` as the single re-verification step if changes were recommended.
6. **What Holds Cleanly** + **Ledger line** (`Open ledger: X P0, Y P1, Z P2, W P3`).

## Step 4: Ask targeted triage questions (always last)

Skip only when there are 0 actionable findings or on a non-interactive run. Ask **2–3 concrete questions** (priority/phase selection, execution mode, waivers/off-limits files).
